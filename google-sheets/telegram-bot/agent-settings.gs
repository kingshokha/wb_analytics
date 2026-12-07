// --- Агент по рекламе: настройки (лист «Агент»), кампании (лист «Агент — кампании»), журнал действий ---
// Лист «Агент — товары» (закупка и допустимый ДРР) — в agent-profit.gs.
// Настройки и пороги правил задаются на листе «Агент» (Параметр | Значение | Пояснение). Недостающие параметры
// дописываются в конец листа, свои значения пользователя не перезаписываются. Лист «Агент — кампании» агент дополняет
// новыми кампаниями и обновляет в нём название, оплату и статус; столбцы с решениями пользователя не трогает.
// Журнал «Агент — действия» только дописывается.

const AGENT_SHEET = 'Агент';
const AGENT_CAMPAIGNS_SHEET = 'Агент — кампании';
const AGENT_LOG_SHEET = 'Агент — действия';
const AGENT_LOG_HEADERS = ['Когда', 'Кабинет', 'Кампания', 'Правило', 'Действие', 'Было', 'Стало', 'Режим', 'Статус', 'Кто', 'Почему', 'ID'];
const AGENT_CAMPAIGN_HEADERS = ['Кабинет', 'ID кампании', 'Название', 'Оплата', 'Статус', 'Агент управляет', 'Целевой ДРР, %', 'Мин. ставка, ₽', 'Макс. ставка, ₽', 'Пополнять бюджет', 'Обновлено'];
const AGENT_DEFAULTS = [
  ['Агент включён', 'да', 'да / нет. В Telegram: /agent_stop — остановить, /agent_start — включить, /agent — состояние.'],
  ['Кабинеты', 'все', 'Названия кабинетов бота через запятую или «все».'],
  ['Только кампании', '', 'ID кампаний через запятую — агент управляет только ими, остальные не трогает, даже если в листе «Агент — кампании» у них «да». Пусто — все кампании, где «Агент управляет» = да.'],
  ['Час ежедневных правил', 9, 'Ставки, расход без заказов, остановленные кампании и пересечения проверяются раз в день, начиная с этого часа (часовой пояс таблицы). Бюджет — каждый час.'],
  ['Окно анализа, дней', 3, 'Сколько последних полных дней (по вчера включительно) смотреть для ДРР и расхода без заказов. WB досчитывает расход 3 дня, поэтому меньше 3 не советую.'],
  ['Лимит: режим', 'совет', 'выкл / совет / авто. Дневной лимит расхода: дошла кампания до лимита за сегодня (по Москве) — пауза до конца дня, утром агент запускает её снова. Проверка каждый час, поэтому расход может немного превысить лимит.'],
  ['Лимит: расход в день, ₽', 0, 'На каждую кампанию под управлением агента. 0 — лимита нет.'],
  ['Бюджет: режим', 'совет','выкл / совет / авто. Пополнение бюджета активных кампаний, пока он не кончился.'],
  ['Бюджет: пополнять, если остатка меньше чем на, часов', 12, 'Считается по среднему расходу кампании в дни, когда она работала (последние 7 полных дней).'],
  ['Бюджет: сумма пополнения, дней расхода', 1, 'Сумма = средний дневной расход × дни, вверх до 100 ₽, не меньше минимума WB (1 000 ₽).'],
  ['Бюджет: не больше в сутки на кабинет, ₽', 3000, 'Все пополнения агента за день, включая применённые советы.'],
  ['Бюджет: источник', 'единый счёт', 'единый счёт / счёт продвижения / бонусы.'],
  ['Бюджет: сначала бонусы', 'да', 'да / нет. Если бонусов хватает на всю сумму — платить ими.'],
  ['Остановленные: режим', 'совет', 'выкл / совет. Кампании на паузе с бюджетом 0 ₽, которые тратили за последние 7 дней и держали ДРР не выше цели: предложить пополнить и запустить. Только советом — агент не знает, остановили вы их сами или кончился бюджет.'],
  ['Без заказов: режим', 'совет', 'выкл / совет / авто. Пауза активной кампании, которая за окно потратила порог и не дала ни одного заказа.'],
  ['Без заказов: порог расхода за окно, ₽', 1000, ''],
  ['Ставки: режим', 'совет', 'выкл / совет / авто. Снижение и повышение ставок активных кампаний по ДРР за окно.'],
  ['Ставки: целевой ДРР, %', 15, 'Для всех кампаний; свой — в листе «Агент — кампании».'],
  ['Ставки: снижать на, %', 10, 'Если ДРР за окно выше цели. Не ниже минимальной ставки WB и «Мин. ставки» кампании.'],
  ['Ставки: повышать на, %', 10, 'Если ДРР за окно ниже цели × коэффициент и заказов не меньше порога. Только если у кампании задана «Макс. ставка».'],
  ['Ставки: повышать, если ДРР ниже цели ×', 0.7, ''],
  ['Ставки: заказов за окно для повышения', 3, ''],
  ['Ставки: минимальный расход за окно, ₽', 300, 'Если кампания потратила меньше — данных мало, ставки не трогаем.'],
  ['Ставки: не менять чаще, дней', 2, 'После изменения ставок кампании ждать столько дней, чтобы увидеть результат.'],
  ['Пересечения: режим', 'совет', 'выкл / совет. Сообщить, если товар сразу в нескольких активных кампаниях: они конкурируют за показы.'],
  ['Ставки: цель', 'ДРР', 'ДРР / прибыль. «прибыль» — целевой ДРР кампании считается по товарам из закупки, сборки, расходов WB, налога и желаемой прибыли (лист «Агент — товары»). Товары без закупки — по «Ставки: целевой ДРР». Цель кампании в листе «Агент — кампании» важнее.'],
  ['Прибыль: расходы WB, % от цены', 30, 'Комиссия, логистика, хранение, эквайринг — в среднем, в процентах от цены заказа. Свой процент товара — в листе «Агент — товары».'],
  ['Прибыль: налог, %', 6, ''],
  ['Прибыль: желаемая прибыль, %', 10, 'Сколько процентов цены должно остаться после рекламы. Допустимый ДРР = 100 − расходы WB − налог − (закупка + сборка) / цена × 100 − желаемая прибыль.'],
  ['Позиция: целевая', 10, 'Медианная позиция товаров кампании в поиске (метод WB «Позиции карточек»). Если ДРР ниже цели, а позиция хуже этой — агент предлагает поднять ставки (только до «Макс. ставки»). 0 — позицию не учитывать.'],
  ['Кластеры: режим', 'совет', 'выкл / совет / авто. Исключение (минус-фразы) поисковых кластеров, которые за окно кластеров набрали клики и расход, но не дали ни одного заказа. Только кампании CPM: в CPC WB не даёт исключать запросы.'],
  ['Кластеры: окно, дней', 7, 'Полные дни по вчера включительно.'],
  ['Кластеры: кликов без заказа, не меньше', 20, 'Минимум кликов, чтобы судить о кластере по заказам.'],
  ['Кластеры: расход без заказа, не меньше, ₽', 300, 'Кластеры с меньшим расходом за окно не исключаются совсем.'],
  ['Кластеры: ждать заказов по конверсии кампании', 2, 'Кластер без заказов исключается, только если кликов в нём столько, что при средней конверсии кластеров кампании (заказы / клики) ждали бы хотя бы столько заказов.'],
  ['Кластеры: не исключать, если доля корзин от средней не меньше, %', 50, 'Корзины без заказа — заказ может прийти позже. Если доля корзин от кликов не меньше этой части от средней по кампании, кластер не исключается.'],
  ['Кластеры: CTR ниже среднего по кампании, %', 50, 'Кластер без корзин и заказов с CTR ниже этой части от среднего CTR кампании — нецелевой запрос: в CPM деньги уходят за показы. Исключается, даже если кликов мало.'],
  ['Кластеры: показов для оценки CTR, не меньше', 1000, ''],
  ['Кластеры: позиция для оценки CTR, не хуже', 20, 'На далёких позициях CTR низкий и у хорошего запроса — там дело в ставке. Такие кластеры по CTR не исключаются.'],
  ['Кластеры: цена заказа выше допустимой ×', 3, 'Кластер с заказами исключается, если заказ в нём обходится дороже допустимого (средняя цена заказа × целевой ДРР) во столько раз. 0 — кластеры с заказами не исключать.'],
  ['Кластеры: не больше за один совет', 15,'Самые затратные кластеры кампании; остальные — в следующий раз.'],
  ['Итог изменений: через, дней', 3, 'Через сколько полных дней после изменения ставок, паузы, запуска или минус-фраз агент сравнивает показатели «до» и «после» и присылает итог. Пока итог по ставкам, паузе или запуску не подведён, ставки этой кампании агент не трогает: одно изменение за раз. Кластеры решаются каждый день, их итог считается от первого исключения.']
];

function agentBook() {
  const id = botProps().getProperty('SHEET_ID');
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActive();
}

function ensureAgentSheets() {
  const book = agentBook();
  let sheet = book.getSheetByName(AGENT_SHEET);
  if (!sheet) {
    sheet = book.insertSheet(AGENT_SHEET);
    sheet.getRange(1, 1, 1, 3).setValues([['Параметр', 'Значение', 'Пояснение']]).setFontWeight('bold');
    sheet.setFrozenRows(1);
    sheet.setColumnWidth(1, 360);
    sheet.setColumnWidth(3, 600);
  }
  const present = sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues().map(function (row) { return String(row[0]); }) : [];
  const missing = AGENT_DEFAULTS.filter(function (item) {
    return present.indexOf(item[0]) < 0;
  });
  if (missing.length) sheet.getRange(sheet.getLastRow() + 1, 1, missing.length, 3).setValues(missing);
  [[AGENT_CAMPAIGNS_SHEET, AGENT_CAMPAIGN_HEADERS], [AGENT_PRODUCTS_SHEET, AGENT_PRODUCT_HEADERS], [AGENT_LOG_SHEET, AGENT_LOG_HEADERS]].forEach(function (pair) {
    if (book.getSheetByName(pair[0])) return;
    const created = book.insertSheet(pair[0]);
    created.getRange(1, 1, 1, pair[1].length).setValues([pair[1]]).setFontWeight('bold');
    created.setFrozenRows(1);
  });
}

// Настройки: { параметр: значение }. Числа можно писать с запятой.
function getAgentSettings() {
  ensureAgentSheets();
  const sheet = agentBook().getSheetByName(AGENT_SHEET);
  const settings = {};
  AGENT_DEFAULTS.forEach(function (item) {
    settings[item[0]] = item[1];
  });
  if (sheet.getLastRow() > 1)
    sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues().forEach(function (row) {
      if (row[0] !== '' && row[1] !== '') settings[String(row[0]).trim()] = row[1];
    });
  return settings;
}

function settingNumber(settings, key) {
  const value = Number(String(settings[key]).replace(',', '.').replace(/\s/g, ''));
  return isFinite(value) ? value : Number(String(AGENT_DEFAULTS.filter(function (item) { return item[0] === key; })[0][1]).replace(',', '.'));
}

function settingYes(value) {
  return /^(да|yes|true|1|вкл)/i.test(String(value).trim());
}

// выкл / совет / авто. «авто» там, где оно не разрешено, считается советом.
function settingMode(settings, key, allowAuto) {
  const value = String(settings[key] || '').trim().toLowerCase();
  if (/^авто/.test(value)) return allowAuto ? 'авто' : 'совет';
  if (/^сов/.test(value)) return 'совет';
  return 'выкл';
}

function setAgentEnabled(enabled) {
  setAgentSetting('Агент включён', enabled ? 'да' : 'нет');
}

// Меняет значение параметра на листе «Агент». Возвращает прежнее значение. Неизвестный параметр — ошибка.
function setAgentSetting(key, value) {
  ensureAgentSheets();
  const sheet = agentBook().getSheetByName(AGENT_SHEET);
  const keys = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  for (let i = 0; i < keys.length; i++)
    if (String(keys[i][0]).trim() === key) {
      const cell = sheet.getRange(i + 2, 2);
      const before = cell.getValue();
      cell.setValue(value);
      return before;
    }
  throw new Error('на листе «' + AGENT_SHEET + '» нет параметра «' + key + '»');
}

// Строки листа кампаний: { 'кабинет|id': { row, values } }. Новые кампании дописываются, у известных обновляются
// только название, оплата, статус и время. Решения пользователя (управляет, ДРР, ставки, пополнять) не трогаются.
function syncAgentCampaigns(cabinetName, adverts) {
  const sheet = agentBook().getSheetByName(AGENT_CAMPAIGNS_SHEET);
  const width = AGENT_CAMPAIGN_HEADERS.length;
  const rows = sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, width).getValues() : [];
  const index = {};
  rows.forEach(function (row, i) {
    index[row[0] + '|' + row[1]] = i;
  });
  const now = new Date();
  const fresh = [];
  const result = {};
  adverts.forEach(function (advert) {
    const key = cabinetName + '|' + advert.advertId;
    const payment = paymentLabel(advert);
    const status = STATUS_NAMES[advert.status] || String(advert.status);
    if (index[key] == null) {
      const row = [cabinetName, advert.advertId, advert.settings.name, payment, status, 'да', '', '', '', 'да', now];
      fresh.push(row);
      result[advert.advertId] = row;
      return;
    }
    const row = rows[index[key]];
    if (row[2] !== advert.settings.name || row[3] !== payment || row[4] !== status)
      sheet.getRange(index[key] + 2, 3, 1, 3).setValues([[advert.settings.name, payment, status]]);
    result[advert.advertId] = row;
  });
  if (fresh.length) sheet.getRange(sheet.getLastRow() + 1, 1, fresh.length, width).setValues(fresh);
  // Настройки кампании для правил.
  const options = {};
  Object.keys(result).forEach(function (id) {
    const row = result[id];
    options[id] = {
      managed: settingYes(row[5]),
      targetDrr: numberOrNull(row[6]),
      minBid: numberOrNull(row[7]),
      maxBid: numberOrNull(row[8]),
      deposit: settingYes(row[9])
    };
  });
  return options;
}

// ID из «Только кампании» (пустой список — ограничения нет). Одно число таблица хранит как число, поэтому через String.
function onlyCampaigns(settings) {
  return String(settings['Только кампании'] == null ? '' : settings['Только кампании']).match(/\d+/g) || [];
}

function numberOrNull(value) {
  if (value === '' || value == null) return null;
  const number = Number(String(value).replace(',', '.').replace(/\s/g, ''));
  return isFinite(number) && number > 0 ? number : null;
}

const STATUS_NAMES = { 4: 'готова к запуску', 7: 'завершена', 9: 'активна', 11: 'на паузе' };

function paymentLabel(advert) {
  const payment = String(advert.settings.paymentType || '').toLowerCase();
  if (payment === 'cpc') return 'CPC';
  return (advert.settings.placements || []).indexOf('combined') >= 0 ? 'CPM единая' : 'CPM ручная';
}

function appendAgentLog(row) {
  try {
    ensureAgentSheets();
    agentBook().getSheetByName(AGENT_LOG_SHEET).appendRow(row);
  } catch (error) {
    console.error('Журнал агента: ' + error.message);
  }
}
