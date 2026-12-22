// --- Телеграм-бот WB: тестовый график «Заказы и выкупы по дням за 14 дней» картинкой ---
// Пока только тест: запускается служебным входом (bot-admin.gs, do=chart[&cabinet=<название>][&chat=<id получателя>]) и
// уходит всем получателям или одному (chat — id из do=chats).
// В дневной отчёт не входит.
// Данные — те же, что в итогах отчёта (bot-summary.gs), только за 14 дней до вчерашнего включительно (дни по Москве):
// - заказы — «Лента заказов» (loadOrderFeed, bot-categories.gs): все заказы дня, включая отменённые, сумма — sellerPrice;
//   лента берётся с начала первого дня: период у WB — по времени текущего статуса, а он не раньше оформления;
// - выкупы — продажи статистики (loadSales, bot-profit.gs): продажи S… дня, сумма — priceWithDisc (как saleItem).
// Картинка — встроенная служба Apps Script Charts (столбчатый график → PNG), данные не уходят к сторонним сервисам.
// Telegram: POST https://api.telegram.org/bot<токен>/sendPhoto, multipart: chat_id, photo (файл), caption (до 1024
// символов), parse_mode.

const CHART_DAYS = 14;
const CHART_COLORS = ['#3366cc', '#e8833a']; // заказы — синий, выкупы — оранжевый: различимы и при нарушениях цветовосприятия

// Отправить тестовый график всем получателям или одному (chatId — id из списка получателей): по всем кабинетам или только
// по одному (name — как в списке кабинетов).
function sendDailyChart(name, chatId) {
  const token = botProps().getProperty('TG_TOKEN');
  const chats = getChats().filter(function (chat) {
    return !chatId || String(chat.id) === String(chatId);
  });
  if (!token) throw new Error('Бот не подключён: Бот → Подключить бота.');
  if (!chats.length) throw new Error(chatId ? 'нет получателя ' + chatId : 'Нет получателей.');
  const cabinets = getCabinets().filter(function (cabinet) {
    return !name || cabinet.name === name;
  });
  if (!cabinets.length) throw new Error(name ? 'нет кабинета «' + name + '»' : 'нет кабинетов');
  const day = addDays(moscowDate(), -1);
  const result = [];
  cabinets.forEach(function (cabinet) {
    const days = chartDays(cabinet, day);
    const image = chartImage(cabinet, days);
    const caption = chartCaption(cabinet, days);
    chats.forEach(function (chat) {
      sendPhoto(token, chat.id, image, caption);
    });
    result.push(cabinet.name + ': ' + days.length + ' дн.');
  });
  return result;
}

// [{ day, orders, ordersCount, buyouts, buyoutsCount }] с первого дня по day включительно.
function chartDays(cabinet, day) {
  const first = addDays(day, -(CHART_DAYS - 1));
  const feed = loadOrderFeed(cabinet.token, first);
  const sales = loadSales(cabinet.token, first);
  const days = [];
  for (let i = 0; i < CHART_DAYS; i++) {
    const date = addDays(first, i);
    const orders = sumOf(feedOfDay(feed, date), function (order) {
      return Math.abs(Number(order.sellerPrice) || 0);
    });
    const buyouts = sumOf(
      sales.filter(function (sale) {
        return isSale(sale) && String(sale.date || '').slice(0, 10) === date;
      }),
      function (sale) {
        return saleItem({ subjects: {} }, sale).price;
      }
    );
    days.push({ day: date, orders: orders.sum, ordersCount: orders.count, buyouts: buyouts.sum, buyoutsCount: buyouts.count });
  }
  return days;
}

// Столбцы «Заказы» и «Выкупы» по дням, одна шкала в рублях. Подпись дня — «08.12 пн».
function chartImage(cabinet, days) {
  const table = Charts.newDataTable()
    .addColumn(Charts.ColumnType.STRING, 'День')
    .addColumn(Charts.ColumnType.NUMBER, 'Заказы, ₽')
    .addColumn(Charts.ColumnType.NUMBER, 'Выкупы, ₽');
  days.forEach(function (item) {
    table.addRow([dayLabel(item.day).replace(',', ''), Math.round(item.orders), Math.round(item.buyouts)]);
  });
  return Charts.newColumnChart()
    .setDataTable(table.build())
    .setTitle(cabinet.name + ' — заказы и выкупы по дням, ₽')
    .setColors(CHART_COLORS)
    .setLegendPosition(Charts.Position.TOP)
    .setDimensions(1200, 700)
    .setOption('backgroundColor', '#ffffff')
    // Область столбцов — на всю картинку: слева место под суммы, сверху под заголовок и легенду, снизу под даты.
    // Шрифт крупнее обычного: Telegram показывает картинку уменьшенной под экран телефона.
    .setOption('chartArea.left', 110)
    .setOption('chartArea.top', 90)
    .setOption('chartArea.width', 1065)
    .setOption('chartArea.height', 540)
    .setOption('fontSize', 18)
    .setOption('titleTextStyle.fontSize', 22)
    .setOption('vAxis.format', '#,###')
    .setOption('vAxis.minValue', 0)
    .setOption('bar.groupWidth', '75%')
    .build()
    .getAs('image/png')
    .setName('chart.png');
}

// Подпись: итог за 14 дней и вчерашний день.
function chartCaption(cabinet, days) {
  const total = days.reduce(
    function (sum, item) {
      sum.orders += item.orders;
      sum.ordersCount += item.ordersCount;
      sum.buyouts += item.buyouts;
      sum.buyoutsCount += item.buyoutsCount;
      return sum;
    },
    { orders: 0, ordersCount: 0, buyouts: 0, buyoutsCount: 0 }
  );
  const last = days[days.length - 1];
  return (
    '📊 <b>' + escapeHtml(cabinet.name) + '</b> — заказы и выкупы с ' + dayLabel(days[0].day) + ' по ' + dayLabel(last.day) + ' (тест)\n' +
    'За 14 дней: заказы ' + rub(total.orders) + ', ' + num(total.ordersCount) + ' шт. · выкупы ' + rub(total.buyouts) + ', ' + num(total.buyoutsCount) + ' шт.\n' +
    'Вчера: заказы ' + rub(last.orders) + ', ' + num(last.ordersCount) + ' шт. · выкупы ' + rub(last.buyouts) + ', ' + num(last.buyoutsCount) + ' шт.\n' +
    '<i>Заказы — все, включая отменённые; выкупы — без возвратов.</i>'
  );
}

// Картинка с подписью. Файл — только multipart (не JSON), поэтому не через telegram().
function sendPhoto(token, chat, image, caption) {
  const response = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendPhoto', {
    method: 'post',
    payload: { chat_id: String(chat), photo: image, caption: caption, parse_mode: 'HTML' },
    muteHttpExceptions: true
  });
  let data = null;
  try {
    data = JSON.parse(response.getContentText());
  } catch (error) {
    data = null;
  }
  if (!data || !data.ok) throw new Error('Telegram sendPhoto: ' + ((data && data.description) || 'HTTP ' + response.getResponseCode()));
  return data.result;
}
