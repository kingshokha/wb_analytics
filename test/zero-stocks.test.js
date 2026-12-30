const test = require('node:test');
const assert = require('node:assert/strict');

// Запросы к WB подменяются до загрузки модулей: модули берут функции из core/base при подключении.
const base = require('../server/core/base');
const calls = [];
let stocksOf = {};
let rejectPut = null;
base.cabinets = () => [{ id: '7', name: 'Тест' }];
base.tokenFor = () => 'token';
base.wait = async () => {};
base.cachedAnalytics = (key, loader) => loader();
base.wbRequest = async (token, url, options = {}) => {
  calls.push({ url, method: options.method || 'GET', body: options.body });
  if (url.endsWith('/content/v2/get/cards/trash'))
    return {
      cards: [
        { nmID: 11, trashedAt: '2026-12-01T00:00:00Z', sizes: [{ chrtID: 101 }, { chrtID: 102 }] },
        { nmID: 22, trashedAt: '2026-12-01T00:00:00Z', sizes: [{ chrtID: 201 }] },
        { nmID: 33, trashedAt: '2026-12-01T00:00:00Z', sizes: [{ chrtID: 301 }] }
      ]
    };
  if (url.endsWith('/api/v3/warehouses'))
    return [
      { id: 1, name: 'FBS', deliveryType: 1 },
      { id: 2, name: 'DBS', deliveryType: 2 },
      { id: 3, name: 'Удаляется', deliveryType: 1, isDeleting: true }
    ];
  const warehouse = url.match(/\/api\/v3\/stocks\/(\w+)$/)?.[1];
  if (warehouse && options.method === 'POST')
    return {
      stocks: options.body.chrtIds
        .filter(chrtId => stocksOf[`${warehouse}:${chrtId}`] !== undefined)
        .map(chrtId => ({ chrtId, amount: stocksOf[`${warehouse}:${chrtId}`] }))
    };
  if (warehouse && options.method === 'PUT') {
    if (rejectPut) throw rejectPut;
    options.body.stocks.forEach(item => (stocksOf[`${warehouse}:${item.chrtId}`] = item.amount));
    return null;
  }
  throw new Error(`Неожиданный запрос ${url}`);
};
// Остатки и корзина ходят в WB через запрос с повтором — подменяется тем же.
base.wbRequestRetry = (...args) => base.wbRequest(...args);
const { zeroTrashStocks } = require('../server/stocks/zero-stocks');

test('обнуляет только положительные остатки выбранных карточек корзины на всех складах продавца', async () => {
  calls.length = 0;
  rejectPut = null;
  stocksOf = { '1:101': 5, '1:102': 0, '2:101': 2, '2:201': 7, '1:301': 9 };
  const result = await zeroTrashStocks({ cabinet: '7', confirm: true, nmIds: [11, 22] });
  assert.equal(result.positions, 3);
  assert.equal(result.units, 14);
  assert.deepEqual(result.byNmId, { 11: { before: 7, remaining: 0 }, 22: { before: 7, remaining: 0 } });
  const puts = calls.filter(call => call.method === 'PUT');
  assert.deepEqual(
    puts.map(call => [call.url.split('/').pop(), call.body.stocks]),
    [
      ['1', [{ chrtId: 101, amount: 0 }]],
      ['2', [{ chrtId: 101, amount: 0 }, { chrtId: 201, amount: 0 }]]
    ]
  );
  // Склад, который удаляется, не трогается; карточка 33 не выбрана — её остаток остаётся.
  assert.ok(!calls.some(call => call.url.endsWith('/stocks/3')));
  assert.equal(stocksOf['1:301'], 9);
});

test('без подтверждения и без карточек корзины — ошибка, без остатков — ничего не записывает', async () => {
  await assert.rejects(zeroTrashStocks({ cabinet: '7', nmIds: [11] }), /Подтвердите/);
  await assert.rejects(zeroTrashStocks({ cabinet: '7', confirm: true, nmIds: [999] }), /нет в корзине/);
  calls.length = 0;
  stocksOf = { '1:101': 0 };
  const result = await zeroTrashStocks({ cabinet: '7', confirm: true, nmIds: [11] });
  assert.equal(result.positions, 0);
  assert.ok(!calls.some(call => call.method === 'PUT'));
});

test('если WB не принял ни одной позиции — ошибка с причиной', async () => {
  stocksOf = { '1:201': 3 };
  rejectPut = Object.assign(new Error('409'), { status: 409, details: [{ code: 'StocksUpdateBlock', data: [] }] });
  await assert.rejects(zeroTrashStocks({ cabinet: '7', confirm: true, nmIds: [22] }), /блокировки продавца/);
  rejectPut = null;
});
