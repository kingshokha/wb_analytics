/**
 * Лист «Цены» — отдельный запуск, со своими 6 минутами Google.
 *
 * Раньше цены писались внутри общего обновления (refreshAll) после заказов и остатков. Загрузка из WB по всем кабинетам
 * съедала большую часть 6 минут, и шагу «цены» (ему нужен запас 2 минуты) времени не хватало каждый час: с 28.11.2026
 * цены не записывались совсем, хотя реклама и остатки обновлялись. Теперь refreshAll в конце ставит разовый запуск
 * refreshPrices через минуту — цены обновляются тоже раз в час, сразу после остального, и не мешают остаткам и рекламе.
 */
const PRICES_DELAY = 60000;
// Занято другим обновлением (например, «Обновить сейчас») — пробуем снова через 5 минут.
const PRICES_RETRY_DELAY = 300000;

// Разовый запуск refreshPrices через delay мс. Старые разовые запуски убираются: у Google лимит 20 триггеров на скрипт,
// и отработавший разовый триггер остаётся в списке, пока его не удалят.
function schedulePrices(delay) {
  removePriceTriggers();
  ScriptApp.newTrigger('refreshPrices').timeBased().after(delay || PRICES_DELAY).create();
}
function removePriceTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) { if (trigger.getHandlerFunction() === 'refreshPrices') ScriptApp.deleteTrigger(trigger); });
}

function refreshPrices() {
  removePriceTriggers();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) { schedulePrices(PRICES_RETRY_DELAY); notify('Сейчас идёт другое обновление — цены обновятся через 5 минут'); return; }
  try {
    const cabinets = getCabinets();
    if (!cabinets.length) { notify('Сначала добавьте кабинет: WB → Добавить кабинет (токен)'); return; }
    notify('Обновляю цены… (обычно около минуты)');
    const book = SpreadsheetApp.getActive(), now = new Date(), started = Date.now();
    const priceRows = [], failedPrices = {}, logRows = [];
    cabinets.forEach(function (cabinet) {
      const notes = [];
      // Карточки — только ради названий; без них цены всё равно пишутся (название пустое).
      const cards = cardsFor(book, cabinet, notes, started + CARDS_BUDGET);
      try {
        const goods = loadPrices(cabinet.token);
        goods.forEach(function (good) { priceRows.push(priceRow(cabinet.name, good, cards, now)); });
        notes.unshift('цены: ' + goods.length + ' товаров');
      } catch (error) { failedPrices[cabinet.name] = true; notes.unshift('цены: ошибка — ' + error.message); }
      logRows.push([now, cabinet.name, notes.join('; ')]);
    });
    const loaded = Math.round((Date.now() - started) / 1000), history = [];
    priceRows.sort(function (a, b) { return String(a[0]).localeCompare(b[0]) || String(a[2]).localeCompare(b[2]) || a[1] - b[1]; });
    const at = Date.now();
    let result;
    try {
      writeWithHistory(book, history, now, { name: SHEET_NAMES.prices, headers: PRICE_HEADERS, rows: priceRows, failed: failedPrices, tracked: PRICE_TRACKED, section: 'Цены',
        title: function (row) { return [row[2], row[3]].filter(String).join(' · '); }, summary: function (row) { return row[6]; },
        formats: { 5: '#,##0', 6: '0', 7: '#,##0', 8: '0', 9: '#,##0', 11: DATE_FORMAT } });
      result = 'запись ' + Math.round((Date.now() - at) / 1000) + ' с; изменений цен ' + history.length;
    } catch (error) { result = 'лист «Цены»: ошибка записи — ' + error.message; }
    logRows.push([now, '—', 'цены — время: загрузка из WB ' + loaded + ' с, ' + result + ', всего ' + Math.round((Date.now() - started) / 1000) + ' с']);
    prependRows(sheet(book, SHEET_NAMES.log), LOG_HEADERS, logRows, { 1: DATE_FORMAT });
    notify('Цены обновлены: товаров ' + priceRows.length + ', изменений ' + history.length);
  } finally { lock.releaseLock(); }
}
