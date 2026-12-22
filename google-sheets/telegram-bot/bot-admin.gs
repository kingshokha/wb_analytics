// --- Служебный вход для настройки агента извне (Claude Code): GET .../exec?admin=<секрет>&do=<действие> ---
// Секрет — первые 32 символа hex от sha256(«токен бота» + ':wb-agent-admin'), как секрет webhook (bot-telegram.gs), но другой.
// Без верного секрета ответ — просто «ok», как раньше. В WB через этот вход можно только запустить кампанию из «Только
// кампании» (do=start); остальное — листы агента, проверка агента и его расписание. Каждое изменение пишется в журнал
// «Агент — действия» с «Кто» = Claude.
// Действия (do):
// - state — настройки агента, кампании из листа «Агент — кампании», включено ли расписание;
// - set&key=<параметр листа «Агент»>&value=<значение>;
// - campaign&id=<ID>&field=managed|target|min|max|deposit&value=<значение> — столбец кампании в листе «Агент — кампании»;
// - info&id=<ID> — кампания из WB (только чтение): статус, ставки, бюджет, статистика за 14 дней;
// - start&id=<ID> — запустить кампанию на паузе, только из «Только кампании» (запись в WB);
// - sheets — создать недостающие листы и параметры агента;
// - check — «Проверить сейчас» (все правила);
// - report&mode=today|yesterday|week — отправить отчёт всем получателям (из WB — только чтение);
// - chats — получатели бота: id и имя (без токенов);
// - chart[&cabinet=<название>][&chat=<id>] — тестовый график заказов и выкупов за 14 дней картинкой всем получателям или
//   одному (bot-chart.gs);
// - costs&text=<строки Закуп.txt>[&apply=1] — закупка и сборка на лист «Агент — товары» (без apply — только что изменится);
// - schedule&on=1|0 — включить или выключить ежечасный запуск агента.
// Веб-приложение отвечает на GET перенаправлением на script.googleusercontent.com — клиент должен идти по нему (curl -L).

const ADMIN_WHO = 'Claude';
const ADMIN_CAMPAIGN_FIELDS = { managed: 6, target: 7, min: 8, max: 9, deposit: 10 }; // номера столбцов листа кампаний
const ADMIN_TEXT_KEYS = ['Кабинеты', 'Только кампании'];

function adminSecret(token) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token + ':wb-agent-admin', Utilities.Charset.UTF_8);
  return digest
    .map(function (byte) {
      return ('0' + (byte & 0xff).toString(16)).slice(-2);
    })
    .join('')
    .slice(0, 32);
}

function adminJson(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

function adminRequest(e) {
  const token = botProps().getProperty('TG_TOKEN');
  if (!token || e.parameter.admin !== adminSecret(token)) return ContentService.createTextOutput('ok');
  try {
    return adminJson({ ok: true, result: adminAction(e.parameter) });
  } catch (error) {
    return adminJson({ ok: false, error: error.message });
  }
}

function adminAction(p) {
  const action = String(p.do || 'state');
  if (action === 'state') return adminState();
  if (action === 'sheets') {
    ensureAgentSheets();
    return 'листы агента готовы';
  }
  if (action === 'set') {
    const key = String(p.key || '').trim();
    const value = adminValue(key, p.value);
    const before = setAgentSetting(key, value);
    adminLog('лист «Агент»: ' + key, before, value);
    return { key: key, before: before, after: value };
  }
  if (action === 'campaign') return adminCampaign(String(p.id || '').trim(), String(p.field || ''), p.value);
  if (action === 'info') return adminInfo(String(p.id || '').trim());
  if (action === 'start') return adminStart(String(p.id || '').trim());
  // Отчёт всем получателям, как из меню таблицы (из WB — только чтение).
  if (action === 'report') {
    const mode = String(p.mode || 'today');
    if (['today', 'yesterday', 'week'].indexOf(mode) < 0) throw new Error('mode: today, yesterday или week');
    sendReports(mode, ADMIN_WHO + ' (служебный вход)');
    return 'отчёт отправлен: ' + mode;
  }
  if (action === 'chats') {
    return getChats().map(function (chat) {
      return { id: chat.id, name: chat.name };
    });
  }
  // Тестовый график заказов и выкупов за 14 дней (bot-chart.gs) всем получателям или одному (chat — id из do=chats);
  // cabinet — один кабинет по названию.
  if (action === 'chart') return sendDailyChart(String(p.cabinet || '').trim(), String(p.chat || '').trim());
  if (action === 'costs') return adminCosts(String(p.text || ''), String(p.apply) === '1');
  if (action === 'check') {
    adminLog('проверка агента', '', '');
    return runAgent(true, ADMIN_WHO);
  }
  if (action === 'schedule') {
    const on = String(p.on) === '1';
    ScriptApp.getProjectTriggers().forEach(function (trigger) {
      if (trigger.getHandlerFunction() === 'agentHourly') ScriptApp.deleteTrigger(trigger);
    });
    if (on) {
      ensureAgentSheets();
      ScriptApp.newTrigger('agentHourly').timeBased().everyHours(1).create();
    }
    adminLog('расписание агента', '', on ? 'каждый час' : 'выключено');
    return on ? 'агент запускается каждый час' : 'расписание агента выключено';
  }
  throw new Error('неизвестное действие ' + action);
}

// Числа — числом (запятая или точка), кроме текстовых параметров: список ID «40255691,123» не должен стать дробью.
function adminValue(key, raw) {
  const value = String(raw == null ? '' : raw).trim();
  if (ADMIN_TEXT_KEYS.indexOf(key) < 0 && /^-?\d+([.,]\d+)?$/.test(value)) return Number(value.replace(',', '.'));
  return value;
}

function adminState() {
  ensureAgentSheets();
  const book = agentBook();
  const campaigns = book.getSheetByName(AGENT_CAMPAIGNS_SHEET);
  const rows = campaigns.getLastRow() > 1 ? campaigns.getRange(2, 1, campaigns.getLastRow() - 1, AGENT_CAMPAIGN_HEADERS.length).getValues() : [];
  return {
    settings: getAgentSettings(),
    campaigns: rows.map(function (row) {
      const item = {};
      AGENT_CAMPAIGN_HEADERS.forEach(function (header, i) {
        item[header] = row[i];
      });
      return item;
    }),
    schedule: ScriptApp.getProjectTriggers().some(function (trigger) { return trigger.getHandlerFunction() === 'agentHourly'; }),
    cabinets: getCabinets().map(function (cabinet) { return cabinet.name; })
  };
}

function adminCampaign(id, field, raw) {
  const column = ADMIN_CAMPAIGN_FIELDS[field];
  if (!column) throw new Error('поле: managed, target, min, max или deposit');
  if (!/^\d+$/.test(id)) throw new Error('ID кампании — число');
  const value = column === 6 || column === 10 ? (settingYes(raw) ? 'да' : 'нет') : raw === '' || raw == null ? '' : adminValue('', raw);
  ensureAgentSheets();
  const sheet = agentBook().getSheetByName(AGENT_CAMPAIGNS_SHEET);
  const ids = sheet.getLastRow() > 1 ? sheet.getRange(2, 2, sheet.getLastRow() - 1, 1).getValues() : [];
  for (let i = 0; i < ids.length; i++)
    if (String(ids[i][0]) === id) {
      const cell = sheet.getRange(i + 2, column);
      const before = cell.getValue();
      cell.setValue(value);
      adminLog('кампания ' + id + ': ' + AGENT_CAMPAIGN_HEADERS[column - 1], before, value);
      return { id: id, field: AGENT_CAMPAIGN_HEADERS[column - 1], before: before, after: value };
    }
  throw new Error('кампании ' + id + ' нет в листе «' + AGENT_CAMPAIGNS_SHEET + '» — она появится после проверки агента (do=check)');
}

// Только чтение из WB: статус, ставки, бюджет кампании и статистика по дням за 14 полных дней (по вчера).
function adminInfo(id) {
  if (!/^\d+$/.test(id)) throw new Error('ID кампании — число');
  const row = agentBook().getSheetByName(AGENT_CAMPAIGNS_SHEET).getDataRange().getValues().filter(function (r) { return String(r[1]) === id; })[0];
  const cabinet = getCabinets().filter(function (c) { return row && c.name === row[0]; })[0];
  if (!cabinet) throw new Error('кампании ' + id + ' нет в листе «' + AGENT_CAMPAIGNS_SHEET + '» или её кабинета нет в боте');
  const advert = loadAdvert(cabinet.token, id);
  const yesterday = addDays(moscowDate(), -1);
  const stats = loadStats(cabinet.token, [id], addDays(yesterday, -13), yesterday)[id] || {};
  const budget = loadBudgets(cabinet.token, [id])[id];
  return {
    cabinet: cabinet.name,
    name: advert.settings && advert.settings.name,
    status: STATUS_NAMES[advert.status] || advert.status,
    payment: paymentLabel(advert),
    budget: budget,
    bids: advert.nms.map(function (nm) { return { nm: nm.nmId, bids: nm.bids }; }),
    days: stats
  };
}

// Единственная запись в WB через служебный вход: запуск кампании на паузе (или готовой к запуску), и только из
// «Только кампании» — то есть той, которой агент управляет. GET /adv/v0/start?id= (как executeAgentAction).
function adminStart(id) {
  if (onlyCampaigns(getAgentSettings()).indexOf(id) < 0) throw new Error('запускать можно только кампании из «Только кампании» на листе «Агент»');
  const row = agentBook().getSheetByName(AGENT_CAMPAIGNS_SHEET).getDataRange().getValues().filter(function (r) { return String(r[1]) === id; })[0];
  const cabinet = getCabinets().filter(function (c) { return row && c.name === row[0]; })[0];
  if (!cabinet) throw new Error('кампании ' + id + ' нет в листе «' + AGENT_CAMPAIGNS_SHEET + '» или её кабинета нет в боте');
  const advert = loadAdvert(cabinet.token, id);
  if (advert.status !== 11 && advert.status !== 4) throw new Error('кампания не на паузе (' + (STATUS_NAMES[advert.status] || advert.status) + ')');
  wbFetch(cabinet.token, ADV_API + '/adv/v0/start?id=' + id);
  const after = loadAdvert(cabinet.token, id);
  const status = STATUS_NAMES[after.status] || after.status;
  appendAgentLog([new Date(), cabinet.name, (advert.settings.name || '') + ' (' + id + ')', 'Запуск', 'Запустить кампанию', STATUS_NAMES[advert.status], status, '', 'выполнено', ADMIN_WHO, 'по просьбе пользователя', '']);
  agentBroadcast('▶️ <b>' + escapeHtml(cabinet.name) + '</b>: кампания <b>' + escapeHtml(advert.settings.name || '') + '</b> · <code>' + id + '</code> запущена (Claude, по вашей просьбе). Статус в WB: ' + status + '.');
  return { id: id, before: STATUS_NAMES[advert.status], after: status };
}

// Закупка и сборка на лист «Агент — товары» — как меню «Загрузить закупку и сборку (текстом)»: text — строки
// «артикул - закупка - сборка» (Закуп.txt; длинный файл — частями, адрес GET не резиновый). Без apply=1 — только
// показывает, что изменится; с apply=1 — записывает и пишет в журнал агента.
function adminCosts(text, apply) {
  const costs = parseCosts(text);
  if (!costs.length) throw new Error('нет строк вида «артикул - закупка - сборка»');
  ensureAgentSheets();
  const plan = planCosts(costs);
  const result = {
    lines: costs.length,
    added: plan.fresh.length,
    changed: plan.changes.map(function (item) {
      return { nm: item.nm, before: item.before, after: [item.cost, item.assembly] };
    }),
    applied: apply
  };
  if (!apply) return result;
  applyCosts(plan);
  if (plan.fresh.length || plan.changes.length)
    adminLog('лист «' + AGENT_PRODUCTS_SHEET + '»: закупка и сборка', plan.changes.length ? 'изменено ' + plan.changes.length : '', 'добавлено ' + plan.fresh.length + (plan.changes.length ? ', изменено ' + plan.changes.length : ''));
  return result;
}

function adminLog(what, before, after) {
  appendAgentLog([new Date(), '', '', 'Настройка', what, before === '' || before == null ? '' : String(before), after === '' || after == null ? '' : String(after), '', 'изменено', ADMIN_WHO, '', '']);
}
