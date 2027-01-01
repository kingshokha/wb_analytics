// --- «Задать цену и скидку» для выбранных товаров: цена до скидки, скидка или сразу окончательная цена ---
// Поля связаны: ввели скидку — окно считает окончательную цену; ввели окончательную цену — подбирает скидку и немного
// сдвигает цену до скидки, чтобы окончательная вышла ровно. Цену до скидки можно не указывать, если указана
// окончательная: у каждого товара за основу берётся его текущая цена, и скидка у каждого своя.
// Расчёт (bulkPricePlan и ниже) не зависит от страницы — его проверяет test/price-bulk.test.js.
// Подключается после js/prices/prices.js (selectedPriceRows, BULK_PRICE_SHOWN) и js/prices/price-product.js (priceChange).

// Значение столбца, если оно одно у всех товаров, иначе null.
const commonPriceValue = (rows, key) => (rows.length && rows.every(row => row[key] === rows[0][key]) ? rows[0][key] : null);
// Чем заполнить окно: цена одна у всех выбранных — она и их скидка. Скидки разные — поле скидки пустое: с нулём по
// умолчанию отправка той же цены молча сняла бы скидки. Цены разные — цена пустая, скидка 0.
function bulkPriceDefaults(rows) {
  const price = commonPriceValue(rows, 'price');
  return price > 0 ? { price, discount: commonPriceValue(rows, 'discount') ?? '' } : { price: '', discount: 0 };
}
const priceWithDiscount = (price, discount) => Math.round((price * (100 - discount)) / 100);
// Цена до скидки и скидка, с которыми выходит окончательная цена final (целые рубли). WB принимает цену целым числом
// рублей и скидку целыми процентами, поэтому одной скидкой ровная цена почти никогда не получается — цена до скидки
// подбирается рядом с base. Копейки сверх final — меньше 50, чтобы рубли совпадали при любом округлении. Вариант совсем
// без копеек берётся, если ради него цену до скидки надо сдвинуть не больше чем на 5%.
function priceForFinal(base, final) {
  let nearest = null,
    exact = null;
  for (let share = 1; share <= 100; share++) {
    const price = Math.ceil((final * 100) / share),
      kopecks = price * share - final * 100;
    if (kopecks >= 50) continue;
    const option = { price, discount: 100 - share, shift: Math.abs(price - base) };
    if (!nearest || option.shift < nearest.shift) nearest = option;
    if (!kopecks && (!exact || option.shift < exact.shift)) exact = option;
  }
  const { price, discount } = exact && exact.shift <= base * 0.05 ? exact : nearest;
  return { price, discount };
}
// Что отправить по каждому товару. fields — тексты полей { price, discount, final }, mode — что ввели последним:
// 'discount' или 'final'. Ответ: items — товары с новой ценой; hint — чего не хватает; error — что введено неверно.
function bulkPricePlan(rows, fields, mode) {
  const plan = { items: [], hint: '', error: '' };
  const price = Number(fields.price),
    discount = Number(fields.discount),
    final = Number(fields.final);
  if (fields.price !== '' && !(price > 0)) return { ...plan, error: 'Цена — больше 0' };
  if (mode === 'final') {
    if (fields.final === '') return { ...plan, hint: 'Введите окончательную цену или скидку.' };
    if (!Number.isInteger(final) || final < 1) return { ...plan, error: 'Окончательная цена — целое число рублей больше 0' };
  } else {
    if (fields.price === '') return { ...plan, hint: 'Введите цену до скидки или сразу окончательную цену — скидка подберётся сама.' };
    if (fields.discount === '') {
      const differ = commonPriceValue(rows, 'discount') === null;
      return {
        ...plan,
        hint: `${differ ? 'Скидки у выбранных товаров разные. ' : ''}Введите скидку — она станет общей для всех (0 — без скидки) — или окончательную цену.`
      };
    }
    if (!Number.isInteger(discount) || discount < 0 || discount > 99) return { ...plan, error: 'Скидка — целое число от 0 до 99%' };
  }
  plan.items = rows.map(row => {
    const base = fields.price === '' ? row.price : price,
      value = mode === 'final' ? priceForFinal(base, final) : { price, discount };
    return { row, ...value, discounted: priceWithDiscount(value.price, value.discount) };
  });
  return plan;
}

// Состояние открытого окна: что ввели последним, цена до скидки, от которой идёт подбор, и план, который сейчас показан, —
// он и уходит в WB. base хранится отдельно от поля: в поле попадает уже подобранная цена, и без base она уползала бы
// с каждой введённой цифрой.
const bulkPrice = { mode: 'discount', base: '', plan: null };
// Остальные поля показывают посчитанное, если оно одно у всех товаров. Цену до скидки не трогаем, пока её вводят.
function syncBulkPriceFields(plan) {
  const final = bulkPrice.mode === 'final',
    priceInput = $('#newPriceInput'),
    discountInput = $('#newDiscountInput');
  if (final) {
    const discount = commonPriceValue(plan.items, 'discount');
    discountInput.value = discount ?? '';
    discountInput.placeholder = plan.items.length && discount === null ? 'своя у каждого товара' : '';
    if (document.activeElement !== priceInput)
      priceInput.value = bulkPrice.base && (commonPriceValue(plan.items, 'price') ?? bulkPrice.base);
  } else {
    $('#newFinalPriceInput').value = commonPriceValue(plan.items, 'discounted') ?? '';
    discountInput.placeholder = '';
  }
  priceInput.placeholder = final ? 'своя у каждого товара' : '';
}
function bulkPriceTotal(plan) {
  const prices = plan.items.map(item => item.discounted),
    min = prices.reduce((a, b) => Math.min(a, b)),
    max = prices.reduce((a, b) => Math.max(a, b));
  return `<p class="bulk-price-total">Окончательная цена со скидкой: <strong>${min === max ? fmtRub(min) : `${fmtRub(min)} — ${fmtRub(max)}`}</strong></p>`;
}
function bulkPriceLine({ row, price, discount, discounted }) {
  const base = price === row.price ? '' : `до скидки ${fmtRub(row.price)} → ${fmtRub(price)} · `;
  return (
    `<div><span>${escapeHtml(row.name)}<small>${escapeHtml(row.vendorCode || '—')} · ${escapeHtml(row.nmId)}</small></span>` +
    `<span>${fmtRub(row.discountedPrice)} → <strong>${fmtRub(discounted)}</strong> ${priceChange(discounted, row.discountedPrice)}` +
    `<small>${base}скидка ${fmtPercent(row.discount)} → ${fmtPercent(discount)}</small></span></div>`
  );
}
// Итог: окончательная цена и по каждому товару «сейчас → станет».
function renderBulkPricePreview() {
  const box = $('#bulkPricePreview');
  const plan = bulkPricePlan(
    selectedPriceRows(),
    { price: bulkPrice.base, discount: $('#newDiscountInput').value, final: $('#newFinalPriceInput').value },
    bulkPrice.mode
  );
  bulkPrice.plan = plan;
  syncBulkPriceFields(plan);
  $('#confirmSetPrices').disabled = !plan.items.length;
  if (plan.error) return (box.innerHTML = `<p class="price-down">${plan.error}</p>`);
  if (plan.hint) return (box.innerHTML = `<p class="price-product-note">${plan.hint}</p>`);
  if (!plan.items.length) return (box.innerHTML = '');
  const drops = plan.items.filter(
    ({ row, discounted }) => row.discountedPrice && (row.discountedPrice - discounted) / row.discountedPrice >= 0.3
  ).length;
  const rest = plan.items.length - BULK_PRICE_SHOWN;
  box.innerHTML =
    bulkPriceTotal(plan) +
    (drops
      ? `<p class="price-down">У ${fmtNum(drops)} товаров цена со скидкой падает на 30% и больше — проверьте, нет ли опечатки.</p>`
      : '') +
    `<div class="bulk-price-list">${plan.items.slice(0, BULK_PRICE_SHOWN).map(bulkPriceLine).join('')}` +
    `${rest > 0 ? `<p class="price-product-note">И ещё ${fmtNum(rest)} товаров.</p>` : ''}</div>`;
}
function openSetPrices() {
  if (state.demo) return toast('В демо-режиме изменение цен отключено');
  const defaults = bulkPriceDefaults(selectedPriceRows());
  bulkPrice.mode = 'discount';
  bulkPrice.base = String(defaults.price);
  openModal(
    `<p class="eyebrow">Массовое изменение</p><h2>Задать цену и скидку</h2>` +
      `<label class="stock-modal-label">Цена до скидки, ₽<input id="newPriceInput" type="number" min="1" step="1" value="${defaults.price}"></label>` +
      `<div class="price-edit"><label class="stock-modal-label">Скидка продавца, %<input id="newDiscountInput" type="number" min="0" max="99" step="1" value="${defaults.discount}"></label>` +
      `<label class="stock-modal-label">Окончательная цена, ₽<input id="newFinalPriceInput" type="number" min="1" step="1"></label></div>` +
      `<div id="bulkPricePreview"></div><button class="primary" id="confirmSetPrices">Отправить в WB</button>`
  );
  const priceInput = $('#newPriceInput');
  priceInput.oninput = () => {
    bulkPrice.base = priceInput.value;
    renderBulkPricePreview();
  };
  // Закончили вводить цену до скидки — в поле встаёт подобранная, та, что уйдёт в WB.
  priceInput.onblur = () => syncBulkPriceFields(bulkPrice.plan);
  $('#newDiscountInput').oninput = () => {
    bulkPrice.mode = 'discount';
    bulkPrice.base = priceInput.value;
    renderBulkPricePreview();
  };
  $('#newFinalPriceInput').oninput = () => {
    bulkPrice.mode = 'final';
    renderBulkPricePreview();
  };
  renderBulkPricePreview();
  $('#confirmSetPrices').onclick = sendBulkPrices;
}
async function sendBulkPrices() {
  const { plan } = bulkPrice,
    button = $('#confirmSetPrices');
  if (!plan?.items.length) return;
  const items = plan.items.map(({ row, price, discount }) => ({
    nmId: row.nmId,
    price,
    discount,
    editableSizePrice: row.editableSizePrice,
    sizeItems: row.sizeItems
  }));
  button.disabled = true;
  try {
    await api('/api/prices/update', { method: 'POST', body: JSON.stringify({ cabinet: state.cabinet, items, confirm: true }) });
    closeModal();
    toast('Загрузка цен создана в WB');
    await loadPrices(true);
  } catch (e) {
    button.disabled = false;
    toast(e.message);
  }
}
if (typeof module !== 'undefined') module.exports = { bulkPriceDefaults, priceForFinal, bulkPricePlan };
