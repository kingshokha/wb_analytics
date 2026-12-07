// --- Телеграм-бот WB: меню таблицы, настройки, кабинеты, ежедневное расписание, журнал отчётов ---
// Токены (бота и кабинетов WB) и чат хранятся в свойствах скрипта, а не в таблице и не в коде.
// Свойства: TG_TOKEN — токен бота; TG_CHATS — получатели, JSON [{ id, name }] (личные чаты); TG_BIND_UNTIL — до какого
// времени (мс) /start из нового чата добавляет его в получатели; CABINETS — JSON [{ name, token }]; SHEET_ID — эта таблица
// (для журнала из doPost). Прежнее свойство TG_CHAT (один чат) при первом чтении переносится в TG_CHATS.

const BOT_LOG_SHEET = 'Отчёты';
const BOT_LOG_HEADERS = ['Когда', 'Кабинет', 'Отчёт за', 'Расход, ₽', 'Заказы', 'Сумма заказов, ₽', 'ДРР, %', 'Кампаний с расходом', 'Кто запросил', 'Результат'];
const DAILY_HOUR = 8; // час по часовому поясу скрипта (Asia/Dushanbe, appsscript.json)
const BIND_MINUTES = 30;

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Бот')
    .addItem('Подключить бота (токен Telegram)', 'connectBot')
    .addItem('Добавить получателя', 'addRecipient')
    .addItem('Добавить получателя по chat id', 'addRecipientById')
    .addItem('Получатели', 'listRecipients')
    .addItem('Удалить получателя', 'removeRecipient')
    .addSeparator()
    .addItem('Добавить кабинет (токен WB)', 'addCabinet')
    .addItem('Список кабинетов', 'listCabinets')
    .addItem('Удалить кабинет', 'removeCabinet')
    .addSeparator()
    .addItem('Отправить отчёт за вчера', 'menuReportYesterday')
    .addItem('Отправить отчёт за сегодня', 'menuReportToday')
    .addItem('Отправить отчёт за прошлую неделю', 'menuReportWeek')
    .addSeparator()
    .addItem('Включить ежедневный отчёт (' + DAILY_HOUR + ':00)', 'enableDaily')
    .addItem('Выключить ежедневный отчёт', 'disableDaily')
    .addItem('Включить недельный отчёт (пн, ' + DAILY_HOUR + ':00)', 'enableWeekly')
    .addItem('Выключить недельный отчёт', 'disableWeekly')
    .addItem('Состояние', 'showStatus')
    .addSeparator()
    .addSubMenu(
      SpreadsheetApp.getUi()
        .createMenu('Агент по рекламе')
        .addItem('Создать листы агента', 'menuAgentSheets')
        .addItem('Загрузить закупку и сборку (текстом)', 'menuAgentImportCosts')
        .addItem('Проверить сейчас (все правила)', 'menuAgentRun')
        .addItem('Включить агента (каждый час)', 'menuAgentEnable')
        .addItem('Выключить расписание агента', 'menuAgentDisable')
    )
    .addToUi();
}

function botProps() {
  return PropertiesService.getScriptProperties();
}

function getCabinets() {
  try {
    return JSON.parse(botProps().getProperty('CABINETS') || '[]');
  } catch (error) {
    return [];
  }
}

function saveCabinets(list) {
  botProps().setProperty('CABINETS', JSON.stringify(list));
}

function getChats() {
  const props = botProps();
  const saved = props.getProperty('TG_CHATS');
  if (saved) {
    try {
      return JSON.parse(saved);
    } catch (error) {
      return [];
    }
  }
  const single = props.getProperty('TG_CHAT');
  if (!single) return [];
  const chats = [{ id: single, name: 'первый получатель' }];
  saveChats(chats);
  props.deleteProperty('TG_CHAT');
  return chats;
}

function saveChats(list) {
  botProps().setProperty('TG_CHATS', JSON.stringify(list));
}

// Следующий /start из нового личного чата в течение 30 минут добавит его в получатели.
function addRecipient() {
  const ui = SpreadsheetApp.getUi();
  const token = botProps().getProperty('TG_TOKEN');
  if (!token) return ui.alert('Сначала: Бот → Подключить бота.');
  let username = '';
  try {
    username = '@' + telegram(token, 'getMe', {}).username;
  } catch (error) {
    return ui.alert('Telegram: ' + error.message);
  }
  botProps().setProperty('TG_BIND_UNTIL', String(Date.now() + BIND_MINUTES * 60000));
  ui.alert(
    'Добавление получателя открыто на ' + BIND_MINUTES + ' минут.\n\n' +
      'Пусть второй человек откроет ' + username + ' в Telegram и нажмёт «Старт» (или отправит /start). ' +
      'Добавится первый, кто это сделает, после этого добавление закроется. Остальные получатели получат сообщение о новом получателе.'
  );
}

// Получатель по chat id. Telegram не даёт боту писать первым: человек должен хотя бы раз нажать «Старт» в боте
// (до или после — неважно, сообщения не-получателей бот просто не обрабатывает). Проверка — приветственным сообщением.
function addRecipientById() {
  const ui = SpreadsheetApp.getUi();
  const token = botProps().getProperty('TG_TOKEN');
  if (!token) return ui.alert('Сначала: Бот → Подключить бота.');
  const id = askText('Добавить получателя по chat id', 'Chat id человека (число; узнать можно, например, у @userinfobot):').replace(/\s/g, '');
  if (!id) return;
  if (!/^\d+$/.test(id)) return ui.alert('Chat id личного чата — это число, например 123456789.');
  const chats = getChats();
  if (chats.some(function (item) { return item.id === id; })) return ui.alert('Этот чат уже среди получателей.');
  let name = '';
  try {
    name = chatName(telegram(token, 'getChat', { chat_id: id }));
    sendText(token, id, '✅ Вас добавили в получатели отчётов по рекламе.\n\n' + helpText());
  } catch (error) {
    return ui.alert(
      'Не получилось написать в этот чат: ' + error.message + '\n\n' +
        'Обычно это значит, что человек ещё не нажимал «Старт» в боте (Telegram не даёт боту писать первым) или chat id неверный. ' +
        'Пусть он откроет бота и нажмёт «Старт», затем повторите.'
    );
  }
  chats.push({ id: id, name: name });
  saveChats(chats);
  chats.forEach(function (item) {
    if (item.id !== id) {
      try {
        sendText(token, item.id, '👤 К отчётам подключён новый получатель: <b>' + escapeHtml(name) + '</b>.\nЕсли это не вы добавили — удалите его в таблице: Бот → Удалить получателя.');
      } catch (error) {
        console.error('Бот: ' + error.message);
      }
    }
  });
  ui.alert('Получатель «' + name + '» добавлен. Ему отправлено приветствие с кнопками отчёта.');
}

function listRecipients() {
  const chats = getChats();
  SpreadsheetApp.getUi().alert(
    chats.length
      ? chats.map(function (item, index) { return index + 1 + '. ' + item.name; }).join('\n')
      : 'Получателей нет. Бот → Подключить бота, затем «Старт» в боте.'
  );
}

function removeRecipient() {
  const ui = SpreadsheetApp.getUi();
  const chats = getChats();
  if (!chats.length) return ui.alert('Получателей нет.');
  const answer = askText('Удалить получателя', 'Номер получателя:\n' + chats.map(function (item, index) { return index + 1 + '. ' + item.name; }).join('\n'));
  const index = Number(answer) - 1;
  if (!answer) return;
  if (!(index >= 0 && index < chats.length)) return ui.alert('Нет получателя с номером ' + answer + '.');
  const removed = chats.splice(index, 1)[0];
  saveChats(chats);
  ui.alert('Получатель «' + removed.name + '» удалён: отчёты ему больше не приходят, бот ему не отвечает.');
}

function askText(title, text) {
  const ui = SpreadsheetApp.getUi();
  const answer = ui.prompt(title, text, ui.ButtonSet.OK_CANCEL);
  return answer.getSelectedButton() === ui.Button.OK ? answer.getResponseText().trim() : '';
}

// Токен бота проверяется запросом getMe. После подключения 30 минут ждём /start из личного чата — он и станет чатом отчётов.
function connectBot() {
  const ui = SpreadsheetApp.getUi();
  const token = askText('Подключить бота', 'Токен бота от @BotFather (вида 123456789:AA...):');
  if (!token) return;
  let me;
  try {
    me = telegram(token, 'getMe', {});
  } catch (error) {
    ui.alert('Telegram не принял токен: ' + error.message);
    return;
  }
  const props = botProps();
  if (props.getProperty('TG_TOKEN') !== token) {
    // Новый бот — у него другие чаты: прежние получатели должны заново нажать «Старт» (по одному через «Добавить получателя»).
    props.deleteProperty('TG_CHAT');
    props.deleteProperty('TG_CHATS');
  }
  props.setProperties({
    TG_TOKEN: token,
    SHEET_ID: SpreadsheetApp.getActive().getId(),
    TG_BIND_UNTIL: String(Date.now() + BIND_MINUTES * 60000)
  });
  let hook = '';
  try {
    hook = setupWebhook(token);
  } catch (error) {
    hook = 'Кнопки в Telegram пока не включены: ' + error.message;
  }
  ui.alert(
    'Бот @' + me.username + ' подключён.\n\n' +
      'Откройте его в Telegram и нажмите «Старт» (или отправьте /start) в течение ' + BIND_MINUTES + ' минут — ' +
      'бот запомнит этот чат и будет присылать отчёты туда.' + (hook ? '\n\n' + hook : '')
  );
}

// Токен кабинета проверяется запросом списка кампаний: нужна категория «Продвижение».
function addCabinet() {
  const ui = SpreadsheetApp.getUi();
  const name = askText('Добавить кабинет', 'Название кабинета (как будет в отчёте):');
  if (!name) return;
  const token = askText('Добавить кабинет', 'Токен API WB для «' + name + '» (категория «Продвижение», можно «только чтение»):');
  if (!token) return;
  try {
    wbFetch(token, ADV_API + '/api/advert/v3/adverts?statuses=9,11&limit=1');
  } catch (error) {
    ui.alert('WB не принял токен: ' + error.message);
    return;
  }
  const list = getCabinets().filter(function (item) {
    return item.name !== name;
  });
  list.push({ name: name, token: token });
  saveCabinets(list);
  ui.alert('Кабинет «' + name + '» добавлен. Кабинетов в отчёте: ' + list.length + '.');
}

function listCabinets() {
  const names = getCabinets().map(function (item, index) {
    return index + 1 + '. ' + item.name;
  });
  SpreadsheetApp.getUi().alert(names.length ? names.join('\n') : 'Кабинетов нет. Бот → Добавить кабинет (токен WB).');
}

function removeCabinet() {
  const ui = SpreadsheetApp.getUi();
  const list = getCabinets();
  if (!list.length) return ui.alert('Кабинетов нет.');
  const name = askText('Удалить кабинет', 'Название кабинета:\n' + list.map(function (item) { return item.name; }).join('\n'));
  if (!name) return;
  const rest = list.filter(function (item) {
    return item.name !== name;
  });
  if (rest.length === list.length) return ui.alert('Кабинет «' + name + '» не найден.');
  saveCabinets(rest);
  ui.alert('Кабинет «' + name + '» удалён из отчёта.');
}

function menuReportYesterday() {
  menuReport('yesterday');
}

function menuReportToday() {
  menuReport('today');
}

function menuReport(mode) {
  const ui = SpreadsheetApp.getUi();
  try {
    sendReports(mode, 'меню таблицы');
    SpreadsheetApp.getActive().toast('Отчёт отправлен в Telegram.');
  } catch (error) {
    ui.alert(error.message);
  }
}

// Ежедневный отчёт за вчера. Google запускает триггер «около» заданного времени (±15 минут).
function enableDaily() {
  removeDailyTriggers();
  ScriptApp.newTrigger('dailyReport').timeBased().everyDays(1).atHour(DAILY_HOUR).nearMinute(0).create();
  SpreadsheetApp.getUi().alert('Ежедневный отчёт за вчера включён: около ' + DAILY_HOUR + ':00 (' + Session.getScriptTimeZone() + ').');
}

function disableDaily() {
  removeDailyTriggers();
  SpreadsheetApp.getUi().alert('Ежедневный отчёт выключен. Отчёт по кнопке в Telegram работает как раньше.');
}

function removeDailyTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === 'dailyReport') ScriptApp.deleteTrigger(trigger);
  });
}

function dailyReport() {
  sendReports('yesterday', 'расписание');
}

function showStatus() {
  const props = botProps();
  const token = props.getProperty('TG_TOKEN');
  const lines = [];
  if (!token) lines.push('Бот: не подключён (Бот → Подключить бота).');
  else {
    let name = '?';
    try {
      name = '@' + telegram(token, 'getMe', {}).username;
    } catch (error) {
      name = 'ошибка: ' + error.message;
    }
    lines.push('Бот: ' + name);
    const chats = getChats();
    lines.push('Получатели: ' + (chats.length ? chats.map(function (item) { return item.name; }).join(', ') : 'нет — нажмите «Старт» в боте после подключения'));
    try {
      const info = telegram(token, 'getWebhookInfo', {});
      lines.push('Кнопки в Telegram: ' + (info.url ? 'включены' : 'выключены'));
      if (info.last_error_message) lines.push('Последняя ошибка Telegram: ' + info.last_error_message);
    } catch (error) {
      lines.push('Кнопки в Telegram: не удалось проверить — ' + error.message);
    }
  }
  const cabinets = getCabinets();
  lines.push('Кабинеты: ' + (cabinets.length ? cabinets.map(function (item) { return item.name; }).join(', ') : 'нет'));
  const daily = ScriptApp.getProjectTriggers().some(function (trigger) {
    return trigger.getHandlerFunction() === 'dailyReport';
  });
  lines.push('Ежедневный отчёт: ' + (daily ? 'включён, около ' + DAILY_HOUR + ':00 (' + Session.getScriptTimeZone() + ')' : 'выключен'));
  const weekly = ScriptApp.getProjectTriggers().some(function (trigger) {
    return trigger.getHandlerFunction() === 'weeklyReport';
  });
  lines.push('Недельный отчёт: ' + (weekly ? 'включён, по понедельникам около ' + DAILY_HOUR + ':00' : 'выключен'));
  SpreadsheetApp.getUi().alert(lines.join('\n'));
}

// Журнал: строка на каждый отправленный отчёт (или ошибку). Строки только дописываются в конец.
function appendLog(row) {
  try {
    const id = botProps().getProperty('SHEET_ID');
    const book = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActive();
    let sheet = book.getSheetByName(BOT_LOG_SHEET);
    if (!sheet) {
      sheet = book.insertSheet(BOT_LOG_SHEET);
      sheet.getRange(1, 1, 1, BOT_LOG_HEADERS.length).setValues([BOT_LOG_HEADERS]).setFontWeight('bold');
      sheet.setFrozenRows(1);
    }
    sheet.appendRow(row);
  } catch (error) {
    console.error('Журнал отчётов: ' + error.message);
  }
}
