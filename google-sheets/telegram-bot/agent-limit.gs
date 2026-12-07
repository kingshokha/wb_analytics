// --- Агент по рекламе: правило «Лимит» — не больше N ₽ расхода в день на кампанию ---
// У CPM-кампаний WB нет дневного лимита (в API он есть только у CPC), поэтому лимит держит агент: каждый час смотрит расход
// кампании за сегодня (fullstats за текущий день по Москве — как у WB) и, если он дошёл до лимита, ставит кампанию на паузу.
// Такая пауза запоминается в свойстве AGENT_LIMIT_<id> (дата). С началом нового дня по Москве агент запускает снова только
// эти кампании; кампании, остановленные вами или другим правилом, не трогает. Статистика за сегодня приходит с задержкой,
// а проверка раз в час, поэтому расход может немного превысить лимит.
// Пауза и запуск по лимиту — не настройка кампании, итог изменения по ним не подводится (agent-effect.gs).

function dailyLimit(settings) {
  return Math.max(0, settingNumber(settings, 'Лимит: расход в день, ₽'));
}

// Расход кампании за сегодня (МСК).
function todaySpend(ctx, id) {
  return (((ctx.stats[id] || {})[ctx.today]) || {}).sum || 0;
}

// Кампании, которые уже дошли до лимита сегодня: { id: true } — их не пополняет правило «Бюджет».
function limitReached(ctx, id) {
  const limit = dailyLimit(ctx.settings);
  return limit > 0 && settingMode(ctx.settings, 'Лимит: режим', true) !== 'выкл' && todaySpend(ctx, id) >= limit;
}

function ruleLimit(ctx, actions) {
  const mode = settingMode(ctx.settings, 'Лимит: режим', true);
  const limit = dailyLimit(ctx.settings);
  if (mode === 'выкл' || !limit) return;
  const props = botProps();
  ctx.adverts.forEach(function (advert) {
    const id = String(advert.advertId);
    if (!(ctx.options[id] || {}).managed) return;
    const paused = props.getProperty('AGENT_LIMIT_' + id);
    const spent = todaySpend(ctx, id);
    if (advert.status === 9 && spent >= limit) {
      const action = baseAction(ctx, advert, 'Лимит', mode);
      delete action.window;
      action.key = 'limitpause:' + id + ':' + ctx.today;
      action.kind = 'limitPause';
      action.params = { day: ctx.today };
      action.before = 'активна, расход сегодня ' + rub(spent);
      action.what = 'Поставить на паузу до конца дня (МСК)';
      action.reason = 'расход за сегодня ' + rub(spent) + ' — лимит ' + rub(limit) + ' в день. Завтра агент запустит кампанию снова';
      actions.push(action);
      return;
    }
    // Новый день: запустить то, что агент остановил по лимиту в прошлые дни.
    if (paused && paused < ctx.today) {
      if (advert.status !== 11) {
        props.deleteProperty('AGENT_LIMIT_' + id); // кампанию уже запустили или завершили — запускать нечего
        return;
      }
      const action = baseAction(ctx, advert, 'Лимит', mode);
      delete action.window;
      action.key = 'limitstart:' + id + ':' + ctx.today;
      action.kind = 'limitStart';
      action.params = {};
      action.before = 'на паузе по лимиту с ' + dayLabel(paused);
      action.what = 'Запустить: начался новый день';
      action.reason = 'кампания остановлена агентом по дневному лимиту ' + rub(limit) + (ctx.budgets[id] != null ? ', бюджет ' + rub(ctx.budgets[id]) : '');
      actions.push(action);
    }
  });
}

// Выполнение (из performAgentAction). Пауза — только активной кампании; запуск — только той, что всё ещё на паузе.
function performLimitAction(cabinet, action) {
  const id = action.campaignId;
  const advert = loadAdvert(cabinet.token, id);
  if (action.kind === 'limitPause') {
    if (advert.status !== 9) throw new Error('кампания уже не активна (' + (STATUS_NAMES[advert.status] || advert.status) + ')');
    wbFetch(cabinet.token, ADV_API + '/adv/v0/pause?id=' + id);
    botProps().setProperty('AGENT_LIMIT_' + id, action.params.day);
    return 'кампания на паузе до завтра';
  }
  if (advert.status !== 11) {
    botProps().deleteProperty('AGENT_LIMIT_' + id);
    throw new Error('кампания не на паузе (' + (STATUS_NAMES[advert.status] || advert.status) + ') — запускать не нужно');
  }
  wbFetch(cabinet.token, ADV_API + '/adv/v0/start?id=' + id);
  botProps().deleteProperty('AGENT_LIMIT_' + id);
  return 'кампания запущена';
}
