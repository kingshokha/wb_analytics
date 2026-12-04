// --- «Аналитика рекламы»: строки под стрелкой — артикулы кампании («Рекламные кампании») и кампании товара («Товары в рекламе») ---

const AD_PAIR_KEYS = ['views', 'clicks', 'spend', 'carts', 'orders', 'revenue'];
function adWithRatios(x) {
  const ratio = (a, b, m = 100) => (b ? (a / b) * m : 0);
  return {
    ...x,
    ctr: ratio(x.clicks, x.views),
    cpc: ratio(x.spend, x.clicks, 1),
    cpm: ratio(x.spend, x.views, 1000),
    cr: ratio(x.orders, x.clicks),
    cpo: ratio(x.spend, x.orders, 1),
    drr: ratio(x.spend, x.revenue),
    roas: ratio(x.revenue, x.spend, 1)
  };
}
// Строки productDaily (кампания × артикул × день) складываются по паре «артикул + кампания» и раскладываются
// по товарам и по кампаниям; внутри — по убыванию расхода. Считается один раз на каждый ответ сервера.
const adBreakdownCache = new WeakMap();
function adBreakdown(ads) {
  if (!ads) return { products: new Map(), campaigns: new Map() };
  if (adBreakdownCache.has(ads)) return adBreakdownCache.get(ads);
  const pairs = new Map();
  for (const row of ads.productDaily || []) {
    if (row.advertId === undefined) continue;
    const key = `${row.nmId}:${row.advertId}`;
    let pair = pairs.get(key);
    if (!pair) {
      pair = { nmId: row.nmId, advertId: row.advertId, name: row.name };
      AD_PAIR_KEYS.forEach(k => (pair[k] = 0));
      pairs.set(key, pair);
    }
    AD_PAIR_KEYS.forEach(k => (pair[k] += Number(row[k] || 0)));
  }
  const result = { products: new Map(), campaigns: new Map() },
    put = (map, key, item) => (map.has(key) ? map.get(key).push(item) : map.set(key, [item]));
  for (const pair of [...pairs.values()].map(adWithRatios).sort((a, b) => b.spend - a.spend)) {
    put(result.products, String(pair.nmId), pair);
    put(result.campaigns, String(pair.advertId), pair);
  }
  adBreakdownCache.set(ads, result);
  return result;
}
function adToggle(attribute, key, open, title) {
  return `<button type="button" class="ad-product-toggle" ${attribute}="${escapeHtml(key)}" aria-expanded="${open ? 'true' : 'false'}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5l4.5 4.5L6 12.5"/></svg></button>`;
}
const AD_TOGGLE_STUB = '<i class="ad-product-toggle-stub"></i>';
// Ячейка товара: стрелка или отступ, детализация товара, фото, название (товар на WB) и артикулы; note — пометка в конце.
function adProductNameCell(x, lead, note = '') {
  const photo = x.photo ? `<img class="ad-product-photo" src="${escapeHtml(x.photo)}" alt="" loading="lazy">` : '',
    detail = x.nmId
      ? `<a class="campaign-open" href="/product.html?${new URLSearchParams({ cabinet: state.cabinet, nmId: x.nmId, from: $('#dateFrom').value, to: $('#dateTo').value })}" target="_blank" rel="noopener noreferrer" title="Открыть детализацию товара: органика и реклама по дням" aria-label="Открыть детализацию товара «${escapeHtml(x.name)}»"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.75" y="1.75" width="12.5" height="12.5" rx="3"/><path d="M6.25 9.75l3.5-3.5M6.75 6.25h3v3"/></svg></a>`
      : '',
    name = x.nmId
      ? `<a class="campaign-wb-link" href="https://www.wildberries.ru/catalog/${encodeURIComponent(x.nmId)}/detail.aspx" target="_blank" rel="noopener noreferrer" title="Открыть товар на WB">${escapeHtml(x.name)}</a>`
      : escapeHtml(x.name),
    copy = value => ` · <button class="copy-article" data-copy="${escapeHtml(value)}">${escapeHtml(value)}</button>`;
  return `<div class="ad-product-name">${lead}${detail}${photo}<span><strong>${name}</strong><small><button class="copy-article" data-copy="${escapeHtml(x.nmId || '')}">Арт. WB ${escapeHtml(x.nmId || '—')}</button>${x.vendorCode ? copy(x.vendorCode) : ''}${x.barcode ? copy(x.barcode) : ''}${note ? ` · ${escapeHtml(note)}` : ''}</small></span></div>`;
}

// --- «Рекламные кампании»: артикулы кампании ---
// Показываются товары, которые сейчас в кампании (и без показов), и товары не из кампании, у которых за период были показы
// или клики. Остальные товары статистики — корзины и заказы других товаров после клика по рекламе — одной строкой
// «Другие товары», чтобы строки сходились с итогом кампании.
const AD_ARTICLE_COLUMNS = new Set([...AD_PAIR_KEYS, 'ctr', 'cpc', 'cpm', 'funnelOrders', 'cr', 'cpo', 'drr', 'roas']);
function adCampaignArticles(campaign) {
  const pairs = new Map((adBreakdown(state.ads).campaigns.get(String(campaign.id)) || []).map(pair => [String(pair.nmId), pair])),
    inside = new Set((campaign.nmInCampaign?.length ? campaign.nmInCampaign : campaign.nmIds || []).map(String)),
    ids = new Set([...inside, ...(campaign.activeNmIds || []).map(String)]),
    empty = adWithRatios(Object.fromEntries(AD_PAIR_KEYS.map(key => [key, 0]))),
    funnel = state.adFunnel?.key === state.adsKey ? state.adFunnel.orders : null;
  const articles = [...ids]
    .map(id => ({
      name: `Товар ${id}`,
      ...empty,
      ...pairs.get(id),
      ...state.ads?.nmCards?.[id],
      nmId: id,
      inside: inside.has(id),
      funnelOrders: funnel ? Number(funnel[id] || 0) : null
    }))
    .sort((a, b) => b.spend - a.spend || b.views - a.views);
  return { articles, others: [...pairs.values()].filter(pair => !ids.has(String(pair.nmId))) };
}
function adCampaignArticleRows(campaign, columns) {
  const { articles, others } = adCampaignArticles(campaign),
    value = (c, x) => (AD_ARTICLE_COLUMNS.has(c.key) && !(x.others && c.key === 'funnelOrders') ? c.cell(x) : ''),
    row = (x, name) =>
      `<tr class="ad-campaign-article">${columns.map(c => `<td>${c.key === 'name' ? name : value(c, x)}</td>`).join('')}</tr>`;
  // Штрихкод здесь не нужен: строка короче, артикул продавца помещается целиком.
  let html = articles
    .map(x => row(x, adProductNameCell({ ...x, barcode: '' }, AD_TOGGLE_STUB, x.inside ? '' : 'сейчас не в кампании')))
    .join('');
  if (others.length) {
    const sum = adWithRatios(Object.fromEntries(AD_PAIR_KEYS.map(key => [key, others.reduce((total, x) => total + x[key], 0)]))),
      list = others.map(x => `${x.nmId} — ${state.ads?.nmCards?.[x.nmId]?.vendorCode || x.name}`).join('\n');
    html += row(
      { ...sum, others: true },
      `<div class="ad-product-name">${AD_TOGGLE_STUB}<span title="${escapeHtml(list)}"><strong>Другие товары · ${fmtNum(others.length)}</strong><small>корзины и заказы после клика по рекламе</small></span></div>`
    );
  }
  return html;
}
$('#adCampaignsBody').addEventListener('click', event => {
  const button = event.target.closest('[data-ad-campaign-toggle]');
  if (!button) return;
  const key = button.dataset.adCampaignToggle;
  if (!state.adCampaignOpen.delete(key)) state.adCampaignOpen.add(key);
  renderAdCampaigns();
});

// --- «Товары в рекламе»: кампании товара ---
// Показываем только кампании, где у артикула за период были показы или расход.
function adProductCampaigns(nmId) {
  return (adBreakdown(state.ads).products.get(String(nmId)) || []).filter(pair => pair.views || pair.spend);
}
// nested — строка кампании внутри товара: заказы воронки относятся к товару целиком, у кампании их нет.
function adProductMetricCells(x, nested = false) {
  return `<td>${fmtRub(x.spend)}</td><td>${fmtNum(x.views)}</td><td>${fmtNum(x.clicks)}</td><td>${fmtPercent(x.ctr)}</td><td>${fmtRub(x.cpm)}</td><td>${fmtNum(x.carts)}</td><td>${fmtNum(x.orders)}</td><td>${nested ? '' : adFunnelCell(x)}</td><td>${fmtPercent(x.cr)}</td><td>${adCpo(x)}</td><td>${fmtRub(x.revenue)}</td><td>${fmtPercent(x.drr)}</td>`;
}
function adProductCampaignRow(x) {
  const campaign = (state.ads?.campaigns || []).find(c => String(c.id) === String(x.advertId)) || {},
    s = adStatus(campaign.status),
    query = new URLSearchParams({ cabinet: state.cabinet, id: x.advertId, from: $('#dateFrom').value, to: $('#dateTo').value });
  return `<tr class="ad-product-campaign"><td><div class="ad-product-campaign-name"><span><strong><a href="/campaign.html?${query}" target="_blank" rel="noopener noreferrer" title="Открыть детализацию кампании">${escapeHtml(campaign.name || `Кампания #${x.advertId}`)}</a></strong><small><button type="button" class="copy-article" data-copy="${escapeHtml(x.advertId)}" title="Скопировать ID">ID ${escapeHtml(x.advertId)}</button> · <span class="status ${s[1]}">${s[0]}</span>${campaign.paymentType ? ` · ${escapeHtml(campaign.paymentType.toUpperCase())}` : ''}</small></span></div></td>${adProductMetricCells(x, true)}</tr>`;
}
