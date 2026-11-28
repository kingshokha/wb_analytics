'use strict';
// --- Цены для акций WB: последняя выгрузка расширения по кабинету сайта ---
// Выгрузку делает расширение «WB Pulse: цены для акций» (extension/) в кабинете продавца WB, страница «Цены и скидки»
// проверяет, что это товары выбранного на сайте кабинета, разбирает её (public/js/prices/promo-parse.js) и присылает
// сюда. Файл кабинета — data/Promos/<кабинет>.json: { fetchedAt, savedAt, supplier, goods }; новая выгрузка заменяет
// прежнюю (это копия данных WB, как кэш рекламы и воронки). Токенов кабинета WB здесь нет и не бывает.
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, apiError, cabinetFolderName, cabinets } = require('../core/base');

const PROMOS_DIR = process.env.WB_PROMOS_DIR ? path.resolve(process.env.WB_PROMOS_DIR) : path.join(ROOT, 'data', 'Promos');
const promosFile = id => path.join(PROMOS_DIR, `${cabinetFolderName(id)}.json`);
const knownCabinet = id => cabinets().some(cabinet => String(cabinet.id) === String(id));

function readPromos(id) {
  if (!knownCabinet(id)) return { goods: [], fetchedAt: null, supplier: null };
  try {
    return JSON.parse(fs.readFileSync(promosFile(id), 'utf8'));
  } catch {
    return { goods: [], fetchedAt: null, supplier: null };
  }
}

const text = (value, max = 300) => String(value ?? '').slice(0, max);
const number = value => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : null);
// Только ожидаемые поля и разумной длины: файл пишется на диск и потом показывается на странице.
function cleanGood(good) {
  return {
    nmId: Number(good.nmId),
    vendorCode: text(good.vendorCode, 120),
    title: text(good.title),
    brand: text(good.brand, 120),
    subject: text(good.subject, 120),
    price: number(good.price),
    discountedPrice: number(good.discountedPrice),
    clubDiscountedPrice: number(good.clubDiscountedPrice),
    discount: number(good.discount),
    promotions: (Array.isArray(good.promotions) ? good.promotions : []).slice(0, 50).map(promo => ({
      id: text(promo.id, 40),
      type: text(promo.type, 40),
      auto: Boolean(promo.auto),
      name: text(promo.name),
      planPrice: number(promo.planPrice),
      entryPrice: number(promo.entryPrice),
      endDate: text(promo.endDate, 40),
      boosting: number(promo.boosting),
      advantages: (Array.isArray(promo.advantages) ? promo.advantages : []).slice(0, 20).map(item => text(item, 200)),
      notInActionCount: number(promo.notInActionCount),
      actionUrl: /^https:\/\/seller\.wildberries\.ru\//.test(String(promo.actionUrl || '')) ? text(promo.actionUrl, 500) : '',
      participates: typeof promo.participates === 'boolean' ? promo.participates : null,
      lower: number(promo.lower)
    }))
  };
}

function savePromos(body) {
  const id = String(body.cabinet || '');
  if (!knownCabinet(id)) throw apiError(400, 'Неизвестный кабинет');
  if (!Array.isArray(body.goods)) throw apiError(400, 'Нет товаров');
  const fetchedAt = Number.isNaN(Date.parse(body.fetchedAt)) ? new Date().toISOString() : new Date(body.fetchedAt).toISOString();
  const data = {
    fetchedAt,
    savedAt: new Date().toISOString(),
    supplier: body.supplier ? { id: text(body.supplier.id, 40), name: text(body.supplier.name, 120) } : null,
    goods: body.goods.filter(good => Number.isInteger(Number(good?.nmId)) && Number(good.nmId) > 0).map(cleanGood)
  };
  fs.mkdirSync(PROMOS_DIR, { recursive: true });
  fs.writeFileSync(`${promosFile(id)}.tmp`, JSON.stringify(data));
  fs.renameSync(`${promosFile(id)}.tmp`, promosFile(id));
  return { ok: true, fetchedAt, goods: data.goods.length };
}

module.exports = { readPromos, savePromos };
