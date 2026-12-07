// --- Агент по рекламе: поиск — позиции товаров кампаний и правило «Кластеры» (минус-фразы) ---
// Методы WB (08-promotion.yaml, сверено 07.12.2026):
// - GET /api/advert/v0/positions?advertIds=(до 50, через запятую)&beginDate&endDate — по строке на кампанию, товар и день:
//   posMedian (медианная позиция в поиске с бустом), posNoboostMedian (без буста), posMedianDiff, ranges[]. Только персональный
//   или сервисный токен; 10 запросов в минуту, всплеск 1 (интервал 6 с). На сайте этот метод пока не используется — при любой
//   ошибке позиции просто не учитываются.
// - POST /adv/v0/normquery/stats { from, to, items: [{ advert_id, nm_id }] (до 100) } → { stats: [{ advert_id, nm_id,
//   stats: [{ norm_query, views, clicks, atbs, orders, spend, avg_pos, ... }] }] } — кластеры за период (CPM и CPC).
//   10 запросов в минуту, интервал 6 с.
// - POST /adv/v0/normquery/get-minus { items: [{ advert_id, nm_id }] (до 100) } → { items: [{ advert_id, nm_id, norm_queries }] }.
//   5 запросов в секунду.
// - POST /adv/v0/normquery/set-minus { advert_id, nm_id, norm_queries (до 1000) } — ЗАМЕНЯЕТ весь список минус-фраз товара
//   в кампании; пустой массив удаляет все. Только кампании с единой и ручной ставкой (CPM). WB отклоняет весь запрос,
//   если в нём кластер не этого товара, и если кластер в архиве («cannot exclude archived presets: 'a', 'b'»).
//   Поэтому, как на сайте (server/ads/keywords.js): прочитать список → добавить → записать → перечитать для проверки,
//   каждому товару — только кластеры из его же статистики, архивные из ошибки убрать и повторить один раз.

const MINUS_LIMIT = 1000;

// Архивные кластеры, о которых WB сказал при исключении: { nmId: [кластеры] } в свойстве AGENT_ARCHIVED_<id кампании>.
// Их статистика за прошлые дни ещё приходит, но исключать их WB не даёт — правило их больше не предлагает.
function archivedClusters(advertId) {
  try {
    return JSON.parse(botProps().getProperty('AGENT_ARCHIVED_' + advertId) || '{}');
  } catch (error) {
    return {};
  }
}

function rememberArchived(advertId, nmId, names) {
  const all = archivedClusters(advertId);
  const list = all[nmId] || [];
  names.forEach(function (name) {
    if (list.indexOf(name) < 0) list.push(name);
  });
  all[nmId] = list.slice(-200);
  botProps().setProperty('AGENT_ARCHIVED_' + advertId, JSON.stringify(all));
}

// { id кампании: { 'ГГГГ-ММ-ДД': { pos, noBoost } } } — медианы товаров кампании за день (среднее по товарам, взвешенное
// по показам из ranges, если они есть). Ошибка метода не мешает агенту: возвращается { error }.
function loadPositions(token, ids, from, to) {
  const result = {};
  try {
    for (let offset = 0; offset < ids.length; offset += 50) {
      if (offset) Utilities.sleep(6500);
      const url = ADV_API + '/api/advert/v0/positions?advertIds=' + ids.slice(offset, offset + 50).join(',') + '&beginDate=' + from + '&endDate=' + to;
      const data = wbFetch(token, url) || {};
      (data.rows || []).forEach(function (row) {
        if (!(Number(row.posMedian) > 0)) return;
        const views = (row.ranges || []).reduce(function (total, range) { return total + (Number(range.views) || 0); }, 0) || 1;
        const id = String(row.advertId);
        const date = String(row.date || '').slice(0, 10);
        const days = (result[id] = result[id] || {});
        const day = (days[date] = days[date] || { pos: 0, noBoost: 0, weight: 0 });
        day.pos += Number(row.posMedian) * views;
        day.noBoost += (Number(row.posNoboostMedian) || Number(row.posMedian)) * views;
        day.weight += views;
      });
    }
  } catch (error) {
    return { error: error.message };
  }
  return { byCampaign: result };
}

// Средняя позиция кампании за даты: { pos, noBoost } или null, если данных нет.
function positionFor(ctx, id, dates) {
  const days = ctx.positions && ctx.positions.byCampaign ? ctx.positions.byCampaign[id] : null;
  if (!days) return null;
  let pos = 0;
  let noBoost = 0;
  let weight = 0;
  dates.forEach(function (date) {
    const day = days[date];
    if (!day) return;
    pos += day.pos;
    noBoost += day.noBoost;
    weight += day.weight;
  });
  return weight ? { pos: round2(pos / weight), noBoost: round2(noBoost / weight) } : null;
}

function positionText(position) {
  if (!position) return '';
  return ', позиция в поиске ~' + decimal(position.pos, 0) + (Math.round(position.noBoost) !== Math.round(position.pos) ? ' (без буста ~' + decimal(position.noBoost, 0) + ')' : '');
}

function isCpm(advert) {
  return String(advert.settings.paymentType).toLowerCase() !== 'cpc';
}

// Кластеры: у активной CPM-кампании кластер за окно набрал клики и расход без единого заказа — исключить (минус-фраза).
function ruleClusters(ctx, actions) {
  const mode = settingMode(ctx.settings, 'Кластеры: режим', true);
  if (mode === 'выкл') return;
  const s = ctx.settings;
  const days = Math.max(1, Math.round(settingNumber(s, 'Кластеры: окно, дней')));
  const minClicks = settingNumber(s, 'Кластеры: кликов без заказа, не меньше');
  const minSpend = settingNumber(s, 'Кластеры: расход без заказа, не меньше, ₽');
  const perAction = Math.max(1, Math.round(settingNumber(s, 'Кластеры: не больше за один совет')));
  const adverts = ctx.adverts.filter(function (advert) {
    const id = String(advert.advertId);
    // Кластеры решаются каждый день — независимо от ставок и ждущих итогов.
    return advert.status === 9 && (ctx.options[id] || {}).managed && isCpm(advert) && advert.nms.length;
  });
  if (!adverts.length) return;
  const to = addDays(moscowDate(), -1);
  const from = addDays(to, -(days - 1));
  const items = [];
  adverts.forEach(function (advert) {
    advert.nms.forEach(function (nm) {
      items.push({ advert_id: Number(advert.advertId), nm_id: Number(nm.nmId) });
    });
  });
  const clusters = {}; // 'кампания:товар' → [статистика кластеров]
  const minus = {}; // 'кампания:товар' → [минус-фразы]
  for (let offset = 0; offset < items.length; offset += 100) {
    const chunk = items.slice(offset, offset + 100);
    if (offset) Utilities.sleep(6500);
    const data = wbFetch(ctx.cabinet.token, ADV_API + '/adv/v0/normquery/stats', { from: from, to: to, items: chunk }) || {};
    (data.stats || []).forEach(function (item) {
      clusters[item.advert_id + ':' + item.nm_id] = item.stats || [];
    });
    Utilities.sleep(300);
    const lists = wbFetch(ctx.cabinet.token, ADV_API + '/adv/v0/normquery/get-minus', { items: chunk }) || {};
    (lists.items || []).forEach(function (item) {
      minus[item.advert_id + ':' + item.nm_id] = (item.norm_queries || []).map(String);
    });
  }
  const rules = clusterRules(s, minClicks, minSpend);
  adverts.forEach(function (advert) {
    const id = String(advert.advertId);
    const archived = archivedClusters(id);
    // Средние по всем кластерам кампании за то же окно — с ними сравнивается каждый кластер.
    const bench = { views: 0, clicks: 0, atbs: 0, orders: 0, spend: 0 };
    advert.nms.forEach(function (nm) {
      (clusters[id + ':' + nm.nmId] || []).forEach(function (stat) {
        Object.keys(bench).forEach(function (field) {
          bench[field] += Number(stat[field]) || 0;
        });
      });
    });
    const campaign = sumDates(ctx.stats[id], datesBack(to, days));
    bench.price = campaign.orders ? campaign.sum_price / campaign.orders : 0;
    bench.target = targetInfo(ctx, id).value;
    bench.allowedCpo = bench.price && bench.target > 0 ? (bench.price * bench.target) / 100 : 0;
    const found = [];
    advert.nms.forEach(function (nm) {
      const key = id + ':' + nm.nmId;
      const excluded = (minus[key] || []).concat(archived[nm.nmId] || []);
      (clusters[key] || []).forEach(function (stat) {
        const query = String(stat.norm_query || '').trim();
        if (!query || excluded.indexOf(query) >= 0) return;
        const c = clusterFigures(stat);
        c.nm = String(nm.nmId);
        c.query = query;
        c.why = clusterVerdict(c, bench, rules);
        if (c.why) found.push(c);
      });
    });
    if (!found.length) return;
    found.sort(function (a, b) { return b.spend - a.spend; });
    // Не больше N за раз и не длиннее ~2 000 знаков: совет хранится в свойстве скрипта (до 9 КБ) и уходит одним сообщением.
    const chosen = [];
    let length = 0;
    found.forEach(function (c) {
      const line = clusterLine(c, bench);
      if (chosen.length >= perAction || length + line.length > 2000) return;
      c.line = line;
      length += line.length;
      chosen.push(c);
    });
    const byNm = {};
    chosen.forEach(function (c) {
      (byNm[c.nm] = byNm[c.nm] || []).push(c.query);
    });
    const spent = chosen.reduce(function (total, c) { return total + c.spend; }, 0);
    const action = baseAction(ctx, advert, 'Кластеры', mode);
    action.key = 'clusters:' + id;
    action.kind = 'minus';
    action.params = { items: Object.keys(byNm).map(function (nm) { return { nm: nm, queries: byNm[nm] }; }) };
    action.what =
      'Исключить кластеры (минус-фразы): ' + chosen.length + (found.length > chosen.length ? ' из ' + found.length + ', остальные — в следующий раз' : '') + '\n' +
      chosen.map(function (c) { return c.line; }).join('\n');
    action.before = 'минус-фраз: ' + advert.nms.map(function (nm) { return nm.nmId + ' — ' + (minus[id + ':' + nm.nmId] || []).length; }).join(', ');
    action.reason =
      'за ' + days + ' дн. (' + dayLabel(from) + ' — ' + dayLabel(to) + ') эти кластеры потратили ' + rub(spent) + '. В среднем по кластерам кампании: CTR ' + percent(bench.clicks, bench.views) +
      ', корзины ' + percent(bench.atbs, bench.clicks) + ' кликов, заказы ' + percent(bench.orders, bench.clicks) + ' кликов' +
      (bench.allowedCpo ? '; заказ ~' + rub(bench.price) + ', при ДРР ' + decimal(bench.target, bench.target % 1 ? 1 : 0) + '% на заказ можно тратить ~' + rub(bench.allowedCpo) : '');
    actions.push(action);
  });
}

// Пороги правила из листа «Агент».
function clusterRules(s, minClicks, minSpend) {
  return {
    minClicks: minClicks,
    minSpend: minSpend,
    expectOrders: settingNumber(s, 'Кластеры: ждать заказов по конверсии кампании'),
    cartShare: settingNumber(s, 'Кластеры: не исключать, если доля корзин от средней не меньше, %') / 100,
    ctrShare: settingNumber(s, 'Кластеры: CTR ниже среднего по кампании, %') / 100,
    minViews: settingNumber(s, 'Кластеры: показов для оценки CTR, не меньше'),
    ctrPos: settingNumber(s, 'Кластеры: позиция для оценки CTR, не хуже'),
    cpoK: settingNumber(s, 'Кластеры: цена заказа выше допустимой ×')
  };
}

// views у CPC WB отдаёт null (правило работает только с CPM, но на всякий случай).
function clusterFigures(stat) {
  return {
    views: stat.views == null ? null : Number(stat.views) || 0,
    clicks: Number(stat.clicks) || 0,
    atbs: Number(stat.atbs) || 0,
    orders: Number(stat.orders) || 0,
    spend: Number(stat.spend) || 0,
    pos: Number(stat.avg_pos) || 0
  };
}

// Почему кластер исключить (текст) или '' — оставить. Учитывается всё: расход, клики, корзины, заказы, CTR, позиция, цена
// заказа. Сравнение — со средними по кластерам этой же кампании за то же окно:
// 1) есть заказы — исключить, только если заказ стоит дороже допустимого (цена заказа × цель ДРР) в N раз;
// 2) нет заказов, а кликов столько, что при конверсии кампании ждали бы заказы (и не меньше минимума кликов), —
//    исключить, если только доля корзин не близка к средней: корзины без заказа — заказ может прийти позже;
// 3) нет ни корзин, ни заказов, показов много, а CTR намного ниже среднего на хорошей позиции — запрос нецелевой
//    (в CPM деньги уходят за показы), исключить даже при малом числе кликов. На далёкой позиции низкий CTR — дело
//    в ставке, а не в запросе: по CTR такие кластеры не исключаются.
function clusterVerdict(c, bench, r) {
  if (c.spend < r.minSpend) return '';
  if (c.orders > 0) {
    if (!r.cpoK || !bench.allowedCpo || c.clicks < r.minClicks) return '';
    const cpo = c.spend / c.orders;
    return cpo > bench.allowedCpo * r.cpoK ? 'заказ обходится в ' + rub(cpo) + ' — в ' + decimal(cpo / bench.allowedCpo, 1) + ' раза дороже допустимого' : '';
  }
  const conversion = bench.clicks ? bench.orders / bench.clicks : 0;
  const needClicks = Math.max(r.minClicks, conversion ? Math.ceil(r.expectOrders / conversion) : r.minClicks);
  const cartRate = bench.clicks ? bench.atbs / bench.clicks : 0;
  const cartsOk = c.atbs > 0 && c.clicks && (!cartRate || c.atbs / c.clicks >= cartRate * r.cartShare);
  if (c.clicks >= needClicks && !cartsOk)
    return (
      'кликов ' + num(c.clicks) + (conversion ? ' — при конверсии кампании ждали бы ~' + decimal(c.clicks * conversion, 1) + ' заказа' : '') +
      ', а заказов нет' + (c.atbs ? ', корзин мало' : ', корзин нет')
    );
  const ctr = c.views ? c.clicks / c.views : 0;
  const ctrAvg = bench.views ? bench.clicks / bench.views : 0;
  if (!c.atbs && c.views >= r.minViews && ctrAvg && ctr < ctrAvg * r.ctrShare && c.pos > 0 && c.pos <= r.ctrPos)
    return 'CTR ' + percent(c.clicks, c.views) + ' при среднем ' + percent(bench.clicks, bench.views) + ' на позиции ~' + decimal(c.pos, 0) + ' — запрос нецелевой, деньги уходят за показы';
  return '';
}

function clusterLine(c, bench) {
  return (
    '• ' + c.nm + ' «' + escapeHtml(c.query) + '»: ' + (c.views != null ? 'показы ' + num(c.views) + ', CTR ' + percent(c.clicks, c.views) + ', ' : '') +
    'клики ' + num(c.clicks) + (c.clicks ? ' по ' + decimal(c.spend / c.clicks, 1) + ' ₽' : '') + ', корзины ' + num(c.atbs) + ', заказы ' + num(c.orders) +
    ', расход ' + rub(c.spend) + (c.pos ? ', позиция ~' + decimal(c.pos, 0) : '') + '\n   ↳ ' + c.why
  );
}

// Минус-фразы по товарам кампании: прочитать → объединить → записать → перечитать. Возвращает текст результата.
function excludeClusters(cabinet, action) {
  const id = Number(action.campaignId);
  const advert = loadAdvert(cabinet.token, action.campaignId);
  if (!isCpm(advert)) throw new Error('кампания с оплатой за клики (CPC) — WB не даёт исключать в ней запросы');
  const own = advert.nms.map(function (nm) { return String(nm.nmId); });
  const done = [];
  const problems = [];
  action.params.items.forEach(function (item, i) {
    if (own.indexOf(String(item.nm)) < 0) return problems.push(item.nm + ': товара больше нет в кампании');
    if (i) Utilities.sleep(300);
    try {
      const before = readMinus(cabinet.token, id, item.nm);
      const wanted = item.queries.filter(function (query) { return before.indexOf(query) < 0; });
      if (!wanted.length) return done.push(item.nm + ': уже исключены');
      let next = before.concat(wanted);
      if (next.length > MINUS_LIMIT) throw new Error('было бы больше ' + MINUS_LIMIT + ' минус-фраз — это предел WB');
      let archived = [];
      try {
        writeMinus(cabinet.token, id, item.nm, next);
      } catch (error) {
        archived = archivedFromError(error.message);
        if (!archived.length) throw error;
        rememberArchived(action.campaignId, item.nm, archived);
        // Архивные убираем и из прежнего списка: WB не примет их и там (так же делает сайт).
        next = next.filter(function (query) { return archived.indexOf(query) < 0; });
        if (!wanted.some(function (query) { return archived.indexOf(query) < 0; })) return done.push(item.nm + ': все кластеры уже в архиве WB');
        Utilities.sleep(300);
        writeMinus(cabinet.token, id, item.nm, next);
      }
      Utilities.sleep(300);
      const after = readMinus(cabinet.token, id, item.nm);
      const added = wanted.filter(function (query) { return archived.indexOf(query) < 0 && after.indexOf(query) >= 0; });
      const missing = wanted.filter(function (query) { return archived.indexOf(query) < 0 && after.indexOf(query) < 0; });
      done.push(item.nm + ': исключено ' + added.length + (archived.length ? ', в архиве WB ' + archived.length : ''));
      if (missing.length) problems.push(item.nm + ': WB принял запрос, но не исключил ' + missing.length);
    } catch (error) {
      problems.push(item.nm + ': ' + error.message);
    }
  });
  if (!done.length) throw new Error(problems.join('; '));
  return done.join('; ') + (problems.length ? '; не получилось — ' + problems.join('; ') : '');
}

function readMinus(token, advertId, nmId) {
  const data = wbFetch(token, ADV_API + '/adv/v0/normquery/get-minus', { items: [{ advert_id: advertId, nm_id: Number(nmId) }] }) || {};
  const item = (data.items || []).filter(function (entry) { return String(entry.nm_id) === String(nmId); })[0];
  return item ? (item.norm_queries || []).map(String) : [];
}

// Пустой список WB понимает как «удалить все минус-фразы» — такой запрос не отправляется никогда.
function writeMinus(token, advertId, nmId, queries) {
  if (!queries.length) throw new Error('пустой список минус-фраз не отправляю: WB удалил бы все');
  wbFetch(token, ADV_API + '/adv/v0/normquery/set-minus', { advert_id: advertId, nm_id: Number(nmId), norm_queries: queries });
}

// «cannot exclude archived presets: 'a', 'b'» → ['a', 'b'] (как archivedPresetsFromError на сайте).
function archivedFromError(message) {
  const tail = (String(message).match(/archived presets?:\s*(.+)$/i) || [])[1] || '';
  const names = [];
  const pattern = /'([^']+)'/g;
  let match;
  while ((match = pattern.exec(tail))) names.push(match[1]);
  return names;
}
