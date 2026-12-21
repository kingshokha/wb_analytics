// Столбец «Остаток» в «Карточках»: остатки из отчётов WB по складам WB (FBW) и складам продавца (FBS) — тот же
// запрос /api/prices/stocks, что у колонки «Остаток» в «Ценах» и в корзине карточек. Подключается после js/cards/cards.js.
// Ответ отдаётся и корзине (cardsView.trashStocks), чтобы она не спрашивала остатки ещё раз.
function loadCardStocks(key, done) {
  const x = cardsView.extras;
  x.stocksLoading = true;
  api(`/api/prices/stocks?cabinet=${encodeURIComponent(key)}`)
    .then(
      data => {
        if (x.key !== key) return;
        x.stocks = new Map(Object.entries(data.byNmId || {}).map(([nmId, stock]) => [Number(nmId), stock]));
        x.stocksError = '';
        // Один из двух отчётов не загрузился — числа неполные, причина в подсказке ячейки.
        x.stocksWarning = (data.warnings || []).join('; ');
        if (cardsView.trashStocksKey !== key || !cardsView.trashStocks) {
          cardsView.trashStocksKey = key;
          cardsView.trashStocks = data;
        }
      },
      error => {
        if (x.key === key) x.stocksError = error.message;
      }
    )
    .finally(() => {
      if (x.key === key) x.stocksLoading = false;
      done();
    });
}
// Остаток карточки для сортировки: всего штук на всех складах; пока остатки не загрузились — пусто (в конце списка).
const cardStockTotal = card => (cardsView.extras.stocks ? cardsView.extras.stocks.get(card.nmID)?.total || 0 : null);

function cardStockCell(card) {
  const x = cardsView.extras;
  if (!x.stocks)
    return x.stocksError
      ? `<td class="muted" title="${escapeHtml(`Остатки не загрузились: ${x.stocksError}`)}">—</td>`
      : '<td class="muted" title="Загружается…">…</td>';
  const stock = x.stocks.get(card.nmID),
    warn = x.stocksWarning ? ` title="${escapeHtml(`Остатки неполные: ${x.stocksWarning}`)}"` : '';
  if (!stock?.total) return `<td class="muted"${warn}>0</td>`;
  return `<td${warn}><strong>${fmtNum(stock.total)} шт</strong><small>FBS ${fmtNum(stock.fbs)} · FBW ${fmtNum(stock.fbw)}</small></td>`;
}
