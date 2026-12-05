// --- «Карточки товаров»: корзина WB ---
// Подключается после js/cards/cards.js (renderCards вызывает renderCardTrash, когда открыта вкладка «Корзина»).
// Здесь: перенос выбранных карточек в корзину (кнопка «В корзину» в панели выбранных основного списка), вкладка «Корзина»
// с галочками и остатками, «Обнулить остаток» и «Удалить» для выбранных в корзине.
// Метод WB POST /content/v2/cards/delete/trash (02-items.yaml, «Перенос карточек товаров в корзину»): до 1000 артикулов
// за запрос, 100 запросов в минуту (интервал 600 мс). Карточка получает новый imtID — уходит из склейки; продаётся, пока
// есть остатки; без остатков WB удаляет её через 30 дней в корзине. Вернуть — вкладка «Корзина», «Восстановить».
// Удалить карточку из корзины навсегда через API нельзя: в 02-items.yaml такого метода нет, только в личном кабинете WB.
const CARD_TRASH_BATCH = 1000;
const WB_TRASH_PAGE = 'https://seller.wildberries.ru/new-goods/basket-cards';
// «Перенести в корзину 1 карточку / 3 карточки / 5 карточек» — винительный падеж.
const cardWordAcc = n => (cardWord(n) === 'карточка' ? 'карточку' : cardWord(n));

// --- Перенос в корзину из основного списка ---
function openCardTrash() {
  const cards = cardPicked(cardRows());
  if (!cards.length) return;
  const glued = cards.filter(card => card.groupSize > 1).length,
    shown = cards.slice(0, 12),
    more = cards.length - shown.length;
  openModal(
    `<div class="card-recover-confirm"><h2>Перенести в корзину ${fmtNum(cards.length)} ${cardWordAcc(cards.length)}?</h2>` +
      `<p class="muted">${shown.map(card => escapeHtml(card.vendorCode || card.nmID)).join(', ')}${more ? ` и ещё ${fmtNum(more)}` : ''}</p>` +
      '<p class="muted">Карточка в корзине продаётся, пока есть остатки: чтобы снять товар с продажи, обнулите остатки. ' +
      'Без остатков WB удаляет карточку через 30 дней в корзине. До этого её можно вернуть на вкладке «Корзина».</p>' +
      (glued
        ? `<p class="muted">В склейке ${fmtNum(glued)} из выбранных: в корзине карточка получает новый imtID и уходит из склейки — после восстановления её нужно склеить заново.</p>`
        : '') +
      `<p class="card-tag-note" id="cardTrashNote" role="status"></p><div class="modal-actions"><button type="button" data-modal-close-inline>Отмена</button><button type="button" class="danger" id="cardTrashConfirm">В корзину</button></div></div>`
  );
}

async function runCardTrash(button) {
  const cabinet = state.cabinet,
    nmIds = cardPicked(cardRows()).map(card => card.nmID),
    note = $('#cardTrashNote'),
    moved = [];
  if (!nmIds.length) return closeModal();
  button.disabled = true;
  try {
    for (let i = 0; i < nmIds.length; i += CARD_TRASH_BATCH) {
      if (i) await new Promise(resolve => setTimeout(resolve, 650));
      if (nmIds.length > CARD_TRASH_BATCH) note.textContent = `Отправляем в WB: ${fmtNum(i)} из ${fmtNum(nmIds.length)}…`;
      else button.textContent = 'Отправляем…';
      const batch = nmIds.slice(i, i + CARD_TRASH_BATCH);
      await api('/api/cards/trash', { method: 'POST', body: JSON.stringify({ cabinet, confirm: true, nmIds: batch }) });
      moved.push(...batch);
    }
  } catch (e) {
    button.disabled = false;
    button.textContent = 'В корзину';
    note.textContent = moved.length
      ? `Перенесено ${fmtNum(moved.length)} из ${fmtNum(nmIds.length)}, дальше ошибка: ${e.message}`
      : `Не удалось: ${e.message}`;
    note.classList.add('error');
  } finally {
    if (moved.length && state.cabinet === cabinet) cardTrashMoved(moved);
  }
  if (moved.length === nmIds.length) {
    closeModal();
    toast(`В корзину: ${fmtNum(moved.length)} ${cardWord(moved.length)}`);
  }
}

// Перенесённые карточки сразу пропадают из списка (сервер тоже убрал их из сохранённого списка), корзина перечитывается.
function cardTrashMoved(nmIds) {
  const gone = new Set(nmIds);
  if (cardsView.data?.cards) cardsView.data.cards = cardsView.data.cards.filter(card => !gone.has(card.nmID));
  gone.forEach(nmId => cardsView.selected.delete(nmId));
  loadCardTrash(true, true);
  renderCards();
}

// --- Вкладка «Корзина» ---
// Корзина грузится и в фоне при открытии раздела (quiet) — чтобы на вкладке сразу было число карточек.
async function loadCardTrash(force = false, quiet = false) {
  if (!force && cardsView.trashKey === state.cabinet && cardsView.trash) return quiet ? undefined : renderCards();
  if (quiet && cardsView.trashLoading === state.cabinet) return;
  const cabinet = state.cabinet;
  cardsView.trashKey = cabinet;
  cardsView.trashLoading = cabinet;
  cardsView.trash = null;
  cardsView.trashStocksKey = '';
  if (!quiet) renderCards();
  let trash;
  try {
    trash = await api(`/api/cards/trash?cabinet=${encodeURIComponent(cabinet)}`);
  } catch (e) {
    trash = { error: e.message, cards: [] };
  }
  if (cardsView.trashKey !== cabinet) return;
  cardsView.trash = trash;
  cardsView.trashLoading = '';
  renderCards();
}
// Остатки карточек из корзины — из отчётов остатков WB (FBS и FBW по артикулу, как колонка «Остаток» в «Ценах»): пока
// остаток есть, товар продаётся и из корзины. Запрашиваются, только когда открыта вкладка «Корзина».
function loadCardTrashStocks() {
  const cabinet = state.cabinet;
  if (cardsView.trashStocksKey === cabinet) return;
  cardsView.trashStocksKey = cabinet;
  cardsView.trashStocks = null;
  api(`/api/prices/stocks?cabinet=${encodeURIComponent(cabinet)}`)
    .catch(error => ({ failed: error.message, byNmId: {} }))
    .then(data => {
      if (cardsView.trashStocksKey !== cabinet) return;
      cardsView.trashStocks = data;
      if (cardsView.tab === 'trash') renderCards();
    });
}
// Остаток карточки: null — ещё грузится или отчёт недоступен.
function cardTrashStock(card) {
  const stocks = cardsView.trashStocks;
  return stocks && !stocks.failed ? stocks.byNmId?.[String(card.nmID)] || { total: 0, fbs: 0, fbw: 0 } : null;
}
// Карточки корзины в порядке таблицы: с остатком — сверху (они ещё продаются).
const cardTrashRows = () =>
  [...(cardsView.trash?.cards || [])].sort((a, b) => (cardTrashStock(b)?.total > 0) - (cardTrashStock(a)?.total > 0));
const cardTrashPicked = () => cardTrashRows().filter(card => cardsView.trashSelected.has(card.nmID));

function cardTrashStockCell(card) {
  const stocks = cardsView.trashStocks;
  if (!stocks) return '<td class="muted">Загрузка…</td>';
  if (stocks.failed) return `<td class="muted" title="${escapeHtml(stocks.failed)}">—</td>`;
  const s = cardTrashStock(card);
  return s.total > 0
    ? `<td><strong>${fmtNum(s.total)} шт</strong><small>FBS ${fmtNum(s.fbs)} · FBW ${fmtNum(s.fbw)}</small><small class="card-trash-selling" title="Пока есть остаток, товар продаётся и из корзины. Остаток на складах продавца можно обнулить кнопкой «Обнулить остаток» (отметьте карточку галочкой)">ещё продаётся</small></td>`
    : '<td class="muted">0</td>';
}

// Корзина: карточка продаётся, пока есть остатки; без остатков WB удаляет её через 30 дней.
function renderCardTrash() {
  const trash = cardsView.trash;
  $('#cardsTitle').textContent = 'Корзина';
  loadCardTrashStocks();
  $('#cardsPagination').classList.add('hidden');
  if (!trash) {
    $('#cardsCount').textContent = 'Загрузка корзины…';
    $('#cardsAlt').innerHTML = '';
    $('#emptyCards').classList.add('hidden');
    return;
  }
  const cards = cardTrashRows(),
    known = new Set(cards.map(card => card.nmID)),
    picked = cardsView.trashSelected;
  // Выбор — только среди карточек, которые сейчас в корзине (после восстановления они пропадают).
  [...picked].forEach(nmId => known.has(nmId) || picked.delete(nmId));
  const selling = cards.filter(card => cardTrashStock(card)?.total > 0),
    sellingUnits = selling.reduce((sum, card) => sum + cardTrashStock(card).total, 0);
  $('#cardsCount').textContent = trash.error
    ? `Не удалось загрузить: ${trash.error}`
    : `${fmtNum(cards.length)} карточек · без остатков WB удаляет их через 30 дней в корзине` +
      (selling.length ? ` · с остатком ${fmtNum(selling.length)} (${fmtNum(sellingUnits)} шт) — ещё продаются` : '');
  const all = cards.length > 0 && picked.size === cards.length;
  $('#cardsAlt').innerHTML =
    `<table class="stock-table cards-alt-table" data-no-resize><thead><tr><th><input type="checkbox" class="card-select" id="trashSelectAll"${all ? ' checked' : ''}${cards.length ? '' : ' disabled'} aria-label="Выбрать все карточки в корзине">Товар</th><th>Предмет</th><th>Остаток</th><th>В корзине с</th><th>Удалится</th><th></th></tr></thead><tbody>` +
    cards
      .map(card => {
        const removeAt = card.trashedAt ? new Date(Date.parse(card.trashedAt) + 30 * 86_400_000).toISOString() : '';
        return (
          `<tr><td><div class="card-cell"><input type="checkbox" class="card-select" data-trash-select="${escapeHtml(card.nmID)}"${picked.has(card.nmID) ? ' checked' : ''} aria-label="Выбрать ${escapeHtml(card.vendorCode || card.nmID)}">` +
          `${card.photo ? `<img class="stock-product-photo" src="${escapeHtml(card.photo)}" alt="" loading="lazy">` : '<span class="card-nophoto" title="Нет фото">нет фото</span>'}` +
          `<span><a class="card-title-link" href="${escapeHtml(cardLink(card.nmID))}" target="_blank" rel="noopener noreferrer">${escapeHtml(card.title || card.vendorCode || 'Без названия')}</a><small>${escapeHtml(card.vendorCode || '—')} · <button type="button" class="copy-article" data-copy="${escapeHtml(card.nmID)}" title="Скопировать артикул WB">${escapeHtml(card.nmID)}</button></small></span></div></td>` +
          `<td>${escapeHtml(card.subjectName || '—')}</td>${cardTrashStockCell(card)}<td>${cardDate(card.trashedAt)}</td><td>${removeAt ? `${cardDate(removeAt).slice(0, 8)}<small>${cardTrashStock(card)?.total > 0 ? 'не удалится, пока есть остаток' : 'если нет остатков'}</small>` : '—'}</td>` +
          `<td><button type="button" class="ghost card-recover" data-card-recover="${escapeHtml(card.nmID)}" data-card-name="${escapeHtml(card.vendorCode || card.nmID)}">Восстановить</button></td></tr>`
        );
      })
      .join('') +
    '</tbody></table>';
  const head = $('#trashSelectAll');
  if (head) head.indeterminate = picked.size > 0 && !all;
  $$('#cardsAlt .stock-product-photo').forEach(image => bindPhotoPreview(image));
  $('#emptyCards').classList.toggle('hidden', cards.length > 0 || Boolean(trash.error));
  $('#emptyCardsTitle').textContent = 'Корзина пуста';
  renderCardTrashBar();
}

// Плавающая панель выбранных в корзине — та же, что у основного списка (#cardsSelectBar).
function renderCardTrashBar() {
  const bar = $('#cardsSelectBar'),
    picked = cardTrashPicked();
  bar.classList.toggle('hidden', !picked.length);
  bar.innerHTML = picked.length
    ? `<strong>Выбрано: ${fmtNum(picked.length)}</strong>` +
      '<button type="button" class="primary" id="trashZeroRun" title="Поставить остаток 0 на всех складах продавца — товар перестанет продаваться с них">Обнулить остаток</button>' +
      '<button type="button" class="danger" id="trashDeleteRun" title="Удалить выбранные карточки из корзины навсегда">Удалить</button>' +
      '<button type="button" class="stock-clear" id="trashSelectClear">Сбросить</button>'
    : '';
}

// --- «Обнулить остаток» ---
// Сервер (server/stocks/zero-stocks.js) сам читает текущие остатки выбранных на всех складах продавца и ставит 0 там,
// где они больше нуля. Остаток на складах WB (FBW) через API не обнулить — о нём предупреждаем.
function openCardTrashZero() {
  const cards = cardTrashPicked();
  if (!cards.length) return;
  const stocks = cards.map(cardTrashStock),
    known = stocks.every(Boolean),
    fbs = stocks.reduce((sum, s) => sum + (s?.fbs || 0), 0),
    fbw = stocks.reduce((sum, s) => sum + (s?.fbw || 0), 0),
    withFbw = stocks.filter(s => s?.fbw > 0).length,
    shown = cards.slice(0, 12),
    more = cards.length - shown.length;
  openModal(
    `<div class="card-recover-confirm"><h2>Обнулить остаток у ${fmtNum(cards.length)} ${cardWord(cards.length) === 'карточка' ? 'карточки' : 'карточек'}?</h2>` +
      `<p class="muted">${shown.map(card => escapeHtml(card.vendorCode || card.nmID)).join(', ')}${more ? ` и ещё ${fmtNum(more)}` : ''}</p>` +
      '<p class="muted">На всех ваших складах (FBS, DBS и другие склады продавца) остаток выбранных станет 0 — товар перестанет продаваться с них. ' +
      'Текущий остаток сайт перечитает у WB перед записью. Вернуть остаток можно в «Остатках FBS».</p>' +
      (known
        ? `<p class="muted">По отчёту остатков WB на складах продавца сейчас ${fmtNum(fbs)} шт (отчёт может отставать на несколько минут).</p>`
        : '') +
      (withFbw
        ? `<p class="card-warn">На складах WB (FBW) у ${fmtNum(withFbw)} из выбранных ${fmtNum(fbw)} шт — их через API не обнулить: они продаются, пока их не выкупят или вы не вывезете их со склада WB.</p>`
        : '') +
      `<p class="card-tag-note" id="trashZeroNote" role="status"></p><div class="modal-actions"><button type="button" data-modal-close-inline>Отмена</button><button type="button" class="danger" id="trashZeroConfirm">Обнулить остаток</button></div></div>`
  );
}

async function runCardTrashZero(button) {
  const cabinet = state.cabinet,
    nmIds = cardTrashPicked().map(card => card.nmID),
    note = $('#trashZeroNote');
  if (!nmIds.length) return closeModal();
  button.disabled = true;
  button.textContent = 'Обнуляем…';
  note.classList.remove('error');
  note.textContent = 'Читаем остатки на складах продавца и ставим 0…';
  let result;
  try {
    result = await api('/api/cards/trash/zero-stocks', { method: 'POST', body: JSON.stringify({ cabinet, confirm: true, nmIds }) });
  } catch (e) {
    button.disabled = false;
    button.textContent = 'Обнулить остаток';
    note.textContent = `Не удалось: ${e.message}`;
    note.classList.add('error');
    return;
  }
  if (state.cabinet !== cabinet) return closeModal();
  // Остаток на складах продавца — как его прочитал сервер после записи; FBW — прежний из отчёта.
  const stocks = cardsView.trashStocks;
  if (stocks && !stocks.failed)
    for (const [nmId, item] of Object.entries(result.byNmId || {})) {
      const row = (stocks.byNmId[nmId] ||= { fbs: 0, fbw: 0, total: 0 });
      row.fbs = item.remaining;
      row.total = row.fbw + row.fbs;
    }
  cardsView.trashSelected.clear();
  renderCards();
  const message = result.positions
    ? `Остаток обнулён: ${fmtNum(result.units)} шт, ${fmtNum(result.positions)} поз. на складах продавца`
    : 'На складах продавца у выбранных остатка уже нет';
  if (result.warnings?.length) {
    button.textContent = 'Готово';
    note.textContent = `${message}. ${result.warnings.join('; ')}`;
    note.classList.add('error');
    return;
  }
  closeModal();
  toast(message);
}

// --- «Удалить» ---
// Метода API для удаления из корзины у WB нет: окно копирует артикулы WB выбранных и открывает корзину в личном кабинете,
// где их можно отметить и удалить. Сам WB удаляет карточку через 30 дней в корзине, если у неё нет остатков.
function openCardTrashDelete() {
  const cards = cardTrashPicked();
  if (!cards.length) return;
  const selling = cards.filter(card => cardTrashStock(card)?.total > 0).length,
    shown = cards.slice(0, 12),
    more = cards.length - shown.length;
  openModal(
    `<div class="card-recover-confirm"><h2>Удалить ${fmtNum(cards.length)} ${cardWordAcc(cards.length)} навсегда?</h2>` +
      `<p class="muted">${shown.map(card => escapeHtml(card.vendorCode || card.nmID)).join(', ')}${more ? ` и ещё ${fmtNum(more)}` : ''}</p>` +
      '<p class="muted">В API Wildberries нет метода удаления карточек из корзины — удалить их навсегда можно только в личном кабинете WB. ' +
      'Кнопка ниже скопирует артикулы WB выбранных (по одному в строке) и откроет корзину карточек в кабинете: найдите их там, отметьте и нажмите «Удалить».</p>' +
      '<p class="muted">Без остатков WB сам удаляет карточку через 30 дней в корзине.</p>' +
      (selling
        ? `<p class="card-warn">У ${fmtNum(selling)} из выбранных ещё есть остаток — товар продаётся. Обнулите его кнопкой «Обнулить остаток».</p>`
        : '') +
      `<p class="card-tag-note" id="trashDeleteNote" role="status"></p><div class="modal-actions"><button type="button" data-modal-close-inline>Отмена</button><button type="button" class="danger" id="trashDeleteConfirm">Скопировать артикулы и открыть WB</button></div></div>`
  );
}

async function runCardTrashDelete() {
  const nmIds = cardTrashPicked().map(card => card.nmID),
    note = $('#trashDeleteNote');
  // Вкладка открывается сразу по клику — иначе браузер может принять её за всплывающее окно.
  window.open(WB_TRASH_PAGE, '_blank', 'noopener');
  try {
    await navigator.clipboard.writeText(nmIds.join('\n'));
    note.textContent = `Скопировано артикулов: ${fmtNum(nmIds.length)}. Корзина WB открыта в новой вкладке.`;
  } catch {
    note.textContent = `Не удалось скопировать — артикулы: ${nmIds.join(', ')}`;
    note.classList.add('error');
  }
}

document.addEventListener('click', event => {
  if (event.target.closest('#cardTrashRun')) return openCardTrash();
  const confirm = event.target.closest('#cardTrashConfirm');
  if (confirm && !confirm.disabled) return runCardTrash(confirm);
  if (event.target.closest('#trashZeroRun')) return openCardTrashZero();
  const zero = event.target.closest('#trashZeroConfirm');
  if (zero && !zero.disabled) return runCardTrashZero(zero);
  if (event.target.closest('#trashDeleteRun')) return openCardTrashDelete();
  if (event.target.closest('#trashDeleteConfirm')) return runCardTrashDelete();
  if (event.target.closest('#trashSelectClear')) {
    cardsView.trashSelected.clear();
    renderCards();
    return;
  }
  // Shift+клик по галочке отмечает (или снимает) все карточки между ней и прошлой нажатой — выбор в обработчике change.
  if (event.target.closest('[data-trash-select]')) cardsView.trashShift = event.shiftKey;
});
document.addEventListener('change', event => {
  const one = event.target.closest('[data-trash-select]');
  if (one) {
    const v = cardsView,
      nmId = Number(one.dataset.trashSelect),
      rows = cardTrashRows(),
      from = rows.findIndex(card => card.nmID === v.trashLast),
      to = rows.findIndex(card => card.nmID === nmId);
    const range = v.trashShift && from >= 0 && to >= 0 ? rows.slice(Math.min(from, to), Math.max(from, to) + 1) : [{ nmID: nmId }];
    range.forEach(card => (one.checked ? v.trashSelected.add(card.nmID) : v.trashSelected.delete(card.nmID)));
    v.trashLast = nmId;
    v.trashShift = false;
    renderCards();
    return;
  }
  if (event.target.id === 'trashSelectAll') {
    cardTrashRows().forEach(card =>
      event.target.checked ? cardsView.trashSelected.add(card.nmID) : cardsView.trashSelected.delete(card.nmID)
    );
    renderCards();
  }
});
