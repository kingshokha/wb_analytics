'use strict';
// --- Реклама: статистика кампании по дням и зонам показов (поиск / рекомендации) из WB API ---
// GET https://advert-api.wildberries.ru/api/advert/v4/fullstats («Плоская статистика кампаний», раздел «Продвижение»):
// строка на кампанию × артикул × день × место показа × тип конверсии. Параметры: advertIds (1–50 через запятую),
// beginDate и endDate (YYYY-MM-DD, период не больше 31 дня). Только кампании в статусах 7, 9, 11.
// Лимит на продавца: 3 запроса в минуту, интервал 20 секунд (базовый токен — 1 запрос в час). Ошибки: 400, 401, 403, 429.
// placement: search — поиск, recommendation — рекомендации. В описании схемы WB пишет `recommendations`, в enum и в реальном
// ответе — `recommendation`; берём всё, что не search, как рекомендации.
// conversionType: direct — заказ рекламируемого товара (только у него показы, клики и затраты), multicard — заказ другого
// варианта этой карточки, associated — заказ другого товара. Основные поля — сумма всех типов (как «Эффективность РК»
// в кабинете); корзины, заказы, сумма и отмены ещё и отдельно: d_* — direct, m_* — multicard (associated = всё − d − m).
// Сверено с кабинетом 29.11.2026 (13 кампаний, 20 дней): search равен «поиск + каталог» кабинета, recommendation — «полки».
// Каталог отдельно метод не отдаёт.
// Дни хранятся в папке кампании, в zones-api.json. Последние дни (AD_FRESH_DAYS) WB ещё пересчитывает — они запрашиваются
// заново при каждом открытии; более старые берутся из файла. Дни не удаляются.
const fs = require('node:fs');
const path = require('node:path');
const {
  analyticsCache,
  apiError,
  cabinetFolderName,
  cabinets,
  datesBetween,
  moscowDate,
  tokenFor,
  wait,
  wbRequest
} = require('../core/base');
const { campaignDir, planAdFetch } = require('./stats');
const { refreshDue } = require('../core/refresh');

const ZONES_URL = 'https://advert-api.wildberries.ru/api/advert/v4/fullstats';
const ZONES_FILE = 'zones-api.json';
const ZONES_INTERVAL = 20_500;
const ZONES_MAX_DAYS = 400;
// pos_sum и pos_views — для средней позиции в поиске: WB отдаёт avgPos по артикулу за день (только search + direct),
// для суммы по артикулам и дням нужна средняя, взвешенная по показам: pos_sum = avgPos × показы.
const CONVERSION_FIELDS = ['atbs', 'orders', 'sum_price', 'canceled'];
const ZONE_FIELDS = [
  'views',
  'clicks',
  'atbs',
  'orders',
  'shks',
  'sum_price',
  'spend',
  'canceled',
  'pos_sum',
  'pos_views',
  ...CONVERSION_FIELDS.flatMap(field => [`d_${field}`, `m_${field}`])
];
const ZONE_KEYS = ['search', 'recommendation'];
// Формат zones-api.json. Дни прежнего формата (без разбивки по типу конверсии) запрашиваются у WB заново.
const ZONES_VERSION = 2;
const zonesQueues = new Map();
const zonesLastCall = new Map();

const round2 = value => Math.round(value * 100) / 100;
const zoneEmpty = () => Object.fromEntries(ZONE_FIELDS.map(field => [field, 0]));

// Строки ответа WB → { дата: { search: { nm: метрики }, recommendation: { nm: метрики } } } для всех дат периода:
// день без строк — пустой (кампания не крутилась), чтобы его не запрашивать снова.
function zoneDaysFromRows(rows, dates) {
  const days = Object.fromEntries(dates.map(date => [date, { search: {}, recommendation: {} }]));
  for (const row of Array.isArray(rows) ? rows : []) {
    const day = days[String(row?.date || '').slice(0, 10)],
      nm = String(row?.nmId || '');
    if (!day || !/^\d{1,15}$/.test(nm)) continue;
    const zone = row.placement === 'search' ? 'search' : 'recommendation',
      m = (day[zone][nm] ||= zoneEmpty()),
      num = key => (Number.isFinite(Number(row[key])) ? Number(row[key]) : 0);
    m.views += num('views');
    m.clicks += num('clicks');
    m.atbs += num('atbs');
    m.orders += num('orders');
    m.shks += num('shks');
    m.sum_price += num('sumPrice');
    m.spend += num('sum');
    m.canceled += num('canceled');
    const prefix = row.conversionType === 'direct' ? 'd_' : row.conversionType === 'multicard' ? 'm_' : '';
    if (prefix) {
      m[`${prefix}atbs`] += num('atbs');
      m[`${prefix}orders`] += num('orders');
      m[`${prefix}sum_price`] += num('sumPrice');
      m[`${prefix}canceled`] += num('canceled');
    }
    if (Number(row.avgPos) > 0 && num('views') > 0) {
      m.pos_sum += Number(row.avgPos) * num('views');
      m.pos_views += num('views');
    }
  }
  // Нули не хранятся: файл меньше, а пустые метрики страница всё равно считает нулями.
  for (const day of Object.values(days))
    for (const zone of ZONE_KEYS)
      for (const [nm, m] of Object.entries(day[zone])) {
        const slim = {};
        for (const field of ZONE_FIELDS) if (m[field]) slim[field] = round2(m[field]);
        if (Object.keys(slim).length) day[zone][nm] = slim;
        else delete day[zone][nm];
      }
  return days;
}

// Запросы к v4/fullstats — через очередь кабинета: не чаще раза в 20 секунд, на 429 — до двух повторов.
// Одинаковый запрос в течение 3 минут берётся из памяти (страница могла попросить тот же период дважды).
function zonesRequest(cabinetId, token, campaignId, from, to) {
  const key = `ad-zones:${cabinetId}:${campaignId}:${from}:${to}`;
  const fresh = () => {
    const cached = analyticsCache.get(key);
    // После «Обновить» (server/core/refresh.js) ответ, полученный раньше нажатия, запрашивается заново.
    return cached && Date.now() - cached.savedAt < 3 * 60_000 && !refreshDue(cached.savedAt) ? cached.value : null;
  };
  if (fresh()) return Promise.resolve(fresh());
  const task = async () => {
    if (fresh()) return fresh();
    for (let attempt = 0; ; attempt++) {
      const delay = (zonesLastCall.get(cabinetId) || 0) + ZONES_INTERVAL - Date.now();
      if (delay > 0) await wait(delay);
      zonesLastCall.set(cabinetId, Date.now());
      try {
        const data = await wbRequest(token, `${ZONES_URL}?advertIds=${campaignId}&beginDate=${from}&endDate=${to}`);
        const rows = Array.isArray(data?.rows) ? data.rows : [];
        analyticsCache.set(key, { value: rows, savedAt: Date.now() });
        return rows;
      } catch (error) {
        if (error.status === 429 && attempt < 2) {
          zonesLastCall.set(cabinetId, Date.now() + Math.max(0, (error.retryAfter || 0) * 1000 - ZONES_INTERVAL));
          continue;
        }
        throw error;
      }
    }
  };
  const run = (zonesQueues.get(cabinetId) || Promise.resolve()).then(task);
  zonesQueues.set(
    cabinetId,
    run.catch(() => {})
  );
  return run;
}

function zonesFile(cabinetId, campaignId) {
  return path.join(campaignDir(cabinetId, campaignId), ZONES_FILE);
}

function readZonesFile(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    // Испорченный файл не перезаписывается: сохранённое остаётся, ошибка видна на странице.
    throw apiError(500, `Не удалось прочитать ${ZONES_FILE}: ${error.message}`);
  }
}

function writeZonesFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(data));
  fs.renameSync(`${file}.tmp`, file);
}

// Демо: два своих артикула и третий, у которого только заказы после клика по рекламе («другие товары»).
function demoZones(from, to) {
  const days = {};
  for (const date of datesBetween(from, to)) {
    const seed = Number(date.replace(/-/g, '')) % 97,
      vary = k => 0.7 + ((seed * k) % 13) / 20;
    const zone = (views, ctr, cpm, cart, order, price, pos) => {
      const clicks = Math.round(views * ctr * vary(3)),
        atbs = Math.round(clicks * cart * vary(5)),
        orders = Math.round(atbs * order * vary(7));
      const m = { views, clicks, atbs, orders, shks: orders, sum_price: orders * price, spend: round2((views * cpm) / 1000) };
      if (orders > 2) m.canceled = 1;
      // Каждый пятый заказ — другой вариант карточки, остальные — сам товар.
      const other = Math.floor(orders / 5);
      Object.assign(m, {
        d_atbs: atbs - Math.floor(atbs / 5),
        m_atbs: Math.floor(atbs / 5),
        d_orders: orders - other,
        m_orders: other,
        d_sum_price: (orders - other) * price,
        m_sum_price: other * price,
        d_canceled: m.canceled || 0
      });
      if (pos) Object.assign(m, { pos_sum: round2(pos * vary(11) * views), pos_views: views });
      return m;
    };
    days[date] = {
      search: {
        100001: zone(Math.round(950 * vary(2)), 0.035, 188, 0.13, 0.3, 2490, 12),
        100002: zone(Math.round(400 * vary(6)), 0.03, 188, 0.1, 0.25, 1590, 31),
        ...(seed % 3 ? { 100003: { orders: 1, shks: 1, sum_price: 990 } } : {})
      },
      recommendation: {
        100001: zone(Math.round(2600 * vary(4)), 0.017, 185, 0.12, 0.2, 2490),
        100002: zone(Math.round(1400 * vary(8)), 0.014, 185, 0.1, 0.2, 1590)
      }
    };
  }
  return { demo: true, updatedAt: new Date().toISOString(), days, warnings: [] };
}

function validZonesPeriod(from, to) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(from)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(to)) || from > to)
    throw apiError(400, 'Неверный период');
}

// Зоны за период: недостающие и свежие дни — из WB (запросами не длиннее 31 дня), остальные — из zones-api.json.
// Если WB не ответил, отдаётся сохранённое и предупреждение.
async function campaignZones(cabinetId, campaignId, from, to) {
  validZonesPeriod(from, to);
  if (cabinetId === 'demo' || !cabinets().length) return demoZones(from, to);
  if (!/^\d{1,15}$/.test(String(campaignId || ''))) throw apiError(400, 'Некорректный номер кампании');
  const token = tokenFor(cabinetId),
    today = moscowDate(0),
    end = to < today ? to : today,
    dates = from <= end ? datesBetween(from, end) : [];
  if (dates.length > ZONES_MAX_DAYS) throw apiError(400, `Период больше ${ZONES_MAX_DAYS} дней`);
  const file = zonesFile(cabinetId, campaignId),
    stored = readZonesFile(file) || { campaignId: Number(campaignId), cabinet: String(cabinetId), days: {} },
    warnings = [];
  // Дни прежнего формата остаются, пока WB не отдал их заново: если он не ответит, страница покажет хотя бы их.
  const current = Object.keys(stored.days || {}).filter(date => stored.days[date]?.v === ZONES_VERSION);
  const plan = planAdFetch(dates, new Set(current), today);
  for (const chunk of plan.chunks) {
    try {
      const chunkDates = datesBetween(chunk.from, chunk.to),
        rows = await zonesRequest(cabinetId, token, campaignId, chunk.from, chunk.to),
        fetchedAt = new Date().toISOString();
      for (const [date, day] of Object.entries(zoneDaysFromRows(rows, chunkDates)))
        stored.days[date] = { fetchedAt, v: ZONES_VERSION, ...day };
      stored.days = Object.fromEntries(Object.entries(stored.days).sort(([a], [b]) => a.localeCompare(b)));
      stored.updatedAt = fetchedAt;
      writeZonesFile(file, stored);
    } catch (error) {
      warnings.push(`WB не отдал зоны за ${chunk.from} – ${chunk.to}: ${error.message}`);
    }
  }
  return {
    demo: false,
    updatedAt: stored.updatedAt || '',
    days: Object.fromEntries(Object.entries(stored.days || {}).filter(([date]) => date >= from && date <= to)),
    warnings,
    folder: `data/Ads/${cabinetFolderName(cabinetId)}/${campaignId}`
  };
}

module.exports = { campaignZones, zoneDaysFromRows };
