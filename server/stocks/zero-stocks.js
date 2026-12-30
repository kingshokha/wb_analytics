'use strict';
// --- Обнуление остатков выбранных карточек из корзины («Карточки товаров» → «Корзина» → «Обнулить остаток»).
// Карточка в корзине продаётся, пока по ней есть остатки (02-items.yaml, «Перенос карточек товаров в корзину»). Остатки на
// складах продавца (FBS, DBS, DBW, C&C, EDBS — все склады из GET /api/v3/warehouses) обнуляются методом
// PUT /api/v3/stocks/{warehouseId} с amount 0 (02-items.yaml, «Обновить остатки товаров»: до 1000 размеров за запрос,
// 300 запросов в минуту на все методы остатков, интервал 200 мс, ответ 4XX считается за 10 запросов).
// Метод «Удалить остатки товаров» (DELETE) не используется: он необратим и ограничен 10 запросами в минуту, а нулевой
// остаток можно снова задать в «Остатках FBS». Остатки на складах WB (FBW) через API не обнулить.
const { analyticsCache, apiError, cabinets, cachedAnalytics, tokenFor, wait, wbRequestRetry } = require('../core/base');
const { trashCards } = require('../core/product-cards');
const { forgetList } = require('../core/lists');
const { failedSummary, putFbsStocks, readBackFbsStocks } = require('./stocks');

const MARKETPLACE_API = 'https://marketplace-api.wildberries.ru/api/v3';

function zeroNmIds(list) {
  const ids = [...new Set((Array.isArray(list) ? list : []).map(Number))].filter(value => Number.isInteger(value) && value > 0);
  if (!ids.length) throw apiError(400, 'Не выбраны карточки');
  if (ids.length > 1000) throw apiError(400, 'Не больше 1000 карточек за раз');
  return ids;
}

// Текущие остатки размеров на складе: POST /api/v3/stocks/{warehouseId} { chrtIds } (до 1000 за запрос) → { stocks }.
async function readWarehouseStocks(token, warehouseId, chrtIds) {
  const found = [];
  for (let offset = 0; offset < chrtIds.length; offset += 1000) {
    if (offset) await wait(220);
    const result = await wbRequestRetry(token, `${MARKETPLACE_API}/stocks/${encodeURIComponent(warehouseId)}`, {
      method: 'POST',
      body: { chrtIds: chrtIds.slice(offset, offset + 1000) }
    });
    found.push(...(Array.isArray(result?.stocks) ? result.stocks : []));
  }
  return found;
}

// Ответ: сколько позиций (склад × размер) и штук обнулено, по артикулу — сколько было и сколько осталось на складах
// продавца, а также позиции, которые WB не принял, и предупреждения.
async function zeroTrashStocks(body) {
  if (!body?.confirm) throw apiError(400, 'Подтвердите обнуление остатков');
  const id = String(body.cabinet || 'demo'),
    nmIds = zeroNmIds(body.nmIds);
  if (id === 'demo' || !cabinets().length)
    return {
      ok: true,
      demo: true,
      positions: 0,
      units: 0,
      byNmId: Object.fromEntries(nmIds.map(nmId => [nmId, { before: 0, remaining: 0 }])),
      failed: [],
      warnings: []
    };
  const token = tokenFor(id),
    wanted = new Set(nmIds),
    byChrt = new Map();
  // Размеры берутся из карточек корзины: обнулять остатки здесь можно только у них.
  for (const card of await trashCards(id, token))
    if (wanted.has(card.nmID))
      for (const size of card.sizes || []) {
        const chrtId = Number(size.chrtID || size.chrtId);
        if (Number.isInteger(chrtId) && chrtId > 0) byChrt.set(chrtId, card.nmID);
      }
  if (!byChrt.size) throw apiError(404, 'Выбранных карточек нет в корзине WB — обновите вкладку');
  const warehousesResponse = await cachedAnalytics(
    `fbs-warehouses:${id}`,
    () => wbRequestRetry(token, `${MARKETPLACE_API}/warehouses`),
    2 * 60_000
  );
  const warehouses = (Array.isArray(warehousesResponse) ? warehousesResponse : []).filter(item => !item.isDeleting);
  const chrtIds = [...byChrt.keys()],
    grouped = new Map(),
    byNmId = Object.fromEntries(nmIds.map(nmId => [nmId, { before: 0, remaining: 0 }])),
    warnings = [],
    was = new Map(); // «склад:размер» → остаток до обнуления
  let units = 0;
  for (const [index, warehouse] of warehouses.entries()) {
    if (index) await wait(220);
    try {
      const positive = (await readWarehouseStocks(token, warehouse.id, chrtIds)).filter(
        stock => Number(stock.amount) > 0 && byChrt.has(Number(stock.chrtId))
      );
      if (!positive.length) continue;
      grouped.set(
        String(warehouse.id),
        positive.map(stock => ({ chrtId: Number(stock.chrtId), amount: 0 }))
      );
      for (const stock of positive) {
        was.set(`${warehouse.id}:${stock.chrtId}`, Number(stock.amount));
        byNmId[byChrt.get(Number(stock.chrtId))].before += Number(stock.amount);
        units += Number(stock.amount);
      }
    } catch (error) {
      warnings.push(`${warehouse.name || `Склад ${warehouse.id}`}: остатки не прочитаны — ${error.message}`);
    }
  }
  if (!grouped.size) {
    if (warnings.length && warnings.length === warehouses.length) throw apiError(502, warnings.join('; '));
    return { ok: true, positions: 0, units: 0, byNmId, failed: [], warnings };
  }
  const { accepted, failed } = await putFbsStocks(token, grouped);
  forgetList(`fbs-stocks:${id}`);
  // Колонка «Остаток» в корзине и «Ценах» — из отчёта остатков (кэш 2 минуты): после обнуления его нужно перечитать.
  analyticsCache.delete(`inventory:seller-warehouses:${id}`);
  const positions = [...accepted.values()].reduce((sum, list) => sum + list.length, 0);
  if (!positions && failed.length) throw apiError(409, `WB не принял нулевые остатки: ${failedSummary(failed)}`);
  // Остаток после записи: непринятые позиции остаются с прежним количеством, принятые — как их перечитал WB.
  const left = new Map(was);
  const readBack = await readBackFbsStocks(token, accepted);
  readBack.stocks.forEach(stock => left.set(`${stock.warehouseId}:${stock.chrtId}`, Number(stock.amount || 0)));
  for (const [key, amount] of left) byNmId[byChrt.get(Number(key.split(':').pop()))].remaining += amount;
  return {
    ok: true,
    positions,
    units,
    byNmId,
    failed: failed.map(item => ({ ...item, nmId: byChrt.get(Number(item.chrtId)) || null })),
    warnings: [
      ...(failed.length ? [`WB не принял ${failed.length} поз.: ${failedSummary(failed)}`] : []),
      ...warnings,
      ...readBack.warnings
    ]
  };
}

module.exports = { zeroTrashStocks };
