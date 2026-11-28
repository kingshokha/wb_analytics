// --- Фоновый скрипт расширения «WB Pulse: цены для акций» ---
// Запрос от сайта (site-bridge.js) → открыть в фоне (неактивной вкладкой) страницу цен кабинета WB с меткой
// #wbsync=<номер>, дождаться товаров от page-hook.js (через page-relay.js), закрыть вкладку и вернуть результат.
// Вкладка закрывается в любом случае — при успехе, ошибке и по таймауту. Исключение — WB перекинул на вход:
// тогда вкладка остаётся и становится активной, а сайт получает «Войдите в кабинет WB».
// Не чаще раза в 10 минут: в пределах 10 минут после выгрузки повторный запрос (без force) получает последний
// результат, а вкладка не открывается. Только чтение: расширение не нажимает кнопки и не вызывает других методов WB.
'use strict';

const PRICES_URL = 'https://seller.wildberries.ru/discount-and-prices/main-table';
const CACHE_MS = 10 * 60_000;
// 60 секунд без вестей от вкладки — таймаут. У кабинета на 15 000 товаров выгрузка идёт дольше минуты, поэтому
// отсчёт начинается заново с каждой порцией (PROGRESS); всего — не больше 5 минут.
const IDLE_MS = 60_000;
const TOTAL_MS = 5 * 60_000;

// Последний результат: товары — только в памяти (их бывает на несколько мегабайт), время и кабинет — и в storage,
// чтобы правило 10 минут работало и после того, как Chrome усыпил фоновый скрипт.
let last = null;
let job = null;

function finish(result, keepTab) {
  if (!job) return;
  const current = job;
  job = null;
  clearTimeout(current.idle);
  clearTimeout(current.total);
  if (!keepTab && current.tabId != null) chrome.tabs.remove(current.tabId).catch(() => {});
  current.resolve(result);
}
function restartIdle() {
  if (!job) return;
  clearTimeout(job.idle);
  job.idle = setTimeout(() => finish({ ok: false, error: 'Кабинет WB не ответил за 60 секунд' }), IDLE_MS);
}

async function startJob() {
  const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  let resolve;
  const promise = new Promise(done => (resolve = done));
  job = { requestId, tabId: null, resolve, promise, idle: 0, total: 0 };
  job.total = setTimeout(() => finish({ ok: false, error: 'Выгрузка не уложилась в 5 минут' }), TOTAL_MS);
  restartIdle();
  try {
    const tab = await chrome.tabs.create({ url: `${PRICES_URL}#wbsync=${requestId}`, active: false });
    if (job && job.requestId === requestId) job.tabId = tab.id;
    else chrome.tabs.remove(tab.id).catch(() => {});
  } catch (error) {
    finish({ ok: false, error: `Не удалось открыть кабинет WB: ${error.message}` });
  }
  return promise;
}

async function handleRequest(force) {
  if (job) return job.promise;
  if (!force) {
    const saved = last || (await chrome.storage.local.get('promosLast')).promosLast || null;
    if (saved && Date.now() - Date.parse(saved.fetchedAt) < CACHE_MS)
      return { ok: true, cached: true, fetchedAt: saved.fetchedAt, supplier: saved.supplier || null, goods: last ? last.goods : null };
  }
  const result = await startJob();
  if (result.ok) {
    last = { fetchedAt: result.fetchedAt, supplier: result.supplier, goods: result.goods };
    chrome.storage.local.set({ promosLast: { fetchedAt: result.fetchedAt, supplier: result.supplier } });
  }
  return result;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Запрос сайта — только от моста на странице сайта (не от страниц кабинета WB).
  if (message && message.kind === 'promos-request' && sender.tab && !/^https:\/\/seller\.wildberries\.ru\//.test(sender.url || '')) {
    handleRequest(message.force === true).then(sendResponse);
    return true;
  }
  // Данные со страницы кабинета — только из своей вкладки и с номером текущего запроса.
  if (
    message &&
    message.kind === 'promos-page' &&
    job &&
    sender.tab &&
    sender.tab.id === job.tabId &&
    message.requestId === job.requestId
  ) {
    if (message.type === 'PROGRESS') restartIdle();
    if (message.type === 'FAIL') finish({ ok: false, error: message.error || 'Ошибка на странице кабинета WB' });
    if (message.type === 'DATA')
      finish({
        ok: true,
        fetchedAt: new Date().toISOString(),
        supplier: message.supplier || null,
        goods: Array.isArray(message.goods) ? message.goods : []
      });
  }
  return false;
});

// WB перекинул со страницы цен (обычно — на вход в кабинет): вкладку не закрываем, показываем её.
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (!job || tabId !== job.tabId) return;
  const url = change.url || (change.status === 'complete' ? tab.url : '');
  if (!url || url.startsWith('https://seller.wildberries.ru/discount-and-prices')) return;
  chrome.tabs.update(tabId, { active: true }).catch(() => {});
  finish(
    { ok: false, loginRequired: true, error: 'Войдите в кабинет WB: вкладка кабинета открыта, после входа нажмите «Обновить акции»' },
    true
  );
});
// Вкладку закрыли вручную — ждать нечего.
chrome.tabs.onRemoved.addListener(tabId => {
  if (job && tabId === job.tabId) {
    job.tabId = null;
    finish({ ok: false, error: 'Вкладку кабинета WB закрыли до конца выгрузки' });
  }
});
