// --- «Карточки товаров»: заблокированные карточки кабинета и причины блокировки ---
// Метод WB (документация «Отчёты», файл спецификации 12-reports.yaml, раздел «Заблокированные карточки»):
//   GET https://seller-analytics-api.wildberries.ru/api/v1/analytics/banned-products/blocked?sort=&order=
//   sort (обязательный) — brand | nmId | title | vendorCode | reason, order (обязательный) — asc | desc.
//   Ответ: { report: [{ brand, nmId, title, vendorCode, reason }] } — сразу весь список, одну карточку спросить нельзя.
//   Токен — категория «Аналитика». Лимит на продавца — 1 запрос в 10 с (всплеск 6), у базового токена — 1 запрос в час.
// Скрытые из каталога карточки (isShadowed в /api/analytics/v2/item-rating) — другое состояние, сюда не входят.
'use strict';

const BLOCKED_URL = 'https://seller-analytics-api.wildberries.ru/api/v1/analytics/banned-products/blocked?sort=nmId&order=asc';
// Отчёт хранится в памяти 30 минут; «Обновить» перечитывает его, но не чаще раза в минуту — из-за лимита WB.
const BLOCKED_TTL = 30 * 60_000,
  BLOCKED_FORCE_TTL = 60_000;

// Ответ WB → { артикул WB: причина }. Причина в отчёте обязательна, но пустую показываем словами, чтобы пометка не пропала.
function normalizeBlocked(data) {
  const byNmId = {};
  (Array.isArray(data?.report) ? data.report : []).forEach(item => {
    const nmId = Number(item?.nmId);
    if (nmId > 0) byNmId[nmId] = String(item.reason || '').trim() || 'WB не указал причину';
  });
  return byNmId;
}

function createBlockedCards({ wbRequest, tokenFor, cachedAnalytics, isDemo }) {
  return async function blockedCards(id, force = false) {
    if (isDemo(id))
      return { demo: true, fetchedAt: new Date().toISOString(), byNmId: { 4210001: 'Пример причины блокировки (демо-данные)' } };
    const token = tokenFor(id);
    return cachedAnalytics(
      `cards-blocked:${id}`,
      async () => ({ demo: false, byNmId: normalizeBlocked(await wbRequest(token, BLOCKED_URL)), fetchedAt: new Date().toISOString() }),
      force ? BLOCKED_FORCE_TTL : BLOCKED_TTL
    );
  };
}

module.exports = { createBlockedCards, normalizeBlocked };
