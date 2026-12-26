const test = require('node:test');
const assert = require('node:assert/strict');
const { createBlockedCards, normalizeBlocked } = require('../server/cards/blocked-cards');

test('блокировки: отчёт WB → причина по артикулу, пустой ответ — пусто', () => {
  assert.deepEqual(
    normalizeBlocked({
      report: [
        { nmId: 82722944, reason: ' Контакты на фото ' },
        { nmId: 5, reason: '' }
      ]
    }),
    { 82722944: 'Контакты на фото', 5: 'WB не указал причину' }
  );
  assert.deepEqual(normalizeBlocked(null), {});
  assert.deepEqual(normalizeBlocked({ report: null }), {});
});

test('блокировки: обязательные sort и order, токен и кэш своего кабинета, «Обновить» — не чаще раза в минуту', async () => {
  const calls = [];
  const blocked = createBlockedCards({
    isDemo: id => id === 'demo',
    tokenFor: id => `token-${id}`,
    wbRequest: async (token, url) => {
      calls.push([token, new URL(url)]);
      return { report: [{ nmId: 7, reason: 'Причина' }] };
    },
    cachedAnalytics: async (key, loader, ttl) => {
      calls.push([key, ttl]);
      return loader();
    }
  });
  assert.deepEqual((await blocked('4')).byNmId, { 7: 'Причина' });
  assert.deepEqual(calls[0], ['cards-blocked:4', 30 * 60_000]);
  assert.equal(calls[1][0], 'token-4');
  assert.equal(calls[1][1].pathname, '/api/v1/analytics/banned-products/blocked');
  assert.equal(calls[1][1].searchParams.get('sort'), 'nmId');
  assert.equal(calls[1][1].searchParams.get('order'), 'asc');
  await blocked('4', true);
  assert.deepEqual(calls[2], ['cards-blocked:4', 60_000]);
  const before = calls.length;
  assert.equal((await blocked('demo')).demo, true);
  assert.equal(calls.length, before, 'демо — без запросов к WB');
});
