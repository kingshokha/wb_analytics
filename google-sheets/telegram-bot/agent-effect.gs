// --- Агент по рекламе: итог изменений — что стало с кампанией через N дней после действия агента ---
// После успешного изменения ставок, паузы, пополнения с запуском или минус-фраз (неважно, само или по кнопке «Применить»)
// агент запоминает в свойстве AGENT_EFFECT_<id кампании> показатели кампании «до» — за окно анализа перед советом.
// Когда после дня изменения прошло «Итог изменений: через, дней» полных дней, ежедневная проверка сравнивает средние
// за день «до» и «после» (расход, заказы, ДРР, CTR, позиция), присылает «📏 Итог изменения» всем получателям и пишет его
// в журнал с правилом «Итог изменения». Пока итог по ставкам, паузе или запуску не подведён, правило «Ставки» эту кампанию
// не трогает. Кластеры решаются каждый день без ожидания: их итог хранится отдельно (AGENT_EFFECT_M_<id>), а новые
// исключения до итога дописываются к уже ждущему — «до» остаётся от первого исключения.
// Расход и заказы WB досчитывает до 3 дней, поэтому итог по самым свежим дням предварительный.

const EFFECT_KINDS = { bids: 1, depositStart: 1, pause: 1, minus: 1 };
const EFFECT_RULE = 'Итог изменения';
const EFFECT_MAX_AGE_DAYS = 30;

// Показатели «до» для действия: окно анализа по вчера (ctx — контекст правил).
function effectWindow(ctx, id, dates) {
  return { from: dates[0], to: dates[dates.length - 1], days: dates.length, stats: sumDates(ctx.stats[id], dates), position: positionFor(ctx, id, dates) };
}

function effectKey(kind, campaignId) {
  return 'AGENT_EFFECT_' + (kind === 'minus' ? 'M_' : '') + campaignId;
}

function readEffect(key) {
  const raw = botProps().getProperty(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (error) {
    return null;
  }
}

// Ждущий итог по ставкам, паузе или запуску (кластеры — отдельно и ничего не блокируют).
function pendingEffect(id) {
  return readEffect(effectKey('bids', id));
}

function recordAgentEffect(action, settings) {
  if (!EFFECT_KINDS[action.kind] || !action.window || !action.campaignId) return;
  const key = effectKey(action.kind, action.campaignId);
  const older = readEffect(key);
  if (older && action.kind === 'minus') {
    // Кластеры исключаются каждый день: копим их в одном итоге, «до» и дата — от первого исключения.
    const added = action.params.items.reduce(function (total, item) { return total + item.queries.length; }, 0);
    older.count = (older.count || 0) + added;
    older.what = 'Исключить кластеры (минус-фразы): ' + older.count + ' (с ' + dayLabel(older.changed) + ')';
    botProps().setProperty(key, JSON.stringify(older));
    return;
  }
  if (older) logEffect(older, 'перекрыто', 'итог не подведён: кампанию снова изменили (' + firstLine(action.what) + ')', '', '');
  botProps().setProperty(
    key,
    JSON.stringify({
      count: action.kind === 'minus' ? action.params.items.reduce(function (total, item) { return total + item.queries.length; }, 0) : 0,
      cabinet: action.cabinet,
      campaignId: action.campaignId,
      campaignName: action.campaignName,
      payment: action.payment,
      rule: action.rule,
      kind: action.kind,
      what: firstLine(action.what) + (action.kind === 'bids' && action.params ? ' (ставок: ' + action.params.changes.length + ')' : ''),
      changed: moscowDate(),
      days: Math.max(1, Math.round(settingNumber(settings, 'Итог изменений: через, дней'))),
      before: action.window
    })
  );
}

function firstLine(text) {
  return String(text || '').split('\n')[0].replace(/<[^>]+>/g, '').replace(/:$/, '');
}

// Изменения кабинета, по которым итог ещё не подведён.
function cabinetEffects(cabinetName) {
  const all = botProps().getProperties();
  return Object.keys(all)
    .filter(function (key) { return key.indexOf('AGENT_EFFECT_') === 0; })
    .map(function (key) {
      try {
        return JSON.parse(all[key]);
      } catch (error) {
        return null;
      }
    })
    .filter(function (effect) { return effect && effect.cabinet === cabinetName; });
}

// Самая ранняя дата, с которой нужны статистика и позиции для итогов кабинета (или '' — итогов нет).
function effectsFrom(cabinetName, yesterday) {
  const limit = addDays(yesterday, -EFFECT_MAX_AGE_DAYS);
  return cabinetEffects(cabinetName).reduce(function (from, effect) {
    const start = addDays(effect.changed, 1);
    return start >= limit && (!from || start < from) ? start : from;
  }, '');
}

// Созревшие итоги — в Telegram и журнал. Возвращает, сколько итогов подведено.
function checkAgentEffects(ctx) {
  const yesterday = addDays(moscowDate(), -1);
  let count = 0;
  cabinetEffects(ctx.cabinet.name).forEach(function (effect) {
    const from = addDays(effect.changed, 1);
    const to = addDays(effect.changed, effect.days);
    if (from < addDays(yesterday, -EFFECT_MAX_AGE_DAYS)) {
      logEffect(effect, 'не оценено', 'изменение старше ' + EFFECT_MAX_AGE_DAYS + ' дней — статистики уже нет', '', '');
      botProps().deleteProperty(effectKey(effect.kind, effect.campaignId));
      return;
    }
    if (to > yesterday) return;
    const dates = datesBack(to, effect.days);
    const after = { from: from, to: to, days: effect.days, stats: sumDates(ctx.stats[effect.campaignId], dates), position: positionFor(ctx, effect.campaignId, dates) };
    const verdict = effectVerdict(effect.kind, effect.before, after);
    const beforeText = effectPeriodText('До', effect.before);
    const afterText = effectPeriodText('После', after);
    agentBroadcast(
      '📏 <b>Итог изменения</b> · <b>' + escapeHtml(effect.cabinet) + '</b>\n' +
        '<b>' + escapeHtml(effect.campaignName || 'Без названия') + '</b> · <code>' + effect.campaignId + '</code>' + (effect.payment ? ' · ' + effect.payment : '') + '\n' +
        dayLabel(effect.changed) + ', правило «' + effect.rule + '»: ' + escapeHtml(effect.what) + '\n' +
        beforeText + '\n' + afterText + '\n' +
        verdict.mark + ' ' + verdict.text + (to >= addDays(yesterday, -2) ? '\n<i>WB досчитывает последние дни — итог предварительный.</i>' : '')
    );
    logEffect(effect, verdict.word, verdict.text, beforeText, afterText);
    botProps().deleteProperty(effectKey(effect.kind, effect.campaignId));
    count++;
  });
  return count;
}

function logEffect(effect, status, text, beforeText, afterText) {
  appendAgentLog([new Date(), effect.cabinet, (effect.campaignName || '') + ' (' + effect.campaignId + ')', EFFECT_RULE, effect.what + ' (' + dayLabel(effect.changed) + ')', beforeText.replace(/<[^>]+>/g, ''), afterText.replace(/<[^>]+>/g, ''), '', status, 'агент', text, '']);
}

function perDay(window) {
  const result = {};
  STAT_FIELDS.forEach(function (field) {
    result[field] = window.days ? window.stats[field] / window.days : 0;
  });
  return result;
}

function effectPeriodText(label, window) {
  const d = perDay(window);
  const s = window.stats;
  return (
    '<b>' + label + '</b> (' + dayLabel(window.from) + ' — ' + dayLabel(window.to) + '), в день: расход ' + rub(d.sum) + ', заказы ' + decimal(d.orders, 1) +
    ', ДРР ' + percent(s.sum, s.sum_price) + ', CTR ' + percent(s.clicks, s.views) + (window.position ? ', позиция ~' + decimal(window.position.pos, 0) : '')
  );
}

// Простая оценка: ✅ лучше — ДРР не вырос больше чем на 5% и заказов в день не меньше чем на 10%, при этом ДРР снизился
// на 5%+ или заказов стало на 10%+ больше; ⚠️ хуже — ДРР вырос на 5%+ без роста заказов или заказов на 20%+ меньше без
// снижения ДРР; иначе ➖ без явной разницы. Для паузы — сколько расхода в день она сэкономила.
function effectVerdict(kind, before, after) {
  const b = perDay(before);
  const a = perDay(after);
  if (kind === 'pause') {
    if (a.sum < 1) return { mark: '✅', word: 'лучше', text: 'расход остановлен: ~' + rub(b.sum) + ' в день' + (b.orders ? ' (кампания давала ~' + decimal(b.orders, 1) + ' заказа в день)' : ', заказов кампания не давала') };
    return { mark: '➖', word: 'неясно', text: 'после паузы кампания снова тратила (~' + rub(a.sum) + ' в день) — похоже, её запустили' };
  }
  if (a.sum < 1) return { mark: '➖', word: 'неясно', text: 'после изменения кампания почти не тратила — сравнивать не с чем' };
  const drrBefore = before.stats.sum_price ? before.stats.sum / before.stats.sum_price : null;
  const drrAfter = after.stats.sum_price ? after.stats.sum / after.stats.sum_price : null;
  if (drrAfter == null) return { mark: '⚠️', word: 'хуже', text: 'после изменения заказов не было, расход ~' + rub(a.sum) + ' в день' };
  if (drrBefore == null) return { mark: '✅', word: 'лучше', text: 'появились заказы: ~' + decimal(a.orders, 1) + ' в день при ДРР ' + percent(after.stats.sum, after.stats.sum_price) };
  const drrChange = drrAfter / drrBefore - 1;
  const ordersChange = b.orders ? a.orders / b.orders - 1 : 1;
  const change = 'ДРР ' + signedPercent(drrChange) + ', заказы в день ' + signedPercent(ordersChange);
  if (drrChange <= 0.05 && ordersChange >= -0.1 && (drrChange <= -0.05 || ordersChange >= 0.1)) return { mark: '✅', word: 'лучше', text: 'лучше: ' + change };
  if ((drrChange > 0.05 && ordersChange <= 0.05) || (ordersChange <= -0.2 && drrChange >= -0.05)) return { mark: '⚠️', word: 'хуже', text: 'хуже: ' + change + '. Можно вернуть как было или отклонять такие советы' };
  return { mark: '➖', word: 'неясно', text: 'без явной разницы: ' + change };
}

function signedPercent(change) {
  const value = Math.round(change * 100);
  return (value > 0 ? '+' : value < 0 ? '−' : '') + Math.abs(value) + '%';
}
