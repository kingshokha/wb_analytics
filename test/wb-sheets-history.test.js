const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Поддельный лист Google: сетка значений, вставка строк, сортировка диапазона; calls — какие операции были.
function fakeSheet(name, calls) {
  const sheet = { name, rows: [], maxRows: 1000, frozen: 0 };
  const range = (row, column, rowCount = 1, columnCount = 1) => ({
    getValues: () =>
      Array.from({ length: rowCount }, (_, r) =>
        Array.from({ length: columnCount }, (_, c) => (sheet.rows[row - 1 + r] || [])[column - 1 + c] ?? '')
      ),
    setValues(values) {
      calls.push(`${name}: запись строк ${row}–${row + values.length - 1}`);
      values.forEach((line, r) => {
        const target = (sheet.rows[row - 1 + r] = sheet.rows[row - 1 + r] || []);
        line.forEach((value, c) => (target[column - 1 + c] = value));
      });
      return this;
    },
    sort({ column: by, ascending }) {
      calls.push(`${name}: сортировка`);
      const part = sheet.rows.slice(row - 1, row - 1 + rowCount);
      part.sort((a, b) => (ascending ? 1 : -1) * (a[by - 1] - b[by - 1]));
      sheet.rows.splice(row - 1, rowCount, ...part);
      return this;
    },
    setNumberFormat() {
      return this;
    },
    setFontWeight() {
      return this;
    },
    setBackground() {
      return this;
    }
  });
  Object.assign(sheet, {
    getName: () => name,
    getRange: range,
    getLastRow: () => {
      for (let i = sheet.rows.length; i > 0; i--)
        if ((sheet.rows[i - 1] || []).some(value => value !== '' && value !== undefined)) return i;
      return 0;
    },
    getLastColumn: () => Math.max(0, ...sheet.rows.map(row => row.length)),
    getMaxRows: () => sheet.maxRows,
    insertRowsAfter: (after, count) => {
      calls.push(`${name}: вставка ${count} строк после ${after}`);
      sheet.rows.splice(after, 0, ...Array.from({ length: count }, () => []));
      sheet.maxRows += count;
    },
    clear: () => (sheet.rows = []),
    autoResizeColumns() {},
    setFrozenRows: count => (sheet.frozen = count)
  });
  return sheet;
}

function script() {
  const sheets = {},
    calls = [],
    props = {};
  const book = {
    getSheetByName: name => sheets[name] || null,
    insertSheet: name => (sheets[name] = fakeSheet(name, calls))
  };
  const context = vm.createContext({
    SpreadsheetApp: { getActive: () => book },
    Utilities: { sleep() {} },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: key => props[key] ?? null, setProperty: (key, value) => (props[key] = value) })
    }
  });
  for (const file of ['wb-sheets.gs', 'wb-prices.gs', 'wb-cards.gs'])
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'google-sheets', file), 'utf8'), context);
  // Константы скрипта объявлены через const — свойствами контекста они не становятся, читаем их выражением.
  const value = name => vm.runInContext(name, context);
  return { context, book, sheets, calls, props, value };
}

// Остатки: кабинет | тип | склад | артикул | артикул продавца | название | остаток | обновлено.
const stock = (quantity, at) => ['Samiri', 'FBS', 'Коледино', 305722141, 'дж', 'Геймпад', quantity, at];
const writeStocks = ({ context, book, value }, rows, now) =>
  context.writeWithHistory(book, [], now, {
    name: 'Остатки',
    headers: value('STOCK_HEADERS'),
    rows,
    failed: {},
    tracked: [6],
    key: row => row.slice(0, 4).join('|'),
    absent: { column: 6, value: 0 },
    section: row => row[1],
    id: row => row[3],
    label: row => row[2],
    title: row => row[5],
    log: { name: 'История остатков', headers: value('STOCK_HISTORY_HEADERS') }
  });

test('история остатков: новые строки — в конец листа, история пишется раньше самого листа', () => {
  const env = script(),
    { sheets, calls } = env;
  const t1 = new Date('2026-11-25T09:18:00Z'),
    t2 = new Date('2026-11-25T10:18:00Z'),
    t3 = new Date('2026-11-25T11:18:00Z');
  writeStocks(env, [stock(2, t1)], t1); // первое обновление кабинета — без истории
  writeStocks(env, [stock(1, t2)], t2);
  calls.length = 0;
  writeStocks(env, [stock(10, t3)], t3);
  const history = sheets['История остатков'].rows.slice(1).map(row => [row[0].toISOString(), row[6], row[7]]);
  assert.deepEqual(history, [
    [t2.toISOString(), 2, 1],
    [t3.toISOString(), 1, 10]
  ]);
  // Дописано в конец (строка 3), без вставки в начало, и до перезаписи листа «Остатки».
  const historyWrite = calls.findIndex(line => line === 'История остатков: запись строк 3–3'),
    stockWrite = calls.findIndex(line => line.startsWith('Остатки: запись строк 2'));
  assert.ok(historyWrite >= 0, calls.join('\n'));
  assert.ok(historyWrite < stockWrite, 'история пишется раньше листа');
  assert.ok(!calls.some(line => line.startsWith('История остатков: вставка')), 'строк хватает — ничего не вставляется');
});

test('старая «История», где новые строки были сверху, один раз сортируется по времени — ничего не удаляется', () => {
  const { context, book, sheets, calls, props, value } = script();
  const sheet = book.insertSheet('История');
  const old = [3, 2, 1].map(day => [new Date(Date.UTC(2026, 10, day)), 'Samiri', 'Цены', 1, 'Товар', 'Цена', day, day + 1]);
  sheet.rows = [value('HISTORY_HEADERS').slice(), ...old];
  sheet.maxRows = 4;
  const now = new Date(Date.UTC(2026, 10, 4));
  context.appendRows(sheet, value('HISTORY_HEADERS'), [[now, 'Samiri', 'Цены', 1, 'Товар', 'Цена', 4, 5]]);
  assert.deepEqual(
    sheets['История'].rows.slice(1).map(row => row[0].getUTCDate()),
    [1, 2, 3, 4]
  );
  assert.equal(props['appendLayout:История'], '1');
  // Второй раз не сортируется; лист кончился — строки добавляются в конец листа, а не после заголовка.
  calls.length = 0;
  context.appendRows(sheet, value('HISTORY_HEADERS'), [[new Date(Date.UTC(2026, 10, 5)), 'Samiri', 'Цены', 1, 'Товар', 'Цена', 5, 6]]);
  assert.ok(!calls.includes('История: сортировка'));
  assert.ok(calls.includes('История: вставка 1 строк после 5'), calls.join('\n'));
  assert.equal(sheets['История'].rows.length, 6);
});

test('doGet по артикулу отдаёт самые свежие строки, хотя новые теперь внизу листа', () => {
  const { context, book, value } = script();
  const sheet = book.insertSheet('История');
  // Даты — из контекста скрипта: в Google Таблице ячейки дат — Date того же окружения (instanceof Date).
  const date = ms => vm.runInContext(`new Date(${ms})`, context);
  sheet.rows = [
    value('HISTORY_HEADERS').slice(),
    ...Array.from({ length: 3005 }, (_, i) => [date(Date.UTC(2026, 0, 1) + i * 3600000), 'Samiri', 'Цены', 7, 'Товар', 'Цена', i, i + 1])
  ];
  const props = { WB_SITE_KEY: 'k' };
  context.PropertiesService = { getScriptProperties: () => ({ getProperty: key => props[key] ?? null }) };
  context.ContentService = { createTextOutput: text => ({ setMimeType: () => JSON.parse(text) }), MimeType: { JSON: 'json' } };
  const result = context.doGet({ parameter: { key: 'k', id: '7' } });
  assert.equal(result.items.length, 3000);
  assert.equal(result.items[0].before, 3004, 'первая — самая свежая');
});

// Отдельный запуск цен (google-sheets/wb-prices.gs): триггеры, блокировка и ответы WB — подделки.
function pricesScript({ busy = false, price = 1000 } = {}) {
  const env = script();
  const triggers = [];
  const trigger = (handler, after) => ({ handler, after, getHandlerFunction: () => handler });
  env.triggers = triggers;
  env.props.WB_CABINETS = JSON.stringify([{ name: 'Samiri', token: 't' }]);
  env.context.ScriptApp = {
    getProjectTriggers: () => triggers.slice(),
    deleteTrigger: item => triggers.splice(triggers.indexOf(item), 1),
    newTrigger: handler => ({ timeBased: () => ({ after: ms => ({ create: () => triggers.push(trigger(handler, ms)) }) }) })
  };
  env.context.LockService = { getScriptLock: () => ({ tryLock: () => !busy, releaseLock() {} }) };
  env.setPrice = value => (price = value);
  // Карточки: cardRequests — тела запросов; cardsReply(settings) — ответ (по умолчанию одна карточка и её курсор).
  env.cardRequests = [];
  env.cardsReply = () => ({
    cards: [{ nmID: 7, title: 'Зарядка 67W', vendorCode: 'xiaomi 67w' }],
    cursor: { updatedAt: '2026-11-29T10:00:00Z', nmID: 7, total: 1 }
  });
  env.context.UrlFetchApp = {
    fetch: (url, options) => {
      const settings = url.includes('cards/list') && JSON.parse(options.payload).settings;
      if (settings) env.cardRequests.push(settings);
      const body = settings
        ? env.cardsReply(settings)
        : {
            data: {
              listGoods: [
                {
                  nmID: 7,
                  vendorCode: 'xiaomi 67w',
                  discount: 50,
                  sizes: [{ price, discountedPrice: price / 2, clubDiscountedPrice: price / 2 }]
                }
              ]
            }
          };
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(body) };
    }
  };
  return env;
}

test('цены пишутся отдельным запуском: лист «Цены», изменение в «Историю», строка времени в «Журнал»', () => {
  const env = pricesScript();
  env.triggers.push({ getHandlerFunction: () => 'refreshPrices' }, { getHandlerFunction: () => 'refreshAll' });
  env.context.refreshPrices();
  assert.deepEqual(
    env.triggers.map(t => t.getHandlerFunction()),
    ['refreshAll'],
    'отработавший разовый запуск цен убран, часовой — остался'
  );
  assert.deepEqual(env.sheets['Цены'].rows[1].slice(0, 7), ['Samiri', 7, 'xiaomi 67w', 'Зарядка 67W', 1000, 50, 500]);
  env.setPrice(1500);
  env.context.refreshPrices();
  const changes = env.sheets['История'].rows.slice(1).filter(row => row[2] === 'Цены');
  assert.ok(
    changes.some(row => row[5] === 'Цена со скидкой, ₽' && row[6] === 500 && row[7] === 750),
    JSON.stringify(changes)
  );
  const log = env.sheets['Журнал обновлений'].rows.map(row => row[2]);
  assert.ok(
    log.some(text => /^цены — время: загрузка из WB \d+ с, запись \d+ с; изменений цен \d+/.test(text)),
    log.join('\n')
  );
  assert.ok(log.includes('цены: 1 товаров; карточки: загружены все (1)'), log.join('\n'));
});

test('карточки: первый раз — все, дальше только изменённые после курсора, остальные названия — с листа «Цены»', () => {
  const env = pricesScript();
  env.context.refreshPrices();
  assert.deepEqual(env.cardRequests[0], { sort: { ascending: true }, cursor: { limit: 100 }, filter: { withPhoto: -1 } });
  assert.deepEqual(JSON.parse(env.props['cardsCursor:Samiri']), { updatedAt: '2026-11-29T10:00:00Z', nmID: 7 });
  // Новых карточек нет: WB отдаёт пустую страницу — название берётся с листа «Цены», курсор не сбрасывается.
  env.cardsReply = () => ({ cards: [], cursor: { total: 0 } });
  env.context.refreshPrices();
  assert.deepEqual(env.cardRequests[1].cursor, { limit: 100, updatedAt: '2026-11-29T10:00:00Z', nmID: 7 });
  assert.equal(env.sheets['Цены'].rows[1][3], 'Зарядка 67W');
  assert.deepEqual(JSON.parse(env.props['cardsCursor:Samiri']), { updatedAt: '2026-11-29T10:00:00Z', nmID: 7 });
  // Карточку переименовали — новое название приходит догрузкой.
  env.cardsReply = () => ({
    cards: [{ nmID: 7, title: 'Зарядка 67W GaN', vendorCode: 'xiaomi 67w' }],
    cursor: { updatedAt: '2026-11-29T12:00:00Z', nmID: 7, total: 1 }
  });
  env.context.refreshPrices();
  assert.equal(env.sheets['Цены'].rows[1][3], 'Зарядка 67W GaN');
  assert.equal(JSON.parse(env.props['cardsCursor:Samiri']).updatedAt, '2026-11-29T12:00:00Z');
  // Ошибка WB по карточкам — цены всё равно пишутся с известными названиями.
  env.cardsReply = () => {
    throw new Error('нет');
  };
  env.context.UrlFetchApp.fetch = ((fetch, base) => (url, options) => (url.includes('cards/list') ? fetch() : base(url, options)))(
    () => ({ getResponseCode: () => 401, getContentText: () => '' }),
    env.context.UrlFetchApp.fetch
  );
  env.context.refreshPrices();
  assert.equal(env.sheets['Цены'].rows[1][3], 'Зарядка 67W GaN');
  assert.ok(
    env.sheets['Журнал обновлений'].rows.some(row =>
      /карточки \(названия и артикулы продавца\) не получены: WB не принял токен/.test(row[2])
    )
  );
});

test('цены: занято другим обновлением — повтор через 5 минут; общее обновление ставит цены через минуту', () => {
  const busy = pricesScript({ busy: true });
  busy.context.refreshPrices();
  assert.deepEqual(
    busy.triggers.map(t => [t.handler, t.after]),
    [['refreshPrices', 300000]]
  );
  assert.equal(busy.sheets['Цены'], undefined);
  const env = pricesScript();
  env.context.schedulePrices();
  env.context.schedulePrices();
  assert.deepEqual(
    env.triggers.map(t => [t.handler, t.after]),
    [['refreshPrices', 60000]],
    'один разовый запуск, без дублей'
  );
});

test('doGet ?log=1 отдаёт последние строки «Журнала обновлений»', () => {
  const { context, book, value } = script();
  const sheet = book.insertSheet('Журнал обновлений');
  const date = ms => vm.runInContext(`new Date(${ms})`, context);
  sheet.rows = [
    value('LOG_HEADERS').slice(),
    [date(Date.UTC(2026, 10, 29, 9)), '—', 'новая'],
    [date(Date.UTC(2026, 10, 29, 8)), 'Samiri', 'старая']
  ];
  const props = { WB_SITE_KEY: 'k' };
  context.PropertiesService = { getScriptProperties: () => ({ getProperty: key => props[key] ?? null }) };
  context.ContentService = { createTextOutput: text => ({ setMimeType: () => JSON.parse(text) }), MimeType: { JSON: 'json' } };
  const result = context.doGet({ parameter: { key: 'k', log: '1', limit: '1' } });
  assert.deepEqual(result.log, [{ at: '2026-11-29T09:00:00.000Z', cabinet: '—', result: 'новая' }]);
  assert.equal(context.doGet({ parameter: { key: 'нет', log: '1' } }).error, 'Неверный ключ доступа к таблице');
});

test('карточки: большой кабинет грузится по частям — предел времени, курсор сохраняется, следующий прогон продолжает', () => {
  const env = pricesScript();
  // 250 карточек, по 100 на странице; страница — карточки после курсора по возрастанию nmID.
  env.cardsReply = settings => {
    const after = settings.cursor.nmID || 0;
    const cards = Array.from({ length: Math.min(100, 250 - after) }, (_, i) => ({
      nmID: after + i + 1,
      title: `Товар ${after + i + 1}`,
      vendorCode: `v${after + i + 1}`
    }));
    const last = cards[cards.length - 1];
    return { cards, cursor: last ? { updatedAt: `t${last.nmID}`, nmID: last.nmID, total: cards.length } : { total: 0 } };
  };
  const notes = [];
  const first = env.context.cardsFor(env.book, { name: 'Samiri', token: 't' }, notes, Date.now() - 1);
  assert.equal(Object.keys(first).length, 100, 'время вышло — только одна страница');
  assert.match(notes[0], /загружено 100, остальные — в следующий прогон/);
  assert.deepEqual(JSON.parse(env.props['cardsCursor:Samiri']), { updatedAt: 't100', nmID: 100 });
  // Лист «Цены» уже с названиями первой сотни — следующий прогон продолжает с курсора, без начала заново.
  env.book.insertSheet('Цены').rows = [
    vm.runInContext('PRICE_HEADERS', env.context).slice(),
    ...Object.keys(first).map(id => ['Samiri', Number(id), first[id].vendorCode, first[id].title])
  ];
  const second = env.context.cardsFor(env.book, { name: 'Samiri', token: 't' }, [], Date.now() + 60000);
  assert.equal(Object.keys(second).length, 250);
  assert.equal(second[250].title, 'Товар 250');
  assert.deepEqual(
    env.cardRequests.map(settings => settings.cursor.nmID || 0),
    [0, 100, 200]
  );
});
