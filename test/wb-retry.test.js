'use strict';
// Повтор запросов к WB (wbRequestRetry, server/core/base.js): 429, обрыв связи, 5xx — повтор; 4XX — сразу ошибка.
const test = require('node:test');
const assert = require('node:assert/strict');
const { wbRequestRetry } = require('../server/core/base');

const URL_STOCKS = 'https://marketplace-api.wildberries.ru/api/v3/stocks/1';

test('wbRequestRetry повторяет запрос после обрыва связи и 429, пока WB не ответит', async () => {
  const realFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls++;
    if (calls === 1) throw new TypeError('fetch failed');
    if (calls === 2) return new Response('{"title":"too many requests"}', { status: 429, headers: { 'X-Ratelimit-Retry': '0' } });
    return new Response('{"stocks":[{"chrtId":11,"amount":5}]}', { status: 200 });
  };
  try {
    const result = await wbRequestRetry('token', URL_STOCKS, { method: 'POST', body: { chrtIds: [11] } });
    assert.deepEqual(result, { stocks: [{ chrtId: 11, amount: 5 }] });
    assert.equal(calls, 3);
  } finally {
    global.fetch = realFetch;
  }
});

test('wbRequestRetry не повторяет ответы 4XX, кроме 429: 409 с причинами уходит дальше как есть', async () => {
  const realFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls++;
    return new Response('[{"code":"NotFound","data":[{"chrtId":11}]}]', { status: 409 });
  };
  try {
    await assert.rejects(
      wbRequestRetry('token', URL_STOCKS, { method: 'PUT', body: { stocks: [{ chrtId: 11, amount: 1 }] } }),
      error => error.status === 409 && Array.isArray(error.details)
    );
    assert.equal(calls, 1);
  } finally {
    global.fetch = realFetch;
  }
});
