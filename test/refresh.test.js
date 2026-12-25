const test = require('node:test');
const assert = require('node:assert/strict');
const { refreshAtFrom, refreshDue, refreshPoint, withRefresh } = require('../server/core/refresh');
const { analyticsCache, cachedAnalytics } = require('../server/core/base');
const { progressiveList } = require('../server/core/lists');

const pause = () => new Promise(resolve => setTimeout(resolve, 5));
// Нажатие «Обновить» сейчас; как и браузер, каждый запрос шлёт своё текущее время (X-Client-Now).
function press() {
  const at = Date.now();
  return {
    get headers() {
      return { 'x-refresh-at': String(at), 'x-client-now': String(Date.now()) };
    }
  };
}
const pressed = () => press();

test('момент нажатия «Обновить» переводится на часы сервера', () => {
  // Часы браузера отстают на 4 000 000 мс: нажали 2 с назад по его часам — значит, 2 с назад и по часам сервера.
  assert.equal(refreshAtFrom({ 'x-refresh-at': '1000', 'x-client-now': '3000' }, 4_003_000), 4_001_000);
  assert.equal(refreshAtFrom({}, 10), 0);
  assert.equal(refreshAtFrom({ 'x-refresh-at': 'abc', 'x-client-now': '3000' }, 10), 0);
  assert.equal(refreshAtFrom({ 'x-refresh-at': '5000', 'x-client-now': '3000' }, 10), 0, 'нажатие из будущего не считается');
  assert.equal(refreshAtFrom({ 'x-refresh-at': '0', 'x-client-now': String(2 * 3_600_000) }, 10), 0, 'старше часа не считается');
});

test('refreshDue: только данные старше нажатия и ещё не обновлявшиеся после него', () => {
  assert.equal(refreshPoint(), 0);
  assert.equal(refreshDue(1), false, 'без «Обновить» ничего не устаревает');
  withRefresh(pressed(), () => {
    const at = refreshPoint();
    assert.ok(at > 0);
    assert.equal(refreshDue(at - 1), true);
    assert.equal(refreshDue(at + 1), false, 'сохранено после нажатия');
    assert.equal(refreshDue(at - 1, at + 1), false, 'после нажатия уже начинали обновлять');
  });
});

test('cachedAnalytics: «Обновить» загружает заново один раз, даже если срок кэша не вышел', async () => {
  const key = 'test-refresh:' + Math.random();
  let calls = 0;
  const loader = async () => ++calls;
  assert.equal(await cachedAnalytics(key, loader, 60_000), 1);
  assert.equal(await cachedAnalytics(key, loader, 60_000), 1, 'без «Обновить» — из кэша');
  await pause();
  const request = pressed();
  assert.equal(await withRefresh(request, () => cachedAnalytics(key, loader, 60_000)), 2, 'после нажатия — заново');
  assert.equal(await withRefresh(request, () => cachedAnalytics(key, loader, 60_000)), 2, 'то же нажатие — уже свежее');
  analyticsCache.delete(key);
});

test('cachedAnalytics: ошибка загрузки после «Обновить» — прежние данные, повтор только при новом нажатии', async () => {
  const key = 'test-refresh-error:' + Math.random();
  let calls = 0;
  await cachedAnalytics(key, async () => 'старое', 60_000);
  await pause();
  const failing = async () => {
    calls++;
    throw new Error('WB не ответил');
  };
  const request = pressed();
  assert.equal(await withRefresh(request, () => cachedAnalytics(key, failing, 60_000)), 'старое');
  assert.equal(await withRefresh(request, () => cachedAnalytics(key, failing, 60_000)), 'старое');
  assert.equal(calls, 1, 'переспрашивание после того же нажатия не повторяет загрузку');
  analyticsCache.delete(key);
});

test('progressiveList: «Обновить» собирает готовый список заново один раз', async () => {
  const key = 'test-list:' + Math.random();
  let runs = 0;
  const run = async () => ({ rows: [++runs] });
  assert.deepEqual((await progressiveList(key, 60_000, false, run)).rows, [1]);
  await pause();
  assert.deepEqual((await progressiveList(key, 60_000, false, run)).rows, [1]);
  const request = pressed();
  await withRefresh(request, () => progressiveList(key, 60_000, false, run));
  await pause();
  assert.deepEqual((await withRefresh(request, () => progressiveList(key, 60_000, false, run))).rows, [2]);
  assert.deepEqual((await withRefresh(request, () => progressiveList(key, 60_000, false, run))).rows, [2]);
  assert.equal(runs, 2);
});
