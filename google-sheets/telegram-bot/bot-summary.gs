// --- Телеграм-бот WB: итоги дня в самом начале дневного отчёта — суммы заказов и выкупов и чистая прибыль ---
// Числа собираются по ходу отчёта в объект top (новых запросов к WB нет):
// - заказы — bot-categories.gs, по той же «Ленте заказов», что и «Заказы по категориям»: все заказы дня, включая
//   отменённые (так их считает WB), сумма — sellerPrice (цена со скидкой продавца). В отчёте за сегодня предыдущий день —
//   до того же времени, что и сейчас;
// - выкупы — bot-profit.gs, по продажам статистики (те же, что для прибыли): продажи S… дня, сумма — priceWithDisc;
//   возвраты в сумму не входят (они — в «Чистой прибыли»);
// - прибыль по заказам и по выкупам — те же числа, что в разделе «Чистая прибыль» (только товары с закупкой).
// Выкупы и прибыль — только в отчёте за вчера: продажи грузятся только для него.
//
// top: { orders: { sum, count, beforeSum } | { error }, buyouts: { sum, count, beforeSum } | { error },
//        profitOrders: число | null, profitBuyouts: число | null, profitError: текст }.

function summarySection(top, day, mode) {
  const compare = mode === 'today' ? 'к вчера на это же время' : 'к ' + dayLabel(addDays(day, -1));
  const lines = ['🧾 <b>Итоги</b> (сравнение ' + compare + '):'];
  lines.push(sumChangeLine('📦 Заказы', top.orders));
  if (mode !== 'today') {
    lines.push(profitLine('💰 Прибыль по заказам', top.profitOrders, top.profitError, 'заказов товаров с закупкой не было'));
    lines.push(sumChangeLine('🛍 Выкупы', top.buyouts));
    lines.push(profitLine('💰 Прибыль по выкупам', top.profitBuyouts, top.profitError, 'выкупов товаров с закупкой не было'));
  }
  return lines.join('\n');
}

// «📦 Заказы: 466 398 ₽, 62 шт. (🟢⬆️ было 195 725 ₽, +138%)»
function sumChangeLine(label, data) {
  if (!data) return label + ': нет данных';
  if (data.error) return label + ': ' + escapeHtml(data.error);
  let change = 'без изменений';
  let icon = '⚪️';
  if (Math.round(data.sum) !== Math.round(data.beforeSum)) {
    icon = data.sum > data.beforeSum ? '🟢⬆️' : '🔴⬇️';
    const diff = data.sum - data.beforeSum;
    change = 'было ' + rub(data.beforeSum) + (data.beforeSum ? ', ' + (diff > 0 ? '+' : '−') + Math.round((Math.abs(diff) / data.beforeSum) * 100) + '%' : '');
  }
  return label + ': <b>' + rub(data.sum) + '</b>, ' + num(data.count) + ' шт. (' + icon + ' ' + change + ')';
}

function profitLine(label, value, error, empty) {
  if (value != null) return label + ': <b>' + signedRub(value) + '</b>';
  return label + ': ' + (error ? 'не посчитана — ' + escapeHtml(error) : empty);
}

// Сумма и число позиций: sum — по полю цены.
function sumOf(items, price) {
  return {
    sum: items.reduce(function (total, item) {
      return total + price(item);
    }, 0),
    count: items.length
  };
}
