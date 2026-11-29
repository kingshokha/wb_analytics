/**
 * Названия и артикулы продавца для строк листов (цены, реклама, ставки, минус-фразы, остатки, заказы): { nmID: { title, vendorCode } }.
 *
 * Раньше оба прогона каждый час грузили все карточки каждого кабинета: у ИП Шамсиддинов это ~150 страниц, и загрузка из WB
 * занимала 220–310 секунд из 6 минут Google. Теперь — как советует документация WB (POST /content/v2/get/cards/list):
 * сортировка по возрастанию даты изменения (sort.ascending: true), курсор { updatedAt, nmID } последней страницы
 * сохраняется в свойствах скрипта, и в следующий раз запрашиваются только карточки, изменённые после него.
 * Неизменённые карточки берутся с листа «Цены» (там артикул продавца и название каждого товара).
 * Первая загрузка кабинета (курсора ещё нет) или лист «Цены» без строк кабинета — полная загрузка.
 * Лимит WB — 80 запросов в минуту, не чаще одного в 750 мс: пауза между страницами 750 мс.
 * Полная загрузка большого кабинета (300 страниц — до 7 минут) не уложилась бы в прогон: Google оборвал бы его, курсор
 * не сохранился бы, и через час всё началось бы заново. Поэтому у карточек свой предел времени на прогон (CARDS_BUDGET,
 * общий на все кабинеты): что не успело, догружается в следующий прогон с сохранённого курсора.
 */
const CARDS_PAUSE = 750;
const CARDS_BUDGET = 150000;

// notes — заметки кабинета для «Журнала»: ошибка загрузки пишется туда, а уже известные названия всё равно отдаются.
// deadline — до какого момента (мс) можно грузить страницы; одна страница грузится всегда.
function cardsFor(book, cabinet, notes, deadline) {
  const props = PropertiesService.getScriptProperties(), flag = 'cardsCursor:' + cabinet.name;
  let saved = null;
  try { saved = JSON.parse(props.getProperty(flag) || 'null'); } catch (error) { saved = null; }
  const cards = saved ? cardsFromPrices(book, cabinet.name) : {};
  if (!Object.keys(cards).length) saved = null;
  try {
    const result = loadCards(cabinet.token, saved, deadline);
    const count = Object.keys(result.cards).length;
    Object.keys(result.cards).forEach(function (id) { cards[id] = result.cards[id]; });
    if (result.cursor) props.setProperty(flag, JSON.stringify(result.cursor));
    if (!result.complete) notes.push('карточки: загружено ' + count + ', остальные — в следующий прогон (предел времени)');
    else if (!saved) notes.push('карточки: загружены все (' + count + ')');
    else if (count) notes.push('карточки: изменённых ' + count);
  } catch (error) { notes.push('карточки (названия и артикулы продавца) не получены: ' + error.message); }
  return cards;
}

// Артикулы продавца и названия кабинета с листа «Цены»: Кабинет | Артикул WB | Артикул продавца | Название | …
function cardsFromPrices(book, cabinet) {
  const target = book.getSheetByName(SHEET_NAMES.prices), cards = {};
  if (!target || target.getLastRow() < 2) return cards;
  if (target.getRange(1, 1, 1, 4).getValues()[0].join('|') !== PRICE_HEADERS.slice(0, 4).join('|')) return cards;
  target.getRange(2, 1, target.getLastRow() - 1, 4).getValues().forEach(function (row) {
    if (row[0] === cabinet) cards[row[1]] = { title: String(row[3] || ''), vendorCode: String(row[2] || '') };
  });
  return cards;
}

// Карточки, изменённые после курсора from ({ updatedAt, nmID }; без него — все). Возвращает { cards, cursor, complete }:
// курсор последней полученной страницы (или прежний, если новых карточек нет); complete: false — остановились по deadline
// и следующий прогон продолжит с курсора. Без категории «Контент» — ошибка WB.
function loadCards(token, from, deadline) {
  const cardsById = {};
  let last = from ? { updatedAt: from.updatedAt, nmID: from.nmID } : null;
  for (let page = 0; page < 400; page++) {
    if (page && deadline && Date.now() >= deadline) return { cards: cardsById, cursor: last, complete: false };
    if (page) Utilities.sleep(CARDS_PAUSE);
    const cursor = last ? { limit: 100, updatedAt: last.updatedAt, nmID: last.nmID } : { limit: 100 };
    const response = wbFetch(WB_URLS.cards, token, { settings: { sort: { ascending: true }, cursor: cursor, filter: { withPhoto: -1 } } });
    const cards = response.cards || [];
    cards.forEach(function (card) { cardsById[card.nmID] = { title: card.title || '', vendorCode: card.vendorCode || '' }; });
    if (cards.length && response.cursor && response.cursor.nmID) last = { updatedAt: response.cursor.updatedAt, nmID: response.cursor.nmID };
    if (cards.length < 100 || !response.cursor || !response.cursor.nmID) return { cards: cardsById, cursor: last, complete: true };
  }
  return { cards: cardsById, cursor: last, complete: false };
}
