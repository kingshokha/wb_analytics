// --- Агент по рекламе: выполнение действий в WB, советы с кнопками, сообщения в Telegram ---
// Каждое действие агента и каждый совет уходят всем получателям бота (TG_CHATS) и пишутся в журнал «Агент — действия».
// Совет хранится в свойстве AP_<id> (действие, текст, сообщения в чатах) до ответа или 24 часов. Пока совет ждёт ответа,
// такой же не создаётся (AGENT_KEY_<ключ>). Отклонённый совет не повторяется какое-то время (AGENT_SNOOZE_<ключ>).
// Методы WB (08-promotion.yaml, сверено 07.12.2026; пополнение, запуск и пауза так же работают на сайте, server/ads/campaign.js):
// - POST /adv/v1/budget/deposit?id= { sum, type, return: true } → { total } — пополнение. type: 0 — счёт продвижения,
//   1 — единый счёт, 3 — бонусы. Минимум 1 000 ₽. Источники и суммы — GET /adv/v1/balance: balance, net, bonus.
// - GET /adv/v0/start?id= — запуск (статусы 4, 11; без бюджета WB отвечает 400 «Low Budget»), GET /adv/v0/pause?id= — пауза
//   (статус 9). Успех — 200 без тела.
// - PATCH /api/advert/v1/bids { bids: [{ advert_id, nm_bids: [{ nm_id, bid_kopecks, placement }] }] } — ставки, статусы 4, 9, 11,
//   placement: combined (единая) / search / recommendations (ручная и CPC). 5 запросов в секунду.
// - минус-фразы (POST /adv/v0/normquery/set-minus) — в agent-search.gs.
// WB может сам поднять ставку до новой минимальной после пополнения бюджета или запуска (справка WB «Как выбрать ставку»):
// поэтому ставки перед изменением перечитываются, а совет со старыми ставками не применяется.

const AGENT_SOURCES = { 'единый счёт': { type: 1, field: 'net' }, 'счёт продвижения': { type: 0, field: 'balance' }, 'бонусы': { type: 3, field: 'bonus' } };
const SOURCE_NAMES = { 0: 'счёт продвижения', 1: 'единый счёт', 3: 'бонусы' };
const AGENT_SNOOZE_HOURS = { budget: 12, stopped: 7 * 24, noorders: 24, bids: 48, bidsfloor: 72, overlap: 0, clusters: 72 };
const PROPOSAL_TTL = 24 * 3600000;

function agentChats() {
  return getChats();
}

function agentBroadcast(text) {
  const token = botProps().getProperty('TG_TOKEN');
  if (!token) return;
  agentChats().forEach(function (chat) {
    try {
      sendText(token, chat.id, text);
    } catch (error) {
      console.error('Агент → ' + chat.name + ': ' + error.message);
    }
  });
}

function formatAgentAction(action, header) {
  const lines = [header + ' · <b>' + escapeHtml(action.cabinet) + '</b>'];
  if (action.campaignId)
    lines.push('<b>' + escapeHtml(action.campaignName || 'Без названия') + '</b> · <code>' + action.campaignId + '</code>' + (action.payment ? ' · ' + action.payment : ''));
  lines.push('Правило «' + action.rule + '»: ' + escapeHtml(action.reason || ''));
  lines.push('→ ' + action.what);
  return lines.join('\n');
}

function snoozeKey(action) {
  return 'AGENT_SNOOZE_' + action.key;
}

// Совет с этим ключом уже ждёт ответа.
function proposalPending(key) {
  const id = botProps().getProperty('AGENT_KEY_' + key);
  return !!(id && botProps().getProperty('AP_' + id));
}

// Возвращает true, если действие выполнено, предложено или сообщено.
function dispatchAgentAction(cabinet, action, settings) {
  const props = botProps();
  if (Number(props.getProperty(snoozeKey(action)) || 0) > Date.now()) return false;
  if (action.kind === 'notice') {
    const hours = AGENT_SNOOZE_HOURS[action.key.split(':')[0]] || 0;
    if (hours) props.setProperty(snoozeKey(action), String(Date.now() + hours * 3600000));
    agentBroadcast(formatAgentAction(action, 'ℹ️ Агент'));
    logAgent(action, 'сообщено', 'агент', '');
    return true;
  }
  const pending = props.getProperty('AGENT_KEY_' + action.key);
  if (pending && props.getProperty('AP_' + pending)) return false;
  if (action.mode === 'авто') {
    let result;
    try {
      result = executeAgentAction(cabinet, action, settings);
    } catch (error) {
      const hours = AGENT_SNOOZE_HOURS[action.key.split(':')[0]] || 12;
      props.setProperty(snoozeKey(action), String(Date.now() + Math.min(hours, 6) * 3600000));
      agentBroadcast(formatAgentAction(action, '⚠️ Агент не смог') + '\nОшибка: ' + escapeHtml(error.message));
      logAgent(action, 'ошибка', 'агент (авто)', error.message);
      return false;
    }
    agentBroadcast(formatAgentAction(action, '🤖 Агент сделал') + '\n✅ ' + escapeHtml(result));
    logAgent(action, 'выполнено', 'агент (авто)', result);
    return true;
  }
  createProposal(action);
  return true;
}

function plainText(html) {
  return String(html).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function logAgent(action, status, who, result, id) {
  appendAgentLog([new Date(), action.cabinet, action.campaignId ? (action.campaignName || '') + ' (' + action.campaignId + ')' : '', action.rule, plainText(action.what),action.before || '', status === 'выполнено' || status === 'применено' ? result || action.after || '' : action.after || '', action.mode, status, who, (action.reason || '') + (result && status !== 'выполнено' && status !== 'применено' ? ' — ' + result : ''), id || '']);
}

// --- Советы ---

function createProposal(action) {
  const token = botProps().getProperty('TG_TOKEN');
  const id = Utilities.getUuid().replace(/-/g, '').slice(0, 10);
  const text = formatAgentAction(action, '💡 Совет агента');
  const keyboard = { inline_keyboard: [[{ text: '✅ Применить', callback_data: 'ap:' + id }, { text: '✖️ Отклонить', callback_data: 'rj:' + id }]] };
  const messages = [];
  agentChats().forEach(function (chat) {
    try {
      const sent = telegram(token, 'sendMessage', { chat_id: chat.id, text: text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: keyboard });
      messages.push({ chat: chat.id, id: sent.message_id });
    } catch (error) {
      console.error('Совет → ' + chat.name + ': ' + error.message);
    }
  });
  const props = botProps();
  // Текст совета не хранится — он собирается заново из действия: у свойства скрипта предел 9 КБ.
  props.setProperty('AP_' + id, JSON.stringify({ id: id, action: action, messages: messages, created: Date.now() }));
  props.setProperty('AGENT_KEY_' + action.key, id);
  logAgent(action, 'предложено', 'агент', '', id);
}

// Совет забирается из свойств под блокировкой: два нажатия (или два получателя) не выполнят его дважды.
function takeProposal(id) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const props = botProps();
    const raw = props.getProperty('AP_' + id);
    if (!raw) return null;
    props.deleteProperty('AP_' + id);
    const proposal = JSON.parse(raw);
    props.deleteProperty('AGENT_KEY_' + proposal.action.key);
    return proposal;
  } finally {
    lock.releaseLock();
  }
}

function closeProposalMessages(proposal, line) {
  const token = botProps().getProperty('TG_TOKEN');
  const text = proposal.text || formatAgentAction(proposal.action, '💡 Совет агента');
  proposal.messages.forEach(function (message) {
    try {
      telegram(token, 'editMessageText', { chat_id: message.chat, message_id: message.id, text: text + '\n\n' + line, parse_mode: 'HTML', disable_web_page_preview: true });
    } catch (error) {
      console.error('Совет: ' + error.message);
    }
  });
}

function handleAgentCallback(token, query, me) {
  const match = String(query.data || '').match(/^(ap|rj):(\w+)$/);
  if (!match) return telegram(token, 'answerCallbackQuery', { callback_query_id: query.id });
  const proposal = takeProposal(match[2]);
  if (!proposal) {
    telegram(token, 'answerCallbackQuery', { callback_query_id: query.id, text: 'Совет уже обработан или устарел.' });
    try {
      telegram(token, 'editMessageReplyMarkup', { chat_id: query.message.chat.id, message_id: query.message.message_id, reply_markup: { inline_keyboard: [] } });
    } catch (error) {
      console.error('Совет: ' + error.message);
    }
    return;
  }
  const action = proposal.action;
  const who = me.name;
  if (Date.now() - proposal.created > PROPOSAL_TTL) {
    telegram(token, 'answerCallbackQuery', { callback_query_id: query.id, text: 'Совет устарел: данные изменились.' });
    closeProposalMessages(proposal, '⌛ Устарел — не применён.');
    logAgent(action, 'устарел', who, '', proposal.id);
    return;
  }
  if (match[1] === 'rj') {
    telegram(token, 'answerCallbackQuery', { callback_query_id: query.id, text: 'Отклонено.' });
    const hours = AGENT_SNOOZE_HOURS[action.key.split(':')[0]] || 12;
    botProps().setProperty(snoozeKey(action), String(Date.now() + hours * 3600000));
    closeProposalMessages(proposal, '✖️ Отклонил: ' + escapeHtml(who) + (hours ? ' (повторно не раньше чем через ' + hours + ' ч)' : ''));
    logAgent(action, 'отклонено', who, '', proposal.id);
    return;
  }
  telegram(token, 'answerCallbackQuery', { callback_query_id: query.id, text: 'Выполняю…' });
  const cabinet = getCabinets().filter(function (item) { return item.name === action.cabinet; })[0];
  try {
    if (!cabinet) throw new Error('кабинета «' + action.cabinet + '» больше нет в боте');
    const result = executeAgentAction(cabinet, action, getAgentSettings());
    closeProposalMessages(proposal, '✅ Применил: ' + escapeHtml(who) + '\n' + escapeHtml(result));
    logAgent(action, 'применено', who, result, proposal.id);
  } catch (error) {
    closeProposalMessages(proposal, '⚠️ Не получилось (' + escapeHtml(who) + '): ' + escapeHtml(error.message));
    logAgent(action, 'ошибка', who, error.message, proposal.id);
  }
}

// Советы старше 24 часов закрываются: данные, по которым они созданы, устарели.
function expireProposals() {
  const props = botProps();
  const all = props.getProperties();
  Object.keys(all).forEach(function (key) {
    if (key.indexOf('AP_') !== 0) return;
    let proposal = null;
    try {
      proposal = JSON.parse(all[key]);
    } catch (error) {
      props.deleteProperty(key);
      return;
    }
    if (Date.now() - proposal.created < PROPOSAL_TTL) return;
    const taken = takeProposal(proposal.id);
    if (!taken) return;
    closeProposalMessages(taken, '⌛ Устарел — не применён.');
    logAgent(taken.action, 'устарел', 'агент', '', taken.id);
  });
}

// --- Выполнение в WB ---

// После успешного изменения ставок, паузы, запуска или минус-фраз запоминаются показатели «до» для итога (agent-effect.gs).
function executeAgentAction(cabinet, action, settings) {
  const result = performAgentAction(cabinet, action, settings);
  try {
    recordAgentEffect(action, settings);
  } catch (error) {
    console.error('Итог изменения: ' + error.message);
  }
  return result;
}

function performAgentAction(cabinet, action, settings) {
  const id = action.campaignId;
  if (action.kind === 'minus') return excludeClusters(cabinet, action);
  if (action.kind === 'limitPause' || action.kind === 'limitStart') return performLimitAction(cabinet, action);
  if (action.kind === 'deposit') return depositBudget(cabinet, action, settings);
  if (action.kind === 'depositStart') {
    const deposited = depositBudget(cabinet, action, settings);
    Utilities.sleep(1100);
    wbFetch(cabinet.token, ADV_API + '/adv/v0/start?id=' + id);
    return deposited + '; кампания запущена';
  }
  if (action.kind === 'pause') {
    const advert = loadAdvert(cabinet.token, id);
    if (advert.status !== 9) throw new Error('кампания уже не активна (' + (STATUS_NAMES[advert.status] || advert.status) + ')');
    wbFetch(cabinet.token, ADV_API + '/adv/v0/pause?id=' + id);
    return 'кампания на паузе';
  }
  if (action.kind === 'bids') {
    const advert = loadAdvert(cabinet.token, id);
    const current = {};
    advert.nms.forEach(function (nm) {
      (nm.bids || []).forEach(function (bid) {
        current[nm.nmId + ':' + bid.type] = Number(bid.value);
      });
    });
    const changed = action.params.changes.filter(function (c) { return current[c.nm + ':' + c.placement] !== c.from; });
    if (changed.length) throw new Error('ставки изменились после совета (например, ' + changed[0].nm + ' ' + PLACEMENT_NAMES[changed[0].placement] + ': сейчас ' + (current[changed[0].nm + ':' + changed[0].placement] || 0) / 100 + ' ₽) — совет не применён');
    wbFetch(cabinet.token, ADV_API + '/api/advert/v1/bids', {
      bids: [{ advert_id: Number(id), nm_bids: action.params.changes.map(function (c) { return { nm_id: Number(c.nm), bid_kopecks: c.to, placement: c.placement }; }) }]
    }, 'patch');
    botProps().setProperty('AGENT_BIDS_' + id, String(Date.now()));
    return 'ставки изменены (' + action.params.changes.length + ')';
  }
  throw new Error('неизвестное действие ' + action.kind);
}

function loadAdvert(token, id) {
  const data = wbFetch(token, ADV_API + '/api/advert/v3/adverts?advertIds=' + id) || {};
  const advert = (data.adverts || [])[0];
  if (!advert) throw new Error('WB не нашёл кампанию ' + id);
  advert.status = Number(advert.status);
  advert.nms = advert.nms || [];
  return advert;
}

// Пополнение с лимитом в сутки на кабинет. Сначала бонусы (если включено и хватает), иначе источник из настроек.
function depositBudget(cabinet, action, settings) {
  const sum = Math.round(action.params.sum);
  const cap = settingNumber(settings, 'Бюджет: не больше в сутки на кабинет, ₽');
  const props = botProps();
  const usedKey = 'AGENT_DEP_' + cabinet.name + '_' + scriptDate();
  const used = Number(props.getProperty(usedKey) || 0);
  if (used + sum > cap) throw new Error('дневной лимит пополнений ' + rub(cap) + ': сегодня уже ' + rub(used) + ', нужно ещё ' + rub(sum));
  const balance = wbFetch(cabinet.token, ADV_API + '/adv/v1/balance') || {};
  const chosen = AGENT_SOURCES[String(settings['Бюджет: источник'] || '').trim().toLowerCase()] || AGENT_SOURCES['единый счёт'];
  let type = chosen.type;
  if (settingYes(settings['Бюджет: сначала бонусы']) && Number(balance.bonus || 0) >= sum) type = 3;
  else if (Number(balance[chosen.field] || 0) < sum)
    throw new Error('на источнике «' + SOURCE_NAMES[chosen.type] + '» ' + rub(Number(balance[chosen.field] || 0)) + ' — меньше ' + rub(sum));
  Utilities.sleep(1100);
  const result = wbFetch(cabinet.token, ADV_API + '/adv/v1/budget/deposit?id=' + action.campaignId, { sum: sum, type: type, return: true }) || {};
  props.setProperty(usedKey, String(used + sum));
  return 'пополнено ' + rub(sum) + ' (' + SOURCE_NAMES[type] + ')' + (result.total != null ? ', бюджет теперь ' + rub(Number(result.total)) : '');
}

// --- Команды агента в Telegram и меню таблицы ---

function agentStatusText() {
  const settings = getAgentSettings();
  const props = botProps().getProperties();
  const pending = Object.keys(props).filter(function (key) { return key.indexOf('AP_') === 0; }).length;
  const effects = Object.keys(props).filter(function (key) { return key.indexOf('AGENT_EFFECT_') === 0; }).length;
  const modes = ['Лимит', 'Бюджет', 'Остановленные', 'Без заказов', 'Ставки', 'Кластеры', 'Пересечения'].map(function (rule) {
    return (
      '• ' + rule + ': ' + settingMode(settings, rule + ': режим', rule !== 'Остановленные' && rule !== 'Пересечения') +
      (rule === 'Ставки' ? ' (цель — ' + (profitMode(settings) ? 'по прибыли' : 'ДРР') + ')' : '') +
      (rule === 'Лимит' ? ' (' + (dailyLimit(settings) ? rub(dailyLimit(settings)) + ' в день' : 'не задан') + ')' : '')
    );
  });
  const scheduled = ScriptApp.getProjectTriggers().some(function (trigger) { return trigger.getHandlerFunction() === 'agentHourly'; });
  return (
    '🤖 <b>Агент по рекламе</b>: ' + (settingYes(settings['Агент включён']) ? 'включён' : 'остановлен') +
    (scheduled ? '' : ' (расписание в таблице не включено)') + '\n' +
    'Кабинеты: ' + escapeHtml(String(settings['Кабинеты'])) + '\n' +
    (onlyCampaigns(settings).length ? 'Только кампании: ' + onlyCampaigns(settings).join(', ') + '\n' : '') +
    'Режимы правил:\n' + modes.join('\n') + '\n' +
    'Советов ждут ответа: ' + pending + '\n' +
    'Изменений ждут итога: ' + effects + '\n\n' +
    '/agent_stop — остановить, /agent_start — включить. Пороги и режимы — лист «Агент» в таблице бота.'
  );
}

function agentCommand(token, chat, command) {
  if (command === '/agent_stop') {
    setAgentEnabled(false);
    agentBroadcast('⛔ Агент остановлен (' + escapeHtml(chat.name) + '). Советы, которые уже пришли, можно применить или отклонить.');
    return;
  }
  if (command === '/agent_start') {
    setAgentEnabled(true);
    agentBroadcast('▶️ Агент включён (' + escapeHtml(chat.name) + ').');
    return;
  }
  sendText(token, chat.id, agentStatusText());
}

function menuAgentSheets() {
  ensureAgentSheets();
  SpreadsheetApp.getUi().alert(
    'Листы агента готовы: «Агент» (настройки и пороги), «Агент — кампании» и «Агент — товары» (заполнятся при первой проверке), «Агент — действия» (журнал).\n\n' +
      'Для цели по прибыли: «Загрузить закупку и сборку» или впишите их на листе «Агент — товары», затем на листе «Агент» поставьте «Ставки: цель» = прибыль.'
  );
}

function menuAgentRun() {
  SpreadsheetApp.getUi().alert(runAgent(true, 'меню таблицы') || 'Готово.');
}

function menuAgentEnable() {
  menuAgentDisable(true);
  ensureAgentSheets();
  ScriptApp.newTrigger('agentHourly').timeBased().everyHours(1).create();
  SpreadsheetApp.getUi().alert('Агент проверяет кампании каждый час (бюджет), остальные правила — раз в день. Режимы и пороги — на листе «Агент».');
}

function menuAgentDisable(silent) {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === 'agentHourly') ScriptApp.deleteTrigger(trigger);
  });
  if (silent !== true) SpreadsheetApp.getUi().alert('Расписание агента выключено.');
}
