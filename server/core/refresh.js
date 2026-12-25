'use strict';
// --- Кнопка «Обновить»: момент нажатия для всех запросов раздела ---
// Страница после нажатия «Обновить» шлёт в каждом запросе раздела заголовки X-Refresh-At (когда нажали, по часам
// браузера) и X-Client-Now (сейчас, по тем же часам). Сервер переводит момент нажатия на свои часы, чтобы расхождение
// часов компьютера и сервера ничего не ломало, и держит его на время запроса (AsyncLocalStorage — виден во всех
// функциях, которые запрос вызвал, в том числе после await).
// Кэш считается устаревшим, если сохранён раньше нажатия и после нажатия его ещё не пробовали обновить
// (refreshDue). Так повторные запросы страницы после того же нажатия (переспрашивание, догрузка частями)
// не запускают загрузку из WB снова, и лимиты WB не расходуются впустую; новое нажатие — новая загрузка.
const { AsyncLocalStorage } = require('node:async_hooks');

const storage = new AsyncLocalStorage();
// Нажатие не может быть старше часа — дальше заголовок считается ошибочным и не учитывается.
const MAX_AGE = 60 * 60_000;

function refreshAtFrom(headers = {}, now = Date.now()) {
  const at = Number(headers['x-refresh-at']),
    clientNow = Number(headers['x-client-now']);
  if (!Number.isFinite(at) || !Number.isFinite(clientNow) || at <= 0 || at > clientNow) return 0;
  const age = clientNow - at;
  return age > MAX_AGE ? 0 : now - age;
}

function withRefresh(req, run) {
  return storage.run({ refreshAt: refreshAtFrom(req.headers) }, run);
}

// Момент нажатия «Обновить» для текущего запроса (по часам сервера), 0 — запрос не после «Обновить».
function refreshPoint() {
  return storage.getStore()?.refreshAt || 0;
}

// savedAt — когда данные сохранены, triedAt — когда последний раз начинали их обновлять.
function refreshDue(savedAt = 0, triedAt = 0) {
  const at = refreshPoint();
  return Boolean(at) && (savedAt || 0) < at && (triedAt || 0) < at;
}

module.exports = { refreshAtFrom, refreshDue, refreshPoint, withRefresh };
