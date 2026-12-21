// --- Телеграм-бот WB: раздел дневного отчёта «Чистая прибыль» — по выкупам и по заказам дня отчёта ---
// Только в отчёте за вчера (утренний, кнопка «Отчёт за вчера», /report). Считаются товары, у которых есть закупка на листе
// «Агент — товары» (туда её загружает «Бот → Агент по рекламе → Загрузить закупку и сборку (текстом)» из Закуп.txt).
// Товары без закупки в прибыль не входят: их число и сумма — отдельной строкой.
//
// По выкупам — продажи дня из метода статистики «Продажи» (12-reports.yaml, сверено 11.12.2026):
// GET https://statistics-api.wildberries.ru/api/v1/supplier/sales?dateFrom=ГГГГ-ММ-ДД — продажи и возвраты, изменённые
// после dateFrom (время по Москве), до 80 000 строк; дальше — запрос с lastChangeDate последней строки. 1 запрос в минуту,
// категория токена «Статистика». Поля: date — дата и время продажи; saleID — S… продажа, R… возврат; nmId; subject;
// warehouseName; warehouseType («Склад WB» / «Склад продавца»); priceWithDisc — цена со скидкой продавца, от неё WB
// считает forPay; forPay — к перечислению продавцу, то есть уже без комиссии WB и эквайринга. WB пишет, что данные
// предварительные, точные — в детализации отчёта реализации, а priceWithDisc и forPay могут быть 0 до суток. Тогда
// к перечислению оценивается долей, как у заказов (ниже).
//   Прибыль выкупа = к перечислению − логистика − платы WB − налог − закупка − сборка.
//   Возврат (R…): деньги уходят обратно, товар возвращается, WB берёт обратную доставку —
//   к прибыли −(к перечислению − налог − закупка + обратная доставка).
//
// По заказам — заказы дня из «Ленты заказов» (её загружает bot-categories.gs), без отменённых. Цена — sellerPrice (цена
// со скидкой продавца), склад — isMp (true — склад продавца, FBS). Это прогноз «если всё выкупят»: к перечислению =
// цена × доля forPay / priceWithDisc. Доля берётся по продажам за 7 дней: у этого товара, иначе у его предмета, иначе
// по кабинету, иначе по комиссии предмета из тарифов WB, иначе «Прибыль: расходы WB, % от цены» листа «Агент».
//
// Логистика — оценка по тарифам WB (10-rates.yaml, сверено 11.12.2026):
// GET https://common-api.wildberries.ru/api/v1/tariffs/box?date=ГГГГ-ММ-ДД → response.data.warehouseList[]: warehouseName,
// boxDeliveryBase / boxDeliveryLiter / boxDeliveryCoefExpr — FBW (первый литр, каждый следующий, коэффициент склада, %);
// boxDeliveryMarketplaceBase / …Liter / …CoefExpr — FBS. Числа строками с запятой («78,2»), «-» — тарифа нет;
// коэффициент уже учтён в ₽. 60 запросов в минуту. FBS — тариф «Свой склад РФ», как на сайте (server/sima/sima-profit.js);
// FBW — тариф склада продажи, иначе «Склад WB РФ». Товары до литра — ступени SMALL_LITERS × коэффициент склада.
// Возврат — ещё и обратная доставка: тариф без коэффициента склада (как «От клиента при возврате» в отчётах реализации).
// Платы WB за единицу: обработка FBS 10 ₽ и возмещение издержек по перемещению — среднее по отчётам (bot-profit-wb.gs).
// Не учтены: индекс локализации, логистика невыкупов в «По заказам», хранение, приёмка, штрафы.
// Объём — сначала объём WB по отчётам реализации (bot-profit-wb.gs), иначе по габаритам карточки: POST https://content-api.wildberries.ru/content/v2/get/cards/list { settings: { cursor:
// { limit }, filter: { textSearch: артикул WB, withPhoto: -1 } } } → cards[]: nmID, dimensions { length, width, height }
// в см (02-items.yaml, сверено 11.12.2026: textSearch — поиск по артикулу продавца, артикулу WB и баркоду). 80 запросов
// в минуту, интервал 750 мс, категория «Контент». Объёмы запоминаются на листе «Прибыль — габариты». За один отчёт
// дозапрашивается не больше PROFIT_SIZE_LOOKUPS товаров. У товаров без объёма — средняя логистика посчитанных.
// Комиссия предмета (если продаж для доли нет): GET https://common-api.wildberries.ru/api/v1/tariffs/commission?locale=ru
// → report[]: subjectName, kgvpMarketplace (FBS, %), paidStorageKgvp (FBW, %). 1 запрос в минуту.
// Налог — «Налог, %» товара на листе «Агент — товары», иначе «Прибыль: налог, %» листа «Агент»; от цены продажи.
// Реклама — расход дня по товарам из статистики кампаний (fullstats, days[].apps[].nms[].sum), только товаров с закупкой.

const PROFIT_SIZES_SHEET = 'Прибыль — габариты';
// Первые 7 столбцов — по карточке, остальные — по отчётам реализации WB (bot-profit-wb.gs).
const PROFIT_SIZES_HEADERS = ['Артикул WB', 'Кабинет', 'Объём, л', 'Длина, см', 'Ширина, см', 'Высота, см', 'Обновлено', 'Объём WB, л', 'Возмещение WB, ₽', 'По отчётам WB'];
const PROFIT_SIZE_LOOKUPS = 40; // карточек за отчёт (~0,8 с на каждую)
const PROFIT_SIZE_RETRY_DAYS = 7; // карточку без габаритов спрашиваем снова не раньше чем через неделю
const PROFIT_SALES_DAYS = 7; // продажи за столько дней — для доли «к перечислению»
const SALES_PAGE = 80000;
const CONTENT_API = 'https://content-api.wildberries.ru';
const COMMON_API = 'https://common-api.wildberries.ru';
const FBS_TARIFF = 'Свой склад РФ';
const FBW_TARIFF = 'Склад WB РФ';
// Логистика товаров до литра включительно: [до скольких литров, ₽ при коэффициенте 100%] — как на сайте.
const SMALL_LITERS = [
  [0.2, 23],
  [0.4, 26],
  [0.6, 29],
  [0.8, 30],
  [1, 32]
];

// feed — лента заказов (с начала предыдущего дня) или null, если не загрузилась; subjects — { nmId: предмет };
// adByNm — { nmId: расход на рекламу за день, ₽ }. top — итоги для начала отчёта (bot-summary.gs): сюда записываются
// сумма выкупов дня и предыдущего дня и прибыль по заказам и по выкупам.
function profitSection(cabinet, day, feed, subjects, adByNm, top) {
  const title = '💰 <b>Чистая прибыль</b> за ' + dayLabel(day);
  const settings = getAgentSettings();
  let sales;
  try {
    sales = loadSales(cabinet.token, addDays(day, -PROFIT_SALES_DAYS));
  } catch (error) {
    top.buyouts = { error: error.message };
    top.profitError = error.message;
    return title + ': ' + escapeHtml(error.message);
  }
  const salesOfDay = function (date) {
    return sales.filter(function (sale) {
      return String(sale.date || '').slice(0, 10) === date;
    });
  };
  const daySales = salesOfDay(day);
  // Сумма выкупов — все товары кабинета, и без закупки тоже; цена — как в расчёте прибыли (saleItem).
  const salePrice = function (sale) {
    return saleItem({ subjects: {} }, sale).price;
  };
  top.buyouts = sumOf(daySales.filter(isSale), salePrice);
  top.buyouts.beforeSum = sumOf(salesOfDay(addDays(day, -1)).filter(isSale), salePrice).sum;
  const costs = loadCosts();
  if (!Object.keys(costs).length) {
    top.profitError = 'нет закупки ни у одного товара';
    return title + ': нет закупки ни у одного товара — загрузите Закуп.txt: Бот → Агент по рекламе → Загрузить закупку и сборку (текстом).';
  }
  const ctx = { token: cabinet.token, day: day, settings: settings, costs: costs, subjects: subjects || {}, shares: payShares(sales), commission: null, notes: [], sizes: {}, rebill: {}, fromReports: {} };
  const orders = feed
    ? feedOfDay(feed, day).filter(function (order) {
        return order.status !== 'cancel';
      })
    : [];

  const need = [];
  daySales.concat(orders).forEach(function (item) {
    const nmId = Number(item.nmId);
    if (costs[nmId] && need.indexOf(nmId) < 0) need.push(nmId);
  });
  try {
    ctx.tariffs = loadBoxTariffs(cabinet.token, day);
  } catch (error) {
    ctx.tariffs = {};
    ctx.notes.push('тарифы логистики WB не загрузились (' + error.message + ') — логистика не учтена');
  }
  refreshReportVolumes(cabinet, ctx);
  loadSizes(cabinet, need, ctx);

  const buyouts = profitTotals(
    ctx,
    daySales.filter(isSale).map(function (sale) {
      return saleItem(ctx, sale);
    })
  );
  const returns = returnTotals(
    ctx,
    daySales
      .filter(function (sale) {
        return /^R/.test(String(sale.saleID));
      })
      .map(function (sale) {
        return saleItem(ctx, sale);
      })
  );
  const ordered = profitTotals(
    ctx,
    orders.map(function (order) {
      return {
        nmId: Number(order.nmId),
        subject: ctx.subjects[order.nmId] || '',
        price: Math.abs(Number(order.sellerPrice) || 0),
        pay: null,
        seller: order.isMp === true,
        warehouse: order.warehouseName || ''
      };
    })
  );
  let adWith = 0;
  let adWithout = 0;
  Object.keys(adByNm || {}).forEach(function (nmId) {
    if (costs[Number(nmId)]) adWith += adByNm[nmId];
    else adWithout += adByNm[nmId];
  });
  // Прибыль: по заказам — заказы минус реклама, по выкупам — выкупы и возвраты минус реклама; null — считать не из чего.
  top.profitOrders = feed && ordered.count ? ordered.profit - adWith : null;
  top.profitBuyouts = buyouts.count || returns.count ? buyouts.profit + returns.effect - adWith : null;
  if (!feed) top.profitError = 'лента заказов не загрузилась';
  return formatProfit(title, ctx, buyouts, returns, feed ? ordered : null, adWith, adWithout, top);
}

function isSale(sale) {
  return /^S/.test(String(sale.saleID));
}

// Строка продажи или возврата → позиция расчёта. pay null — к перечислению ещё 0 (WB не досчитал), будет оценка долей.
function saleItem(ctx, sale) {
  let price = Math.abs(Number(sale.priceWithDisc) || 0);
  if (!price) price = Math.abs(Number(sale.totalPrice) || 0) * (1 - (Number(sale.discountPercent) || 0) / 100);
  const pay = Math.abs(Number(sale.forPay) || 0);
  return {
    nmId: Number(sale.nmId),
    subject: sale.subject || ctx.subjects[sale.nmId] || '',
    price: price,
    pay: pay > 0 ? pay : null,
    seller: sale.warehouseType === 'Склад продавца',
    warehouse: sale.warehouseName || ''
  };
}

// { nmId: { cost, assembly, tax } } — товары листа «Агент — товары» с закупкой (tax — свой налог товара или null).
function loadCosts() {
  const sheet = agentBook().getSheetByName(AGENT_PRODUCTS_SHEET);
  const costs = {};
  if (!sheet || sheet.getLastRow() < 2) return costs;
  sheet
    .getRange(2, 1, sheet.getLastRow() - 1, AGENT_PRODUCT_HEADERS.length)
    .getValues()
    .forEach(function (row) {
      const nmId = Number(row[1]);
      const cost = numberOrNull(row[3]);
      if (!nmId || cost == null) return;
      costs[nmId] = { cost: cost, assembly: numberOrNull(row[4]) || 0, tax: numberOrNull(row[6]) };
    });
  return costs;
}

// Продажи и возвраты, изменённые после dateFrom. Строк больше 80 000 — следующая страница через минуту (лимит метода).
function loadSales(token, dateFrom) {
  const rows = [];
  const seen = {};
  let from = dateFrom;
  for (let page = 0; page < 5; page++) {
    if (page) Utilities.sleep(61000);
    const data = limitedFetch(token, STATS_API + '/api/v1/supplier/sales?dateFrom=' + encodeURIComponent(from), {}, 'Статистика', 'продаж');
    const batch = Array.isArray(data) ? data : [];
    batch.forEach(function (sale) {
      const key = String(sale.saleID || '') + '|' + String(sale.srid || '');
      if (seen[key]) return;
      seen[key] = true;
      rows.push(sale);
    });
    if (batch.length < SALES_PAGE) break;
    from = batch[batch.length - 1].lastChangeDate;
  }
  return rows;
}

// Доля «к перечислению» от цены по продажам с уже посчитанным forPay: { nm: {}, subject: {}, all } — суммы pay и price.
function payShares(sales) {
  const shares = { nm: {}, subject: {}, all: { pay: 0, price: 0 } };
  const add = function (group, key, pay, price) {
    const item = (group[key] = group[key] || { pay: 0, price: 0 });
    item.pay += pay;
    item.price += price;
  };
  sales.forEach(function (sale) {
    const price = Number(sale.priceWithDisc);
    const pay = Number(sale.forPay);
    if (!isSale(sale) || !(price > 0) || !(pay > 0)) return;
    add(shares.nm, Number(sale.nmId), pay, price);
    if (sale.subject) add(shares.subject, sale.subject, pay, price);
    shares.all.pay += pay;
    shares.all.price += price;
  });
  return shares;
}

function shareOf(ctx, item) {
  const ratio = function (group) {
    return group && group.price > 0 ? group.pay / group.price : null;
  };
  // По порядку, до первого найденного: тарифы комиссий запрашиваются, только если продаж для доли нет совсем.
  const steps = [
    function () { return ratio(ctx.shares.nm[item.nmId]); },
    function () { return item.subject ? ratio(ctx.shares.subject[item.subject]) : null; },
    function () { return ratio(ctx.shares.all); },
    function () { return commissionShare(ctx, item); }
  ];
  for (let i = 0; i < steps.length; i++) {
    const value = steps[i]();
    if (value != null) return value;
  }
  return 1 - settingNumber(ctx.settings, 'Прибыль: расходы WB, % от цены') / 100;
}

// 1 − комиссия предмета из тарифов WB; null — нет предмета или тарифа. Тарифы — один запрос за отчёт, по надобности.
function commissionShare(ctx, item) {
  if (!item.subject) return null;
  if (ctx.commission === null) {
    ctx.commission = {};
    try {
      const data = limitedFetch(ctx.token, COMMON_API + '/api/v1/tariffs/commission?locale=ru', {}, 'любая', 'комиссий');
      ((data && data.report) || []).forEach(function (fee) {
        if (fee && fee.subjectName) ctx.commission[fee.subjectName] = fee;
      });
    } catch (error) {
      ctx.notes.push('комиссии WB не загрузились (' + error.message + ')');
    }
  }
  const fee = ctx.commission[item.subject];
  const value = fee ? Number(item.seller ? fee.kgvpMarketplace : fee.paidStorageKgvp) : NaN;
  return isFinite(value) && value > 0 ? 1 - value / 100 : null;
}

// { склад: { fbw: тариф, fbs: тариф } }, тариф — { base, liter, coef } или null.
function loadBoxTariffs(token, day) {
  const data = limitedFetch(token, COMMON_API + '/api/v1/tariffs/box?date=' + day, {}, 'любая', 'тарифов');
  const list = (data && data.response && data.response.data && data.response.data.warehouseList) || [];
  const tariffs = {};
  list.forEach(function (row) {
    const name = String(row.warehouseName || '').trim();
    if (!name) return;
    const pick = function (base, liter, coef) {
      const tariff = { base: tariffNumber(row[base]), liter: tariffNumber(row[liter]), coef: tariffNumber(row[coef]) };
      return tariff.base != null && tariff.liter != null && tariff.coef != null ? tariff : null;
    };
    tariffs[name] = {
      fbw: pick('boxDeliveryBase', 'boxDeliveryLiter', 'boxDeliveryCoefExpr'),
      fbs: pick('boxDeliveryMarketplaceBase', 'boxDeliveryMarketplaceLiter', 'boxDeliveryMarketplaceCoefExpr')
    };
  });
  return tariffs;
}

function tariffNumber(value) {
  const text = String(value == null ? '' : value).replace(',', '.').replace(/\s/g, '');
  const number = Number(text);
  return text !== '' && isFinite(number) ? number : null;
}

function tariffFor(ctx, item) {
  const tariffs = ctx.tariffs || {};
  if (item.seller) return (tariffs[FBS_TARIFF] && tariffs[FBS_TARIFF].fbs) || null;
  return (tariffs[item.warehouse] && tariffs[item.warehouse].fbw) || (tariffs[FBW_TARIFF] && tariffs[FBW_TARIFF].fbw) || null;
}

// Логистика одной единицы, ₽; null — нет объёма или тарифа.
function logisticsFor(tariff, liters) {
  if (!tariff || !(liters > 0)) return null;
  if (liters > 1) return tariff.base + tariff.liter * (liters - 1);
  const step = SMALL_LITERS.filter(function (pair) {
    return liters <= pair[0];
  })[0];
  return (step[1] * tariff.coef) / 100;
}

// Итоги по позициям: товары с закупкой — в прибыль, без закупки — в noCost.
function profitTotals(ctx, items) {
  const total = { count: 0, revenue: 0, pay: 0, logistics: 0, fees: 0, tax: 0, cost: 0, assembly: 0, estimatedPay: 0, estimatedLogistics: 0, noLogistics: 0, noCost: { count: 0, revenue: 0 } };
  const priced = [];
  items.forEach(function (item) {
    const cost = ctx.costs[item.nmId];
    if (!cost) {
      total.noCost.count++;
      total.noCost.revenue += item.price;
      return;
    }
    let pay = item.pay;
    if (pay == null) {
      pay = item.price * shareOf(ctx, item);
      total.estimatedPay++;
    }
    const tariff = tariffFor(ctx, item);
    priced.push({ item: item, cost: cost, pay: pay, tariff: tariff, logistics: logisticsFor(tariff, ctx.sizes[item.nmId]) });
  });
  const known = priced.filter(function (entry) {
    return entry.logistics != null;
  });
  const average = known.length
    ? known.reduce(function (sum, entry) {
        return sum + entry.logistics;
      }, 0) / known.length
    : null;
  priced.forEach(function (entry) {
    let logistics = entry.logistics;
    if (logistics == null) {
      // Объёма нет: средняя логистика посчитанных, а если таких нет — как за 1 литр по тарифу склада.
      logistics = average != null ? average : logisticsFor(entry.tariff, 1);
      if (logistics == null) total.noLogistics++;
      else total.estimatedLogistics++;
    }
    const rate = entry.cost.tax != null ? entry.cost.tax : settingNumber(ctx.settings, 'Прибыль: налог, %');
    total.count++;
    total.revenue += entry.item.price;
    total.pay += entry.pay;
    total.logistics += logistics || 0;
    total.fees += wbFeesFor(ctx, entry.item);
    total.tax += (entry.item.price * rate) / 100;
    total.cost += entry.cost.cost;
    total.assembly += entry.cost.assembly;
  });
  total.profit = total.pay - total.logistics - total.fees - total.tax - total.cost - total.assembly;
  return total;
}

// Возвраты дня: −(к перечислению − налог − закупка + обратная доставка) по товарам с закупкой.
function returnTotals(ctx, items) {
  const total = { count: 0, effect: 0, logistics: 0, noCost: 0 };
  items.forEach(function (item) {
    const cost = ctx.costs[item.nmId];
    if (!cost) {
      total.noCost++;
      return;
    }
    const pay = item.pay != null ? item.pay : item.price * shareOf(ctx, item);
    const rate = cost.tax != null ? cost.tax : settingNumber(ctx.settings, 'Прибыль: налог, %');
    const back = returnLogisticsFor(tariffFor(ctx, item), ctx.sizes[item.nmId]) || 0;
    total.count++;
    total.logistics += back;
    total.effect -= pay - (item.price * rate) / 100 - cost.cost + back;
  });
  return total;
}

// Объёмы товаров, л, — в ctx.sizes { nmId: литры }: объём WB по отчётам, иначе по карточке. Возмещения WB на продажу —
// в ctx.rebill, товары с объёмом WB — в ctx.fromReports. Сначала лист «Прибыль — габариты», недостающие объёмы — из
// карточек WB (и на лист).
function loadSizes(cabinet, nmIds, ctx) {
  const notes = ctx.notes;
  const sheet = profitSizesSheet();
  const width = PROFIT_SIZES_HEADERS.length;
  const rows = sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, width).getValues() : [];
  const sizes = ctx.sizes;
  const at = {};
  rows.forEach(function (row, index) {
    const nmId = Number(row[0]);
    if (!nmId) return;
    at[nmId] = index;
    if (Number(row[7]) > 0) {
      sizes[nmId] = Number(row[7]);
      ctx.fromReports[nmId] = true;
    } else if (Number(row[2]) > 0) sizes[nmId] = Number(row[2]);
    if (Number(row[8]) > 0) ctx.rebill[nmId] = Number(row[8]);
  });
  const now = Date.now();
  const missing = nmIds.filter(function (nmId) {
    if (sizes[nmId]) return false;
    if (at[nmId] == null) return true;
    const checked = rows[at[nmId]][6];
    const time = checked instanceof Date ? checked.getTime() : Date.parse(checked);
    return !(time > now - PROFIT_SIZE_RETRY_DAYS * 86400000);
  });
  const fresh = [];
  let failed = '';
  missing.slice(0, PROFIT_SIZE_LOOKUPS).forEach(function (nmId, index) {
    if (failed) return;
    if (index) Utilities.sleep(800); // интервал метода — 750 мс
    let card;
    try {
      card = findCard(cabinet.token, nmId);
    } catch (error) {
      failed = error.message;
      return;
    }
    const d = (card && card.dimensions) || {};
    const liters = d.length > 0 && d.width > 0 && d.height > 0 ? Math.round(((d.length * d.width * d.height) / 1000) * 1000) / 1000 : '';
    const row = [nmId, cabinet.name, liters, d.length || '', d.width || '', d.height || '', new Date()];
    if (liters) sizes[nmId] = liters;
    // Столбцы по отчётам WB не трогаем: у существующей строки пишутся только столбцы карточки.
    if (at[nmId] != null) sheet.getRange(at[nmId] + 2, 1, 1, PROFIT_CARD_COLUMNS).setValues([row]);
    else fresh.push(row.concat(['', '', '']));
  });
  if (fresh.length) sheet.getRange(sheet.getLastRow() + 1, 1, fresh.length, width).setValues(fresh);
  if (failed) notes.push('габариты карточек не загрузились (' + failed + ')');
  else if (missing.length > PROFIT_SIZE_LOOKUPS) notes.push('габариты ещё ' + (missing.length - PROFIT_SIZE_LOOKUPS) + ' товаров загрузятся в следующих отчётах');
}

function profitSizesSheet() {
  const book = agentBook();
  const width = PROFIT_SIZES_HEADERS.length;
  let sheet = book.getSheetByName(PROFIT_SIZES_SHEET);
  if (!sheet) {
    sheet = book.insertSheet(PROFIT_SIZES_SHEET);
    sheet.setFrozenRows(1);
  }
  // Лист, созданный до столбцов «по отчётам WB», получает их заголовки.
  if (sheet.getRange(1, width).getValue() !== PROFIT_SIZES_HEADERS[width - 1])
    sheet.getRange(1, 1, 1, width).setValues([PROFIT_SIZES_HEADERS]).setFontWeight('bold');
  return sheet;
}

// Карточка товара по артикулу WB (поиск может вернуть и другие карточки — берём с этим nmID); null — не нашлась.
function findCard(token, nmId) {
  const data = limitedFetch(
    token,
    CONTENT_API + '/content/v2/get/cards/list',
    { method: 'post', contentType: 'application/json', payload: JSON.stringify({ settings: { cursor: { limit: 100 }, filter: { textSearch: String(nmId), withPhoto: -1 } } }) },
    'Контент',
    'карточек'
  );
  return (
    ((data && data.cards) || []).filter(function (card) {
      return Number(card.nmID) === nmId;
    })[0] || null
  );
}

function signedRub(value) {
  return (value < 0 ? '−' : '+') + rub(Math.abs(value));
}

// top.profitOrders и top.profitBuyouts — прибыль уже за вычетом рекламы (profitSection).
function formatProfit(title, ctx, buyouts, returns, ordered, adWith, adWithout, top) {
  const lines = [title];
  const costLine = function (total) {
    return (
      'минус: логистика ' + rub(total.logistics) + (total.fees >= 1 ? ' · платы WB ' + rub(total.fees) : '') + ' · налог ' + rub(total.tax) + ' · закупка ' + rub(total.cost) +
      (total.assembly ? ' · сборка ' + rub(total.assembly) : '') + (adWith ? ' · реклама ' + rub(adWith) : '')
    );
  };
  // Сначала заказы дня, потом выкупы.
  if (!ordered) lines.push('📦 <b>По заказам</b>: лента заказов не загрузилась — см. «Заказы по категориям».');
  else if (ordered.count) {
    lines.push(
      '📦 <b>По заказам: ' + signedRub(top.profitOrders) + '</b>\n' +
        'заказано ' + num(ordered.count) + ' шт. на ' + rub(ordered.revenue) + ' · к перечислению ~' + rub(ordered.pay) + '\n' +
        costLine(ordered)
    );
  } else lines.push('📦 <b>По заказам</b>: заказов товаров с закупкой не было.');
  if (top.profitBuyouts != null) {
    lines.push(
      '🛍 <b>По выкупам: ' + signedRub(top.profitBuyouts) + '</b>\n' +
        'выкуплено ' + num(buyouts.count) + ' шт. на ' + rub(buyouts.revenue) + ' · к перечислению ' + (buyouts.estimatedPay ? '~' : '') + rub(buyouts.pay) + '\n' +
        costLine(buyouts) +
        (returns.count
          ? '\n↩️ возвраты ' + num(returns.count) + ' шт.: ' + signedRub(returns.effect) + (returns.logistics >= 1 ? ' (в т. ч. обратная доставка ' + rub(returns.logistics) + ')' : '')
          : '')
    );
  } else lines.push('🛍 <b>По выкупам</b>: выкупов товаров с закупкой не было.');

  const without = [];
  if (ordered && ordered.noCost.count) without.push('заказы ' + num(ordered.noCost.count) + ' шт. на ' + rub(ordered.noCost.revenue));
  if (buyouts.noCost.count) without.push('выкупы ' + num(buyouts.noCost.count) + ' шт. на ' + rub(buyouts.noCost.revenue));
  if (returns.noCost) without.push('возвраты ' + num(returns.noCost) + ' шт.');
  if (adWithout >= 1) without.push('реклама ' + rub(adWithout));
  if (without.length) lines.push('⚠️ Без закупки, в прибыль не вошли: ' + without.join(', ') + '. Закупка — лист «Агент — товары».');

  const fromReports = Object.keys(ctx.fromReports).filter(function (nmId) {
    return ctx.costs[nmId];
  }).length;
  const notes = [
    'налог ' + decimal(settingNumber(ctx.settings, 'Прибыль: налог, %'), 0) + '% от цены продажи (или свой у товара)',
    'логистика — по тарифам WB, объём ' + (fromReports ? 'по начислениям WB (у ' + fromReports + ' товаров с закупкой), иначе ' : '') +
      'по карточкам; без индекса локализации; в «По заказам» нет логистики невыкупов',
    'платы WB — обработка FBS ' + WB_FBS_PROCESSING + ' ₽/шт. и возмещение издержек по перемещению (среднее по отчётам)'
  ];
  const guessed = buyouts.estimatedLogistics + (ordered ? ordered.estimatedLogistics : 0);
  const missing = buyouts.noLogistics + (ordered ? ordered.noLogistics : 0);
  if (guessed) notes.push('у ' + guessed + ' шт. габаритов нет — логистика средняя');
  if (missing) notes.push('у ' + missing + ' шт. логистика не посчитана (нет тарифа)');
  if (buyouts.estimatedPay) notes.push('у ' + buyouts.estimatedPay + ' выкупов WB ещё не посчитал «к перечислению» — оценка');
  lines.push('<i>' + escapeHtml(notes.concat(ctx.notes).join('; ')) + '.</i>');
  return lines.join('\n');
}
