'use strict';

// --- Статистика по дням и зонам показов: поиск и рекомендации ---
// Данные — из WB API (v4/fullstats, сервер: server/ads/zones.js). Поиск у WB идёт вместе с каталогом: отдельно каталог
// метод не отдаёт. Заказы — вместе с заказами других товаров после клика (типы конверсии сложены, как в кабинете);
// при наведении на корзины, заказы, сумму и отмены — разбивка: сам товар (d_*), другие варианты карточки (m_*), другие товары
// (остаток). «ДРР товара» — затраты к сумме заказов только самого рекламируемого товара.
// Сервер берёт из WB недостающие и последние дни (не чаще раза в 20 секунд на кабинет), остальное — из сохранённого.
const zones = { data: null, product: '', collapsed: false, toggled: new Set(), pending: new Map(), asked: new Set(), warnings: [] };
const ZONE_CONVERSION = ['atbs', 'orders', 'sum_price', 'canceled'];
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
    ...ZONE_CONVERSION.flatMap(field => [`d_${field}`, `m_${field}`])
  ],
  ZONE_OTHER = 'other',
  ZONE_KEYS = ['search', 'recommendation'];
const ZONE_NAMES = { search: 'поиск', recommendation: 'рекомендации' };
const ZONE_COLUMNS = [
  { key: 'views', label: 'Показы' },
  { key: 'cpm', label: 'CPM', title: 'Затраты на 1000 показов' },
  { key: 'clicks', label: 'Переходы' },
  { key: 'ctr', label: 'CTR', title: 'Переходы ÷ показы' },
  { key: 'cpc', label: 'CPC', title: 'Затраты ÷ переходы' },
  { key: 'spend', label: 'Затраты' },
  { key: 'pos', label: 'Позиция', title: 'Средняя позиция в поиске, взвешенная по показам' },
  { key: 'atbs', label: 'Корзины', title: 'Мелкая цифра — доля корзин от переходов' },
  { key: 'cpl', label: 'CPL', title: 'Затраты ÷ корзины' },
  { key: 'orders', label: 'Заказы', title: 'Мелкая цифра — доля заказов от корзин' },
  { key: 'cpo', label: 'CPO', title: 'Затраты ÷ заказы' },
  { key: 'canceled', label: 'Отмены' },
  { key: 'sum_price', label: 'Сумма', title: 'Сумма заказов' },
  { key: 'cro', label: 'CRO', title: 'Заказы ÷ переходы' },
  { key: 'drr', label: 'ДРР', title: 'Затраты ÷ сумма заказов' },
  {
    key: 'drr_direct',
    label: 'ДРР товара',
    title: 'Затраты ÷ сумма заказов самого рекламируемого товара — без других вариантов карточки и других товаров'
  }
];
// С этого столбца — вторая группа «Эффективность РК».
const ZONE_SPLIT = ZONE_COLUMNS.findIndex(column => column.key === 'atbs');
const zoneEmpty = () => Object.fromEntries(ZONE_FIELDS.map(field => [field, 0]));
const zoneAdd = (target, src) => {
  ZONE_FIELDS.forEach(field => (target[field] += Number(src?.[field] || 0)));
  return target;
};
const zoneSum = (map, nms) => {
  const out = zoneEmpty();
  for (const [nm, m] of Object.entries(map || {})) if (!nms || nms.has(nm)) zoneAdd(out, m);
  return out;
};
function zoneRates(m) {
  const ratio = (a, b, k = 1) => (b ? (a / b) * k : null);
  return {
    ...m,
    cpm: ratio(m.spend, m.views, 1000),
    ctr: ratio(m.clicks, m.views, 100),
    cpc: ratio(m.spend, m.clicks),
    pos: ratio(m.pos_sum, m.pos_views),
    cpl: ratio(m.spend, m.atbs),
    cpo: ratio(m.spend, m.orders),
    cro: ratio(m.orders, m.clicks, 100),
    drr: ratio(m.spend, m.sum_price, 100),
    drr_direct: ratio(m.spend, m.d_sum_price, 100),
    cartRate: ratio(m.atbs, m.clicks, 100),
    orderRate: ratio(m.orders, m.atbs, 100)
  };
}
// Пусто вместо нуля и прочерка — как в кабинете WB: в строках зон так легче увидеть, где что было.
function zoneText(key, value) {
  const n = Number(value);
  if (value == null || !Number.isFinite(n) || !n) return '';
  const num = digits => n.toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return key === 'cpc'
    ? `${num(1)} ₽`
    : key === 'pos'
      ? num(1)
      : ['cpm', 'spend', 'cpl', 'cpo', 'sum_price'].includes(key)
        ? `${num(0)} ₽`
        : ['ctr', 'cro', 'drr', 'drr_direct'].includes(key)
          ? `${num(2)}%`
          : num(0);
}
const zoneSup = value => (value == null || !Number.isFinite(value) ? '' : `<sup>${Math.round(value)}%</sup>`);
const zoneSplitClass = index => (index === ZONE_SPLIT ? ' class="zones-split"' : '');
// Разбивка по типу конверсии WB: сам товар (direct), другие варианты карточки (multicard), другие товары (associated —
// остаток). Общая для таблицы зон и карточек сверху. Пусто, если показателя нет.
function zoneConversionText(m, key) {
  const total = Number(m?.[key] || 0);
  if (!total) return '';
  const direct = Number(m[`d_${key}`] || 0),
    variants = Number(m[`m_${key}`] || 0),
    others = Math.max(0, Math.round((total - direct - variants) * 100) / 100);
  const show = value => zoneText(key, value) || '0';
  return `Сам товар: ${show(direct)}\nДругие варианты карточки: ${show(variants)}\nДругие товары: ${show(others)}`;
}
function zoneCells(m) {
  return ZONE_COLUMNS.map((column, index) => {
    const text = zoneText(column.key, m[column.key]),
      sup = text && column.key === 'atbs' ? zoneSup(m.cartRate) : text && column.key === 'orders' ? zoneSup(m.orderRate) : '',
      conversion = text && ZONE_CONVERSION.includes(column.key) ? zoneConversionText(m, column.key) : '',
      cls = [index === ZONE_SPLIT ? 'zones-split' : '', conversion ? 'zones-conv' : ''].filter(Boolean).join(' ');
    return `<td${cls ? ` class="${cls}"` : ''}${conversion ? ` title="${esc(conversion)}"` : ''}>${text}${sup}</td>`;
  }).join('');
}
// Артикулы кампании — с показами за период; остальные (только заказы после клика) — «Другие товары».
function zoneArticles(days) {
  const views = new Map(),
    all = new Set();
  for (const day of days)
    for (const zone of ZONE_KEYS)
      for (const [nm, m] of Object.entries(day[zone] || {})) {
        all.add(nm);
        views.set(nm, (views.get(nm) || 0) + Number(m.views || 0));
      }
  const own = [...views]
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([nm]) => nm);
  return { own, others: [...all].filter(nm => !own.includes(nm)).sort() };
}
function zoneSelection(articles) {
  if (!zones.product) return null;
  return new Set(zones.product === ZONE_OTHER ? articles.others : [zones.product]);
}
function zoneDay(day, nms) {
  const parts = Object.fromEntries(ZONE_KEYS.map(zone => [zone, zoneSum(day[zone], nms)]));
  return { all: ZONE_KEYS.reduce((sum, zone) => zoneAdd(sum, parts[zone]), zoneEmpty()), parts };
}
function zonePeriod(list) {
  const all = zoneEmpty(),
    parts = Object.fromEntries(ZONE_KEYS.map(zone => [zone, zoneEmpty()]));
  list.forEach(item => {
    zoneAdd(all, item.all);
    ZONE_KEYS.forEach(zone => zoneAdd(parts[zone], item.parts[zone]));
  });
  return { all, parts };
}
// До конца выгрузки из WB — за период из полей дат, потом — за выгруженный.
const zoneRange = () =>
  exportState.loaded ||
  ($('#exportFrom').value && $('#exportTo').value && $('#exportFrom').value <= $('#exportTo').value
    ? { from: $('#exportFrom').value, to: $('#exportTo').value }
    : null);
const zoneOpen = key => (zones.collapsed ? zones.toggled.has(key) : !zones.toggled.has(key));
function zoneRows(item, key) {
  if (!zoneOpen(key)) return '';
  return ZONE_KEYS.map(zone => {
    const m = item.parts[zone],
      share = item.all.views ? `${Math.round((m.views / item.all.views) * 100)}%` : '';
    return `<tr class="zones-zone"><td>${ZONE_NAMES[zone]}<span class="zones-share">${share}</span></td>${zoneCells(zoneRates(m))}</tr>`;
  }).join('');
}
function zoneSparks(list) {
  const cell = column => {
    const values = list.map(item => zoneRates(item.all)[column.key]).map(v => (Number.isFinite(v) ? v : 0)),
      max = Math.max(...values, 0);
    if (!max) return '<td></td>';
    const w = 100 / values.length;
    return `<td><svg viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">${values.map((v, i) => `<rect x="${(i * w + w * 0.12).toFixed(2)}" y="${(32 - Math.max(1, (v / max) * 32)).toFixed(2)}" width="${(w * 0.76).toFixed(2)}" height="${Math.max(1, (v / max) * 32).toFixed(2)}"><title>${date(list[i].date)}: ${zoneText(column.key, v) || 0}</title></rect>`).join('')}</svg></td>`;
  };
  return `<tr class="zones-charts"><td>Графики</td>${ZONE_COLUMNS.map(cell).join('')}</tr>`;
}
const weekday = d => new Date(`${d}T00:00:00Z`).toLocaleDateString('ru-RU', { weekday: 'short', timeZone: 'UTC' });
function zoneMissing(dates, have) {
  const ranges = [];
  for (const d of dates) {
    if (have.has(d)) continue;
    const last = ranges.at(-1);
    if (last && datesNext(last[1]) === d) last[1] = d;
    else ranges.push([d, d]);
  }
  return ranges.map(([a, b]) => (a === b ? ddmmOf(a) : `${ddmmOf(a)}–${ddmmOf(b)}`)).join(', ');
}
const datesNext = d => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
};
function zoneDates(from, to) {
  const out = [];
  for (let d = from; d <= to; d = datesNext(d)) out.push(d);
  return out;
}
// Сегодня по Москве: дни после него WB ещё не отдал, их нет и в «нет данных».
const zoneToday = () => new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
function renderZones() {
  const head = $('#zonesHead'),
    body = $('#zonesBody'),
    note = $('#zonesNote');
  head.innerHTML =
    `<tr class="zones-group"><th></th><th colspan="${ZONE_SPLIT}">Статистика РК</th><th colspan="${ZONE_COLUMNS.length - ZONE_SPLIT}" class="zones-split">Эффективность РК (товар + заказы других товаров после клика)</th></tr>` +
    `<tr><th>Дата</th>${ZONE_COLUMNS.map((column, index) => `<th${zoneSplitClass(index)}${column.title ? ` title="${esc(column.title)}"` : ''}>${column.label}</th>`).join('')}</tr>`;
  const data = zones.data,
    loaded = zoneRange(),
    loading = zones.pending.size ? 'Загружаем зоны из WB (запрос к WB — раз в 20 секунд на каждый 31 день)… ' : '';
  if (!data || !loaded) {
    note.textContent = loading || (loaded ? '' : 'Загрузка…');
    body.innerHTML = '';
    return;
  }
  const received = Object.entries(data.days || {})
    .filter(([d]) => d >= loaded.from && d <= loaded.to)
    .map(([d, day]) => ({ ...day, date: d }));
  const articles = zoneArticles(received);
  const productOf = nm => state.setupProducts?.get(nm) || state.productDaily.find(row => String(row.nmId) === nm);
  if (zones.product && zones.product !== ZONE_OTHER && !articles.own.includes(zones.product) && !articles.others.includes(zones.product))
    zones.product = '';
  zonesProductFilter.setItems([
    ...articles.own.map(nm => {
      const product = productOf(nm);
      return {
        value: nm,
        label: product?.vendorCode || nm,
        hint: [nm, product?.name].filter(Boolean).join(' · '),
        title: [nm, product?.vendorCode, product?.name].filter(Boolean).join(' · ')
      };
    }),
    ...(articles.others.length ? [{ value: ZONE_OTHER, label: `Другие товары (заказы после клика): ${articles.others.length}` }] : [])
  ]);
  const nms = zoneSelection(articles);
  const list = received
    .map(day => ({ date: day.date, ...zoneDay(day, nms) }))
    .filter(item => ZONE_FIELDS.some(field => item.all[field]))
    .sort((a, b) => a.date.localeCompare(b.date));
  const period = zonePeriod(list);
  const active = (
    state.period && state.period.from <= state.period.to ? zoneDates(state.period.from, state.period.to) : zoneDates(loaded.from, loaded.to)
  ).filter(d => d <= zoneToday());
  const missing = zoneMissing(active, new Set(received.map(day => day.date)));
  const when = data.updatedAt
    ? new Date(data.updatedAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    : '';
  note.innerHTML = [
    loading,
    data.demo
      ? 'Демо-данные.'
      : `Из WB API${when ? `, обновлено ${when}` : ''}. Поиск — вместе с каталогом: отдельно каталог WB не отдаёт.`,
    missing && !loading ? `Нет данных за ${missing}.` : '',
    ...zones.warnings.map(esc)
  ]
    .filter(Boolean)
    .join(' ');
  const dayRow = item =>
    `<tr class="zones-day${zoneOpen(item.date) ? '' : ' zones-shut'}" data-zone-day="${item.date}"><td>${date(item.date)} / ${weekday(item.date)}</td>${zoneCells(zoneRates(item.all))}</tr>${zoneRows(item, item.date)}`;
  body.innerHTML = list.length
    ? zoneSparks(list) +
      `<tr class="zones-total${zoneOpen('total') ? '' : ' zones-shut'}" data-zone-day="total"><td>За период</td>${zoneCells(zoneRates(period.all))}</tr>${zoneRows(period, 'total')}` +
      `<tr class="zones-days-head"><td>По дням</td>${ZONE_COLUMNS.map((column, index) => `<td${zoneSplitClass(index)}>${column.label}</td>`).join('')}</tr>` +
      [...list].reverse().map(dayRow).join('')
    : `<tr><td colspan="${ZONE_COLUMNS.length + 1}" class="empty">${received.length ? (nms ? 'У выбранного артикула за период нет показов и заказов' : 'За период нет показов и заказов') : loading ? 'Загрузка…' : 'Нет данных'}</td></tr>`;
  $('#zonesCollapse').textContent = zones.collapsed ? 'Развернуть все' : 'Свернуть все';
  $('#zonesCollapse').setAttribute('aria-pressed', String(zones.collapsed));
}
// Зоны за период. Дни из ответа добавляются к уже загруженным: так у карточек сверху есть и прошлый период для сравнения.
// Одинаковый период, пока он грузится, второй раз не запрашивается.
function loadZones(range = zoneRange()) {
  if (!range) return Promise.resolve();
  const key = `${range.from}_${range.to}`;
  if (zones.pending.has(key)) return zones.pending.get(key);
  const q = new URLSearchParams({ cabinet: params.get('cabinet') || 'demo', id: params.get('id') || '', from: range.from, to: range.to });
  const run = (async () => {
    try {
      const response = await fetch(`/api/advertising/campaign/zones?${q}`),
        data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Не удалось загрузить');
      zones.data = {
        ...data,
        days: { ...(zones.data?.days || {}), ...data.days },
        updatedAt: [zones.data?.updatedAt, data.updatedAt].filter(Boolean).sort().at(-1) || ''
      };
      zones.warnings = data.warnings || [];
    } catch (error) {
      zones.warnings = [`Статистика по зонам: ${error.message}`];
      zones.data ||= { demo: false, days: {}, updatedAt: '' };
    } finally {
      zones.pending.delete(key);
    }
    renderZones();
    if (state.summaryCampaign) renderSummary(state.summaryCampaign);
  })();
  zones.pending.set(key, run);
  renderZones();
  return run;
}
// «Все / Поиск / Рекомендации» слева от периода меняет только карточки сверху.
$('#summaryZoneSwitch').addEventListener('click', event => {
  const button = event.target.closest('[data-summary-zone]');
  if (!button) return;
  state.summaryZone = button.dataset.summaryZone;
  document
    .querySelectorAll('#summaryZoneSwitch [data-summary-zone]')
    .forEach(item => item.setAttribute('aria-pressed', String(item === button)));
  if (state.summaryCampaign) renderSummary(state.summaryCampaign);
});
// Выбор артикула — общий компонент (js/common/multi-filter.js) в режиме одного значения, с поиском.
const zonesProductFilter = multiFilter('#zonesProduct', {
  single: true,
  label: 'Артикул',
  allLabel: 'Все артикулы',
  placeholder: 'Поиск по артикулу или названию',
  selected: () => zones.product,
  onChange: value => {
    zones.product = value;
    renderZones();
  }
});
$('#zonesCollapse').addEventListener('click', () => {
  zones.collapsed = !zones.collapsed;
  zones.toggled.clear();
  renderZones();
});
$('#zonesBody').addEventListener('click', event => {
  const row = event.target.closest('[data-zone-day]');
  if (!row) return;
  const key = row.dataset.zoneDay;
  if (zones.toggled.has(key)) zones.toggled.delete(key);
  else zones.toggled.add(key);
  renderZones();
});
