// --- Агент по рекламе: запуск по расписанию и правила (что агент предлагает или делает) ---
// Каждый час: правило «Бюджет». Раз в день (с «Часа ежедневных правил»): итоги прошлых изменений (agent-effect.gs),
// «Остановленные», «Без заказов», «Ставки», «Кластеры» (agent-search.gs), «Пересечения». Решения — по статистике за полные
// дни (до вчера): WB досчитывает расход 3 дня, а за сегодня данные неполные. Цель ДРР кампании — своя, по прибыли
// (agent-profit.gs) или общая; позиция в поиске — из agent-search.gs.
// Правило возвращает действие; что с ним делать (выполнить сразу, предложить с кнопками, сообщить), решает dispatchAgentAction.
// Методы WB (08-promotion.yaml, сверено 07.12.2026):
// - GET /api/advert/v3/adverts?statuses=4,9,11 — кампании с товарами и ставками: nms[].bids[] { type, value (копейки) },
//   type: combined (единая ставка), search / recommendations (ручная ставка и CPC); settings.paymentType: cpm / cpc.
// - POST /api/advert/v1/bids/min { advert_id, nm_ids (до 100), payment_type, placement_types } — минимальные ставки в копейках;
//   здесь место «рекомендации» называется recommendation (без s). 20 запросов в минуту (интервал 3 с).
// - статистика и бюджеты — как в отчёте (bot-report.gs).

const AGENT_MIN_TOPUP = 1000; // минимум пополнения WB, ₽ (ошибка WB «minimum deposit amount is 1000»; так же на сайте)

function agentHourly() {
  runAgent(false, 'расписание');
}

function runAgent(force, source) {
  const props = botProps();
  const running = Number(props.getProperty('AGENT_RUNNING') || 0);
  if (Date.now() - running < 10 * 60000) return 'Агент уже работает, попробуйте через несколько минут.';
  props.setProperty('AGENT_RUNNING', String(Date.now()));
  try {
    const settings = getAgentSettings();
    if (!settingYes(settings['Агент включён'])) return 'Агент выключен (лист «Агент», «Агент включён» = нет).';
    expireProposals();
    const wanted = String(settings['Кабинеты'] || 'все').trim().toLowerCase();
    const cabinets = getCabinets().filter(function (cabinet) {
      return wanted === 'все' || wanted.split(',').map(function (name) { return name.trim(); }).indexOf(cabinet.name.toLowerCase()) >= 0;
    });
    const today = scriptDate();
    const hour = Number(Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'H'));
    const dailyHour = settingNumber(settings, 'Час ежедневных правил');
    const lines = [];
    cabinets.forEach(function (cabinet) {
      const dailyKey = 'AGENT_DAILY_' + cabinet.name;
      const daily = force || (hour >= dailyHour && props.getProperty(dailyKey) !== today);
      try {
        const count = runAgentCabinet(cabinet, settings, daily);
        if (daily) props.setProperty(dailyKey, today);
        lines.push(cabinet.name + ': действий ' + count + (daily ? ' (все правила)' : ' (бюджет)'));
      } catch (error) {
        lines.push(cabinet.name + ': ошибка — ' + error.message);
        agentError(cabinet.name, error.message, source);
      }
    });
    return lines.join('\n') || 'Нет кабинетов для агента.';
  } finally {
    props.deleteProperty('AGENT_RUNNING');
  }
}

// Ошибка кабинета приходит в Telegram не чаще раза в 6 часов (одинаковая), чтобы ежечасный запуск не засыпал чат.
function agentError(cabinetName, message, source) {
  const props = botProps();
  const key = 'AGENT_ERR_' + cabinetName;
  const last = String(props.getProperty(key) || '').split('|');
  if (last[1] === message && Date.now() - Number(last[0]) < 6 * 3600000) return;
  props.setProperty(key, Date.now() + '|' + message);
  appendAgentLog([new Date(), cabinetName, '', '', 'проверка', '', '', '', 'ошибка', source, message, '']);
  agentBroadcast('⚠️ <b>Агент · ' + escapeHtml(cabinetName) + '</b>: ошибка — ' + escapeHtml(message));
}

function runAgentCabinet(cabinet, settings, daily) {
  const today = moscowDate();
  const yesterday = addDays(today, -1);
  const windowDays = Math.max(1, Math.round(settingNumber(settings, 'Окно анализа, дней')));
  const weekDates = datesBack(yesterday, 7);
  const windowDates = datesBack(yesterday, windowDays);
  const adverts = loadAdvertsFull(cabinet.token);
  const options = syncAgentCampaigns(cabinet.name, adverts);
  // «Только кампании»: остальные кампании агент не трогает (лист кампаний при этом не меняется).
  const only = onlyCampaigns(settings);
  if (only.length)
    Object.keys(options).forEach(function (id) {
      if (only.indexOf(String(id)) < 0) options[id].managed = false;
    });
  // Статистика — за 7 дней (или окно, если оно длиннее) и, раз в день, с начала периода «после» у неподведённых итогов.
  let from = addDays(yesterday, -Math.max(7, windowDays) + 1);
  const effectStart = daily ? effectsFrom(cabinet.name, yesterday) : '';
  if (effectStart && effectStart < from) from = effectStart;
  const statIds = adverts.filter(function (a) { return a.status === 9 || a.status === 11; }).map(function (a) { return String(a.advertId); });
  if (daily)
    cabinetEffects(cabinet.name).forEach(function (effect) {
      if (statIds.indexOf(effect.campaignId) < 0) statIds.push(effect.campaignId);
    });
  const nmStats = {};
  // По сегодня включительно: сегодняшний расход нужен правилу «Лимит». Остальные правила берут только полные дни.
  const stats = loadStats(cabinet.token, statIds, from, today, nmStats);
  const budgets = loadBudgets(cabinet.token, adverts.map(function (a) { return String(a.advertId); }));
  const ctx = { cabinet: cabinet, settings: settings, adverts: adverts, options: options, stats: stats, nmStats: nmStats, budgets: budgets, today: today, weekDates: weekDates, windowDates: windowDates, windowDays: windowDays };
  if (daily) {
    // Позиции — для активных кампаний и кампаний с неподведёнными итогами; ошибка метода позиций не мешает правилам.
    const positionIds = adverts.filter(function (a) { return a.status === 9; }).map(function (a) { return String(a.advertId); });
    cabinetEffects(cabinet.name).forEach(function (effect) {
      if (positionIds.indexOf(effect.campaignId) < 0) positionIds.push(effect.campaignId);
    });
    const positionsFrom = effectStart && effectStart < windowDates[0] ? effectStart : windowDates[0];
    ctx.positions = positionIds.length ? loadPositions(cabinet.token, positionIds, positionsFrom, yesterday) : {};
    // Лист товаров обновляется всегда (цены, допустимый ДРР), а цель по прибыли применяется, только если она выбрана.
    const allowed = syncAgentProducts(cabinet.name, adverts, nmStats, settings, weekDates);
    ctx.profitTargets = profitMode(settings) ? campaignProfitTargets(ctx, allowed) : {};
    checkAgentEffects(ctx);
  }
  const actions = [];
  ruleLimit(ctx, actions);
  ruleBudget(ctx, actions);
  if (daily) {
    ruleStopped(ctx, actions);
    ruleNoOrders(ctx, actions);
    ruleBids(ctx, actions);
    ruleClusters(ctx, actions);
    ruleOverlap(ctx, actions);
  }
  let done = 0;
  actions.forEach(function (action) {
    if (dispatchAgentAction(cabinet, action, settings)) done++;
  });
  return done;
}

// Все кампании в статусах 4, 9, 11 с товарами и ставками.
function loadAdvertsFull(token) {
  const adverts = [];
  let next = '';
  for (let page = 0; page < 200; page++) {
    const data = wbFetch(token, ADV_API + '/api/advert/v3/adverts?statuses=4,9,11&limit=50' + (next ? '&next=' + encodeURIComponent(next) : '')) || {};
    (data.adverts || []).forEach(function (item) {
      item.status = Number(item.status);
      item.settings = item.settings || {};
      item.nms = item.nms || [];
      adverts.push(item);
    });
    next = data.next || '';
    if (!next) break;
  }
  return adverts;
}

function datesBack(last, count) {
  const dates = [];
  for (let i = count - 1; i >= 0; i--) dates.push(addDays(last, -i));
  return dates;
}

function sumDates(byDate, dates) {
  const total = emptyStats();
  dates.forEach(function (date) {
    addStats(total, (byDate || {})[date]);
  });
  return total;
}

// Средний расход в день по дням, когда кампания тратила (не меньше 1 ₽).
function activeRate(byDate, dates) {
  const spent = dates
    .map(function (date) { return ((byDate || {})[date] || {}).sum || 0; })
    .filter(function (sum) { return sum >= 1; });
  return spent.length ? spent.reduce(function (a, b) { return a + b; }, 0) / spent.length : 0;
}

function topUpSum(rate, days) {
  return Math.max(AGENT_MIN_TOPUP, Math.ceil((rate * days) / 100) * 100);
}

// window — показатели кампании «до» за окно анализа: по ним через N дней подводится итог изменения (agent-effect.gs).
function baseAction(ctx, advert, rule, mode) {
  const id = String(advert.advertId);
  return { cabinet: ctx.cabinet.name, campaignId: id, campaignName: advert.settings.name || '', payment: paymentLabel(advert), rule: rule, mode: mode, window: effectWindow(ctx, id, ctx.windowDates) };
}

function windowText(ctx, w) {
  return 'за ' + ctx.windowDays + ' дн.: расход ' + rub(w.sum) + ', заказы ' + num(w.orders) + (w.orders ? ' на ' + rub(w.sum_price) : '') + ', ДРР ' + percent(w.sum, w.sum_price);
}

// Бюджет: активной кампании осталось меньше чем на N часов — пополнить.
function ruleBudget(ctx, actions) {
  const mode = settingMode(ctx.settings, 'Бюджет: режим', true);
  if (mode === 'выкл') return;
  const hours = settingNumber(ctx.settings, 'Бюджет: пополнять, если остатка меньше чем на, часов');
  const days = settingNumber(ctx.settings, 'Бюджет: сумма пополнения, дней расхода');
  const noOrdersOn = settingMode(ctx.settings, 'Без заказов: режим', true) !== 'выкл';
  const noOrdersLimit = settingNumber(ctx.settings, 'Без заказов: порог расхода за окно, ₽');
  ctx.adverts.forEach(function (advert) {
    const id = String(advert.advertId);
    const option = ctx.options[id] || {};
    if (advert.status !== 9 || !option.managed || !option.deposit) return;
    if (limitReached(ctx, id)) return; // дошла до дневного лимита — её ставят на паузу, пополнять незачем
    // Кампании, которая тратит без заказов (под правило «Без заказов»), бюджет не пополняем — иначе советы противоречат.
    const w = sumDates(ctx.stats[id], ctx.windowDates);
    if (noOrdersOn && w.sum >= noOrdersLimit && !w.orders) return;
    const budget = ctx.budgets[id];
    const rate = activeRate(ctx.stats[id], ctx.weekDates);
    if (budget == null || rate < 1) return;
    const left = (budget / rate) * 24;
    if (left >= hours) return;
    const sum = topUpSum(rate, days);
    const action = baseAction(ctx, advert, 'Бюджет', mode);
    action.key = 'budget:' + id;
    action.kind = 'deposit';
    action.params = { sum: sum };
    action.before = 'бюджет ' + rub(budget);
    action.what = 'Пополнить бюджет на ' + rub(sum);
    action.reason = 'остаток ' + rub(budget) + ' — примерно на ' + decimal(left, 1) + ' ч при расходе ~' + rub(rate) + ' в день';
    actions.push(action);
  });
}

// Остановленные: пауза + бюджет 0, за 7 дней тратила и ДРР не выше цели — предложить пополнить и запустить.
function ruleStopped(ctx, actions) {
  if (settingMode(ctx.settings, 'Остановленные: режим', false) === 'выкл') return;
  const days = settingNumber(ctx.settings, 'Бюджет: сумма пополнения, дней расхода');
  ctx.adverts.forEach(function (advert) {
    const id = String(advert.advertId);
    const option = ctx.options[id] || {};
    if (advert.status !== 11 || ctx.budgets[id] !== 0 || !option.managed || !option.deposit) return;
    const week = sumDates(ctx.stats[id], ctx.weekDates);
    const target = targetInfo(ctx, id);
    if (week.sum < 1 || !week.sum_price || (week.sum / week.sum_price) * 100 > target.value) return;
    const sum = topUpSum(activeRate(ctx.stats[id], ctx.weekDates), days);
    const action = baseAction(ctx, advert, 'Остановленные', 'совет');
    action.window = effectWindow(ctx, id, ctx.weekDates);
    action.key = 'stopped:' + id;
    action.kind = 'depositStart';
    action.params = { sum: sum };
    action.before = 'на паузе, бюджет 0 ₽';
    action.what = 'Пополнить бюджет на ' + rub(sum) + ' и запустить';
    action.reason = 'за 7 дн.: расход ' + rub(week.sum) + ', заказы ' + num(week.orders) + ' на ' + rub(week.sum_price) + ', ДРР ' + percent(week.sum, week.sum_price) + ' при цели ' + targetText(target);
    actions.push(action);
  });
}

// Без заказов: активная кампания потратила за окно порог и не дала заказов — пауза.
function ruleNoOrders(ctx, actions) {
  const mode = settingMode(ctx.settings, 'Без заказов: режим', true);
  if (mode === 'выкл') return;
  const limit = settingNumber(ctx.settings, 'Без заказов: порог расхода за окно, ₽');
  ctx.adverts.forEach(function (advert) {
    const id = String(advert.advertId);
    if (advert.status !== 9 || !(ctx.options[id] || {}).managed) return;
    const w = sumDates(ctx.stats[id], ctx.windowDates);
    if (w.sum < limit || w.orders > 0) return;
    const action = baseAction(ctx, advert, 'Без заказов', mode);
    action.key = 'noorders:' + id;
    action.kind = 'pause';
    action.params = {};
    action.before = 'активна';
    action.what = 'Поставить на паузу';
    action.reason = windowText(ctx, w) + ' (порог ' + rub(limit) + ')';
    actions.push(action);
  });
}

// Ставки: ДРР за окно выше цели — снизить; заметно ниже цели и есть заказы — повысить (только до «Макс. ставки»).
function ruleBids(ctx, actions) {
  const mode = settingMode(ctx.settings, 'Ставки: режим', true);
  if (mode === 'выкл') return;
  const s = ctx.settings;
  const down = settingNumber(s, 'Ставки: снижать на, %') / 100;
  const up = settingNumber(s, 'Ставки: повышать на, %') / 100;
  const lowK = settingNumber(s, 'Ставки: повышать, если ДРР ниже цели ×');
  const minOrders = settingNumber(s, 'Ставки: заказов за окно для повышения');
  const minSpend = settingNumber(s, 'Ставки: минимальный расход за окно, ₽');
  const pauseMs = settingNumber(s, 'Ставки: не менять чаще, дней') * 86400000;
  const targetPos = settingNumber(s, 'Позиция: целевая');
  const props = botProps();
  let minCalls = 0;
  ctx.adverts.forEach(function (advert) {
    const id = String(advert.advertId);
    const option = ctx.options[id] || {};
    if (advert.status !== 9 || !option.managed || !advert.nms.length) return;
    if (Date.now() - Number(props.getProperty('AGENT_BIDS_' + id) || 0) < pauseMs) return;
    if (pendingEffect(id)) return; // ставки — одно изменение за раз: сначала итог прошлого (кластеры не мешают)
    const w = sumDates(ctx.stats[id], ctx.windowDates);
    if (w.sum < minSpend || !w.orders || !w.sum_price) return;
    const drr = (w.sum / w.sum_price) * 100;
    const target = targetInfo(ctx, id);
    const position = positionFor(ctx, id, ctx.windowDates);
    const lowPosition = targetPos > 0 && position && position.pos > targetPos;
    let direction = '';
    if (drr > target.value) direction = 'down';
    else if (option.maxBid && ((drr < target.value * lowK && w.orders >= minOrders) || lowPosition)) direction = 'up';
    if (!direction) return;
    const cpc = String(advert.settings.paymentType).toLowerCase() === 'cpc';
    let floors = {};
    if (direction === 'down') {
      if (minCalls++) Utilities.sleep(3100);
      floors = minBids(ctx.cabinet.token, advert);
    }
    const changes = [];
    advert.nms.forEach(function (nm) {
      (nm.bids || []).forEach(function (bid) {
        const current = Number(bid.value);
        let next = roundBid(current * (direction === 'down' ? 1 - down : 1 + up), cpc);
        if (direction === 'down') next = Math.max(next, (floors[nm.nmId] || {})[bid.type] || 0, option.minBid ? Math.round(option.minBid * 100) : 0);
        else next = Math.min(next, Math.round(option.maxBid * 100));
        if (next !== current) changes.push({ nm: nm.nmId, placement: bid.type, from: current, to: next });
      });
    });
    const action = baseAction(ctx, advert, 'Ставки', mode);
    const reason =
      windowText(ctx, w) + ' при цели ' + targetText(target) + positionText(position) +
      (direction === 'up' && lowPosition ? ' — хуже целевой ' + decimal(targetPos, 0) : '');
    if (!changes.length) {
      if (direction !== 'down') return;
      action.key = 'bidsfloor:' + id;
      action.kind = 'notice';
      action.what = 'Ставки уже минимальные, а ДРР выше цели. Агент их не снижает — подумайте о паузе или о карточке товара.';
      action.reason = reason;
      actions.push(action);
      return;
    }
    action.key = 'bids:' + id;
    action.kind = 'bids';
    action.params = { changes: changes };
    action.what = (direction === 'down' ? 'Снизить' : 'Повысить') + ' ставки на ' + Math.round((direction === 'down' ? down : up) * 100) + '%:\n' + changes.map(function (c) {
      return '• ' + c.nm + ' ' + PLACEMENT_NAMES[c.placement] + ': ' + bidText(c.from, cpc) + ' → ' + bidText(c.to, cpc);
    }).join('\n');
    action.before = changes.map(function (c) { return c.nm + ' ' + c.placement + ' ' + c.from / 100; }).join('; ');
    action.after = changes.map(function (c) { return c.nm + ' ' + c.placement + ' ' + c.to / 100; }).join('; ');
    action.reason = reason;
    actions.push(action);
  });
}

const PLACEMENT_NAMES = { combined: 'единая', search: 'поиск', recommendations: 'рекомендации' };

// CPM — ставка за 1 000 показов, до целого рубля; CPC — за клик, до копейки.
function roundBid(kopecks, cpc) {
  return cpc ? Math.round(kopecks) : Math.round(kopecks / 100) * 100;
}

function bidText(kopecks, cpc) {
  return decimal(kopecks / 100, cpc ? 2 : 0) + ' ₽' + (cpc ? '' : '/1000');
}

// { nmId: { combined, search, recommendations } } в копейках.
function minBids(token, advert) {
  const result = {};
  const ids = advert.nms.map(function (nm) { return nm.nmId; });
  for (let offset = 0; offset < ids.length; offset += 100) {
    const data = wbFetch(token, ADV_API + '/api/advert/v1/bids/min', {
      advert_id: Number(advert.advertId),
      nm_ids: ids.slice(offset, offset + 100),
      payment_type: String(advert.settings.paymentType).toLowerCase(),
      placement_types: ['combined', 'search', 'recommendation']
    }) || {};
    (data.bids || []).forEach(function (item) {
      const map = (result[item.nm_id] = {});
      (item.bids || []).forEach(function (bid) {
        map[bid.type === 'recommendation' ? 'recommendations' : bid.type] = Number(bid.value);
      });
    });
  }
  return result;
}

// Пересечения: товар в нескольких активных кампаниях. Сообщение — только когда набор пересечений изменился.
function ruleOverlap(ctx, actions) {
  if (settingMode(ctx.settings, 'Пересечения: режим', false) === 'выкл') return;
  const byNm = {};
  ctx.adverts.forEach(function (advert) {
    if (advert.status !== 9) return;
    advert.nms.forEach(function (nm) {
      (byNm[nm.nmId] = byNm[nm.nmId] || []).push(advert);
    });
  });
  // Только товары, где хотя бы одна из кампаний под управлением агента (с «Только кампании» — эти кампании).
  const overlaps = Object.keys(byNm)
    .filter(function (nm) {
      return byNm[nm].length > 1 && byNm[nm].some(function (a) { return (ctx.options[String(a.advertId)] || {}).managed; });
    })
    .sort();
  const signature = overlaps.map(function (nm) { return nm + ':' + byNm[nm].map(function (a) { return a.advertId; }).sort().join(','); }).join(';');
  const props = botProps();
  const key = 'AGENT_OVERLAP_' + ctx.cabinet.name;
  if ((props.getProperty(key) || '') === signature) return;
  props.setProperty(key, signature);
  if (!overlaps.length) return;
  actions.push({
    cabinet: ctx.cabinet.name,
    campaignId: '',
    campaignName: '',
    payment: '',
    rule: 'Пересечения',
    mode: 'совет',
    key: 'overlap:' + ctx.cabinet.name,
    kind: 'notice',
    what: overlaps.map(function (nm) {
      return '• ' + nm + ': ' + byNm[nm].map(function (a) { return escapeHtml(a.settings.name || '') + ' (' + a.advertId + ')'; }).join(', ');
    }).join('\n'),
    reason: 'товары сразу в нескольких активных кампаниях — кампании конкурируют, показы идут туда, где позиция выгоднее'
  });
}

function scriptDate() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}
