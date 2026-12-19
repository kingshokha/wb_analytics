// --- Телеграм-бот WB: для раздела «Чистая прибыль» (bot-profit.gs) — объём товаров и платы WB по отчётам реализации ---
// WB считает логистику не по габаритам карточки, а по своему объёму товара (замеры на складе). В отчётах Samiri за ноябрь
// 2026 у части товаров объём WB заметно больше: планшет PLANSHET-A-9505 — 30×20×10 см = 6 л в карточке, а логистика
// 337,70 ₽, как за ~11,9 л. Поэтому раз в PROFIT_REPORT_REFRESH_DAYS дней бот берёт детализацию отчётов реализации
// за последние PROFIT_REPORT_DAYS дней и из реальных начислений восстанавливает объём WB у каждого товара.
//
// Метод — «Детализации к отчётам реализации за период» (13-finances.yaml, сверено 19.12.2026):
// POST https://finance-api.wildberries.ru/api/finance/v1/sales-reports/detailed
//   { dateFrom, dateTo — ГГГГ-ММ-ДД (Москва), limit — до 100 000, rrdId — 0, затем rrdId последней строки, period:
//   'weekly', fields — список нужных полей } → массив строк; 204 — строк больше нет. 1 запрос в минуту, категория
//   токена «Финансы». Числовые суммы приходят строками («191.48»).
// Поля: nmId; orderDt — дата заказа; bonusTypeName — вид доставки («К клиенту при продаже», «К клиенту при отмене»,
// «От клиента при отмене»…); deliveryAmount / returnAmount — количество доставок / возвратов; deliveryService —
// стоимость доставки, ₽; warehouseLogisticsCoeff — коэффициент доставки (в отчётах 1,7), dlvPrc — фиксированный
// коэффициент склада по поставке (в отчётах 0, берётся, если первого нет); rebillLogisticCost — возмещение издержек по
// перемещению и операционной обработке товара, ₽; sellerOperName — обоснование для оплаты («Продажа»); quantity.
//
// Объём: доставка к клиенту = тариф при 100% × коэффициент. Тариф при 100% — ступени SMALL_LITERS (до 1 л) или
// «первый литр + литр × (объём − 1)» — из тарифа «Свой склад РФ» без коэффициента (46 ₽ и 14 ₽ на 12.2026; сверено
// с отчётами: зарядка 0,36 л — 26 × 1,7 = 44,20 ₽). На складах WB к доставке иногда добавляется 1–2%, поэтому берётся
// самая дешёвая доставка из заказов последнего дня, когда товар доставляли.
// Возмещение издержек — в среднем на одну продажу товара: сумма возмещений / число продаж за те же дни.
// Результат — на листе «Прибыль — габариты», столбцы «Объём WB, л», «Возмещение WB, ₽», «По отчётам WB».

const FINANCE_API = 'https://finance-api.wildberries.ru';
const PROFIT_REPORT_DAYS = 28;
const PROFIT_REPORT_REFRESH_DAYS = 7; // после ошибки — снова через сутки
const PROFIT_REPORT_PAGE = 100000;
const PROFIT_REPORT_FIELDS = [
  'rrdId',
  'nmId',
  'orderDt',
  'sellerOperName',
  'bonusTypeName',
  'quantity',
  'deliveryAmount',
  'returnAmount',
  'deliveryService',
  'warehouseLogisticsCoeff',
  'dlvPrc',
  'rebillLogisticCost'
];
const PROFIT_CARD_COLUMNS = 7; // столбцы листа «Прибыль — габариты», которые заполняются по карточкам
const WB_FBS_PROCESSING = 10; // «Услуга по обработке Товара» — 10 ₽ за сборочное задание FBS (отчёты реализации, 11.2026)

// Обновить объёмы WB по отчётам реализации, если пора. Ошибка не мешает отчёту — пишется в notes.
function refreshReportVolumes(cabinet, ctx) {
  const key = 'WB_VOLUMES_AT:' + cabinet.name;
  const last = Number(botProps().getProperty(key)) || 0;
  const day = 86400000;
  if (Date.now() - last < PROFIT_REPORT_REFRESH_DAYS * day) return;
  const tariff = baseTariff(ctx.tariffs);
  if (!tariff) return; // без тарифа объём не восстановить; попробуем в следующем отчёте
  let rows;
  try {
    rows = loadReportRows(cabinet.token, addDays(ctx.day, -PROFIT_REPORT_DAYS), ctx.day);
  } catch (error) {
    botProps().setProperty(key, String(Date.now() - (PROFIT_REPORT_REFRESH_DAYS - 1) * day));
    ctx.notes.push('объём WB по отчётам реализации не загрузился (' + error.message + ') — объём по карточкам');
    return;
  }
  saveReportVolumes(cabinet, reportVolumes(rows, tariff));
  botProps().setProperty(key, String(Date.now()));
}

// Тариф при коэффициенте 100%: { base — первый литр, liter — каждый следующий }; null — тарифа нет.
function baseTariff(tariffs) {
  const list = tariffs || {};
  const tariff = (list[FBS_TARIFF] && list[FBS_TARIFF].fbs) || (list[FBW_TARIFF] && list[FBW_TARIFF].fbw);
  if (!tariff || !(tariff.coef > 0)) return null;
  return { base: (tariff.base * 100) / tariff.coef, liter: (tariff.liter * 100) / tariff.coef };
}

function loadReportRows(token, dateFrom, dateTo) {
  const rows = [];
  let rrdId = 0;
  for (let page = 0; page < 5; page++) {
    if (page) Utilities.sleep(61000); // 1 запрос в минуту
    const body = { dateFrom: dateFrom, dateTo: dateTo, limit: PROFIT_REPORT_PAGE, rrdId: rrdId, period: 'weekly', fields: PROFIT_REPORT_FIELDS };
    const data = limitedFetch(
      token,
      FINANCE_API + '/api/finance/v1/sales-reports/detailed',
      { method: 'post', contentType: 'application/json', payload: JSON.stringify(body) },
      'Финансы',
      'отчётов реализации'
    );
    const batch = Array.isArray(data) ? data : [];
    rows.push.apply(rows, batch);
    if (batch.length < PROFIT_REPORT_PAGE) break;
    rrdId = batch[batch.length - 1].rrdId;
  }
  return rows;
}

// Строки отчёта → { nmId: { liters, rebill } } (liters / rebill — null, если не посчитать).
function reportVolumes(rows, tariff) {
  const byNm = {};
  const item = function (nmId) {
    return (byNm[nmId] = byNm[nmId] || { day: '', base: null, rebill: 0, sales: 0 });
  };
  rows.forEach(function (row) {
    const nmId = Number(row.nmId);
    if (!nmId) return;
    const rebill = Number(row.rebillLogisticCost) || 0;
    if (rebill > 0) item(nmId).rebill += rebill;
    if (row.sellerOperName === 'Продажа') item(nmId).sales += Number(row.quantity) || 1;
    const rub = Number(row.deliveryService) || 0;
    const coef = Number(row.warehouseLogisticsCoeff) > 0 ? Number(row.warehouseLogisticsCoeff) : Number(row.dlvPrc) > 0 ? Number(row.dlvPrc) : 0;
    const forward = Number(row.deliveryAmount) > 0 && !(Number(row.returnAmount) > 0) && /^К клиенту/.test(String(row.bonusTypeName || ''));
    if (!forward || !(rub > 0) || !coef) return;
    const day = String(row.orderDt || '').slice(0, 10);
    const base = rub / coef;
    const entry = item(nmId);
    if (day > entry.day) {
      entry.day = day;
      entry.base = base;
    } else if (day === entry.day && base < entry.base) entry.base = base;
  });
  const result = {};
  Object.keys(byNm).forEach(function (nmId) {
    const entry = byNm[nmId];
    result[nmId] = {
      liters: entry.base != null ? litersFromBase(entry.base, tariff) : null,
      rebill: entry.sales > 0 && entry.rebill > 0 ? Math.round((entry.rebill / entry.sales) * 100) / 100 : null
    };
  });
  return result;
}

// Объём, л, по доставке при коэффициенте 100%. До 1 л — верхняя граница ступени (с запасом 2,5% на надбавку складов WB).
function litersFromBase(base, tariff) {
  const small = SMALL_LITERS.filter(function (pair) {
    return base <= pair[1] * 1.025;
  })[0];
  if (small) return small[0];
  if (base <= tariff.base) return 1;
  return Math.round((1 + (base - tariff.base) / tariff.liter) * 1000) / 1000;
}

// Записать объёмы и возмещения на лист «Прибыль — габариты»: строки товаров обновляются, новые — дописываются.
function saveReportVolumes(cabinet, volumes) {
  const sheet = profitSizesSheet();
  const width = PROFIT_SIZES_HEADERS.length;
  const at = {};
  if (sheet.getLastRow() > 1)
    sheet
      .getRange(2, 1, sheet.getLastRow() - 1, 1)
      .getValues()
      .forEach(function (row, index) {
        if (Number(row[0])) at[Number(row[0])] = index;
      });
  const now = new Date();
  const fresh = [];
  Object.keys(volumes).forEach(function (key) {
    const nmId = Number(key);
    const value = volumes[key];
    if (value.liters == null && value.rebill == null) return;
    const tail = [value.liters != null ? value.liters : '', value.rebill != null ? value.rebill : '', now];
    if (at[nmId] != null) sheet.getRange(at[nmId] + 2, PROFIT_CARD_COLUMNS + 1, 1, tail.length).setValues([tail]);
    else fresh.push([nmId, cabinet.name, '', '', '', '', ''].concat(tail));
  });
  if (fresh.length) sheet.getRange(sheet.getLastRow() + 1, 1, fresh.length, width).setValues(fresh);
}

// Обратная доставка возврата, ₽: тариф без коэффициента склада (в отчётах «От клиента при возврате» = доставка / 1,7).
function returnLogisticsFor(tariff, liters) {
  const forward = logisticsFor(tariff, liters);
  return forward != null && tariff.coef > 0 ? (forward * 100) / tariff.coef : null;
}

// Платы WB за единицу, кроме логистики: возмещение издержек по перемещению (среднее по отчётам) и обработка FBS.
function wbFeesFor(ctx, item) {
  return (ctx.rebill[item.nmId] || 0) + (item.seller ? WB_FBS_PROCESSING : 0);
}
