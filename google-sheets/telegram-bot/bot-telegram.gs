// --- Телеграм-бот WB: запросы к Telegram Bot API, приём сообщений (webhook → doPost), кнопки отчёта ---
// Telegram присылает сообщения на веб-приложение этого скрипта: .../exec?s=<секрет>. Секрет считается из токена бота
// (webhookSecret), поэтому чужие запросы без него отбрасываются. Заголовки запроса Apps Script не видит, отсюда секрет в адресе.
// Ответ ContentService веб-приложение Apps Script отдаёт на POST перенаправлением 302, а Telegram считает это ошибкой
// и присылает то же сообщение снова (проверено 06.12.2026). Поэтому doPost отвечает через HtmlService, а каждое update_id
// на всякий случай обрабатывается один раз (firstTime).

const BTN_YESTERDAY = '📊 Отчёт за вчера';
const BTN_TODAY = '📈 За сегодня';
const BTN_WEEK = '📅 За неделю';
const BTN_SPP = '🏷 СПП';
const REPORT_KEYBOARD = {
  keyboard: [[{ text: BTN_YESTERDAY }, { text: BTN_TODAY }], [{ text: BTN_WEEK }, { text: BTN_SPP }]],
  resize_keyboard: true,
  is_persistent: true
};
const TG_LIMIT = 3900; // Telegram принимает до 4096 символов в сообщении; запас — на разметку

function telegram(token, method, payload) {
  const response = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/' + method, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload || {}),
    muteHttpExceptions: true
  });
  let data = null;
  try {
    data = JSON.parse(response.getContentText());
  } catch (error) {
    data = null;
  }
  if (!data || !data.ok) throw new Error('Telegram ' + method + ': ' + ((data && data.description) || 'HTTP ' + response.getResponseCode()));
  return data.result;
}

function webhookSecret(token) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token + ':wb-ads-bot', Utilities.Charset.UTF_8);
  return digest
    .map(function (byte) {
      return ('0' + (byte & 0xff).toString(16)).slice(-2);
    })
    .join('')
    .slice(0, 32);
}

// Webhook ставится при развёртывании (см. README) на адрес развёртывания веб-приложения. ScriptApp.getService().getUrl()
// для этого не годится: проверено 06.12.2026 — он отдаёт другой адрес .../exec, на котором Telegram получает 404.
// Здесь адрес берётся из текущего webhook, меняется только секрет (если сменился токен бота); очередь сообщений не сбрасывается.
// callback_query — нажатия кнопок «Применить» / «Отклонить» под советами агента.
const TG_UPDATES = ['message', 'callback_query'];
const TG_COMMANDS = [
  { command: 'report', description: 'Отчёт по рекламе за вчера' },
  { command: 'today', description: 'Отчёт по рекламе за сегодня (на текущий момент)' },
  { command: 'week', description: 'Отчёт за прошлую неделю и работа агента' },
  { command: 'spp', description: 'СПП по категориям сейчас' },
  { command: 'agent', description: 'Агент по рекламе: состояние' },
  { command: 'agent_stop', description: 'Остановить агента' },
  { command: 'agent_start', description: 'Включить агента' }
];

function setupWebhook(token) {
  const info = telegram(token, 'getWebhookInfo', {});
  const current = info.url || '';
  const base = current.split('?')[0];
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(base)) throw new Error('webhook не настроен — см. README бота, «Обновление кода»');
  const url = base + '?s=' + webhookSecret(token);
  if (url !== current || String(info.allowed_updates || []) !== String(TG_UPDATES)) telegram(token, 'setWebhook', { url: url, allowed_updates: TG_UPDATES });
  telegram(token, 'setMyCommands', { commands: TG_COMMANDS });
  return '';
}

// Длинный отчёт делится на несколько сообщений по пустым строкам между блоками (а если блок велик — по строкам).
function splitMessage(text) {
  const parts = [];
  let current = '';
  const push = function (piece, glue) {
    if (current && (current + glue + piece).length > TG_LIMIT) {
      parts.push(current);
      current = '';
    }
    current = current ? current + glue + piece : piece;
  };
  text.split('\n\n').forEach(function (block) {
    if (block.length <= TG_LIMIT) return push(block, '\n\n');
    block.split('\n').forEach(function (line) {
      push(line.slice(0, TG_LIMIT), '\n');
    });
  });
  if (current) parts.push(current);
  return parts;
}

function sendText(token, chat, text) {
  splitMessage(text).forEach(function (part) {
    telegram(token, 'sendMessage', {
      chat_id: chat,
      text: part,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: REPORT_KEYBOARD
    });
  });
}

// Служебный вход для настройки агента (bot-admin.gs) — только с секретом в параметре admin.
function doGet(e) {
  if (e && e.parameter && e.parameter.admin) return adminRequest(e);
  return ContentService.createTextOutput('ok');
}

function doPost(e) {
  const token = botProps().getProperty('TG_TOKEN');
  if (!token || !e || !e.parameter || e.parameter.s !== webhookSecret(token)) return HtmlService.createHtmlOutput('');
  let update = null;
  try {
    update = JSON.parse(e.postData.contents);
  } catch (error) {
    update = null;
  }
  if (update && firstTime('update:' + update.update_id)) {
    try {
      handleUpdate(token, update);
    } catch (error) {
      console.error('Бот: ' + error.message);
    }
  }
  return HtmlService.createHtmlOutput('');
}

function firstTime(key) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const cache = CacheService.getScriptCache();
    if (cache.get(key)) return false;
    cache.put(key, '1', 21600);
    return true;
  } finally {
    lock.releaseLock();
  }
}

function handleUpdate(token, update) {
  // Кнопки под советами агента — только от получателей.
  const query = update.callback_query;
  if (query) {
    const from = query.message && query.message.chat ? String(query.message.chat.id) : '';
    const member = getChats().filter(function (item) { return item.id === from; })[0];
    if (!member) return telegram(token, 'answerCallbackQuery', { callback_query_id: query.id });
    return handleAgentCallback(token, query, member);
  }
  const message = update.message;
  if (!message || !message.chat || message.chat.type !== 'private') return;
  const props = botProps();
  const chat = String(message.chat.id);
  const chats = getChats();
  const me = chats.filter(function (item) {
    return item.id === chat;
  })[0];
  const text = String(message.text || '').trim();
  const command = text.split(/[\s@]/)[0];

  // Не получатель: /start в открытом окне (после «Подключить бота» или «Добавить получателя») добавляет чат,
  // окно закрывается на первом же добавлении. Остальным бот не отвечает.
  if (!me) {
    const bindUntil = Number(props.getProperty('TG_BIND_UNTIL') || 0);
    if (command === '/start' && Date.now() < bindUntil) {
      const name = chatName(message.chat);
      chats.push({ id: chat, name: name });
      saveChats(chats);
      props.deleteProperty('TG_BIND_UNTIL');
      sendText(token, chat, '✅ Чат привязан. Сюда будут приходить отчёты по рекламе.\n\n' + helpText());
      chats.forEach(function (item) {
        if (item.id !== chat) sendText(token, item.id, '👤 К отчётам подключён новый получатель: <b>' + escapeHtml(name) + '</b>.\nЕсли это не вы добавили — удалите его в таблице: Бот → Удалить получателя.');
      });
    } else if (!chats.length) {
      telegram(token, 'sendMessage', { chat_id: chat, text: 'Бот ещё не привязан к чату: в Google Таблице бота выберите «Бот → Подключить бота», затем нажмите здесь «Старт».' });
    }
    return;
  }

  if (command === '/report' || text === BTN_YESTERDAY) return reportFromChat(token, me, 'yesterday');
  if (command === '/today' || text === BTN_TODAY) return reportFromChat(token, me, 'today');
  if (command === '/week' || text === BTN_WEEK) return reportFromChat(token, me, 'week');
  if (command === '/spp' || text === BTN_SPP) return sendSppCheck(token, me);
  if (command === '/agent' || command === '/agent_stop' || command === '/agent_start') return agentCommand(token, me, command);
  sendText(token, chat, helpText());
}

function chatName(chat) {
  const name = [chat.first_name, chat.last_name].filter(Boolean).join(' ');
  return (name || 'без имени') + (chat.username ? ' (@' + chat.username + ')' : '');
}

function helpText() {
  return (
    'Кнопки внизу:\n' +
    '• <b>' + BTN_YESTERDAY + '</b> — полный отчёт за вчера (/report)\n' +
    '• <b>' + BTN_TODAY + '</b> — сегодня на текущий момент (/today)\n' +
    '• <b>' + BTN_WEEK + '</b> — прошлая неделя против позапрошлой и работа агента (/week)\n' +
    '• <b>' + BTN_SPP + '</b> — СПП по категориям сейчас, со стрелками к прошлому отчёту (/spp)\n\n' +
    'Каждое утро в ' + DAILY_HOUR + ':00 отчёт за вчера приходит сам, если в таблице включён ежедневный отчёт; по понедельникам — и недельный, если он включён.\n\n' +
    'Агент по рекламе: /agent — состояние, /agent_stop — остановить, /agent_start — включить. ' +
    'Его советы приходят с кнопками «Применить» и «Отклонить», всё, что он сделал сам, — отдельными сообщениями, ' +
    'а через несколько дней после изменения — «📏 Итог изменения»: стало лучше или хуже.'
  );
}

// Отчёт по кнопке приходит только тому, кто нажал. Сообщение «⏳ Собираю отчёт…» удаляется, когда ответ отправлен.
function reportFromChat(token, chat, mode) {
  const waiting = sendWaiting(token, chat.id, '⏳ Собираю отчёт… WB отдаёт статистику не чаще раза в 20 секунд, это займёт до минуты.');
  try {
    sendReports(mode, 'Telegram: ' + chat.name, [chat]);
  } catch (error) {
    sendText(token, chat.id, '⚠️ ' + escapeHtml(error.message));
  } finally {
    deleteWaiting(token, chat.id, waiting);
  }
}

// Сообщение ожидания «⏳ …». Возвращает его id, чтобы потом удалить; null — не отправилось (ответу это не мешает).
function sendWaiting(token, chat, text) {
  try {
    const message = telegram(token, 'sendMessage', { chat_id: chat, text: text });
    return (message && message.message_id) || null;
  } catch (error) {
    console.log('Сообщение ожидания: ' + error.message);
    return null;
  }
}

// Убрать сообщение ожидания (Telegram даёт боту удалять свои сообщения в личном чате в течение 48 часов).
function deleteWaiting(token, chat, messageId) {
  if (!messageId) return;
  try {
    telegram(token, 'deleteMessage', { chat_id: chat, message_id: messageId });
  } catch (error) {
    console.log('Удаление сообщения ожидания: ' + error.message);
  }
}
