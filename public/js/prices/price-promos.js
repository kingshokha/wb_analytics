// --- «Цены и скидки»: цены для участия в акциях WB (столбец «Цена для акций») ---
// Открытый API WB цен для автоакций не отдаёт, поэтому их забирает расширение «WB Pulse: цены для акций» (extension/):
// оно открывает в фоне страницу цен кабинета продавца WB, выгружает товары с акциями и закрывает вкладку.
// Сайт просит расширение сообщением на странице { source: 'wb-promos', type: 'REQUEST' }; мост расширения сразу отвечает
// ACK — нет ответа за 2 секунды, значит расширения нет (плашка «Установите расширение»). Выгрузка — не чаще раза
// в 10 минут (решает расширение), «Обновить акции» — сразу. Перед сохранением проверяется, что это товары выбранного
// на сайте кабинета (больше половины артикулов совпадает): в кабинете WB мог быть открыт другой магазин.
// Последняя выгрузка кабинета хранится на сервере (/api/promos) и показывается сразу при открытии раздела.
// «Применить цену» в окне акции открывает обычное окно цены товара с подставленной ценой — дальше как всегда:
// проверка, подтверждение и только потом отправка в WB.
const PROMO_ACK_MS = 2000;
const PROMO_RESULT_MS = 6 * 60_000;
const promosView = { cabinet: '', byNmId: new Map(), fetchedAt: null, supplier: null, tone: '', text: '', busy: false };
const promoRub = value => `${fmtNum(Math.round(value))} ₽`;

function askPromoExtension(force) {
  const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return new Promise(resolve => {
    let acked = false;
    const done = result => {
      clearTimeout(ackTimer);
      clearTimeout(resultTimer);
      window.removeEventListener('message', listen);
      resolve(result);
    };
    const listen = event => {
      const message = event.data;
      if (event.source !== window || event.origin !== location.origin) return;
      if (!message || message.source !== 'wb-promos' || message.requestId !== requestId) return;
      if (message.type === 'ACK') acked = true;
      if (message.type === 'RESULT' || message.type === 'ERROR') done(message);
    };
    const ackTimer = setTimeout(() => !acked && done({ type: 'NO_EXTENSION' }), PROMO_ACK_MS);
    const resultTimer = setTimeout(() => done({ type: 'ERROR', error: 'Расширение не прислало данные за 6 минут' }), PROMO_RESULT_MS);
    window.addEventListener('message', listen);
    window.postMessage({ source: 'wb-promos', type: 'REQUEST', requestId, force: Boolean(force) }, location.origin);
  });
}

// Выгрузка кабинета → по артикулу WB; статусы «участвует / насколько снизить» — по текущей цене строки на сайте.
function applyPromoData(data) {
  promosView.byNmId = new Map((data?.goods || []).map(good => [String(good.nmId), good]));
  promosView.fetchedAt = data?.fetchedAt || null;
  promosView.supplier = data?.supplier || null;
  mergePricePromos();
}
function mergePricePromos() {
  for (const row of state.prices?.rows || []) {
    const good = promosView.cabinet === state.cabinet ? promosView.byNmId.get(String(row.nmId)) : null;
    const current = row.discountedPrice || good?.discountedPrice;
    row.promos = good ? good.promotions.map(promo => ({ ...promo, ...WbPromos.promoStatus(current, promo.planPrice) })) : null;
    row.promo = row.promos ? WbPromos.promoSummary({ promotions: row.promos }) : null;
    row.promoPlan = row.promo?.maxPlan ?? undefined;
  }
}
function setPromoStatus(tone, text) {
  promosView.tone = tone;
  promosView.text = text;
  renderPricePromosBar();
}

async function loadPricePromos(force = false) {
  const cabinet = state.cabinet;
  if (state.demo || cabinet === 'demo') return setPromoStatus('', 'Цены для акций — только у кабинета с токеном WB.');
  if (promosView.cabinet !== cabinet) {
    promosView.cabinet = cabinet;
    applyPromoData(null);
    try {
      const saved = await api(`/api/promos?cabinet=${encodeURIComponent(cabinet)}`);
      if (state.cabinet !== cabinet) return;
      applyPromoData(saved);
      if (state.activePage === 'prices') renderPrices();
    } catch {
      /* сохранённой выгрузки нет — ждём расширение */
    }
  }
  if (promosView.busy) return;
  promosView.busy = true;
  setPromoStatus('busy', 'Загружаем цены для акций из кабинета WB…');
  const answer = await askPromoExtension(force);
  promosView.busy = false;
  if (state.cabinet !== cabinet) return;
  if (answer.type === 'NO_EXTENSION') return setPromoStatus('install', '');
  if (answer.type === 'ERROR')
    return setPromoStatus(answer.loginRequired ? 'login' : 'error', answer.error || 'Неизвестная ошибка расширения');
  if (!answer.goods) {
    // Расширение выгружало меньше 10 минут назад и данных не прислало — остаётся сохранённая выгрузка.
    setPromoStatus('ok', '');
    return;
  }
  const goods = WbPromos.normalizeGoods(answer.goods);
  const overlap = WbPromos.cabinetOverlap(goods, new Set((state.prices?.rows || []).map(row => String(row.nmId))));
  if (overlap !== null && overlap < 0.5) {
    const supplier = answer.supplier?.name || (answer.supplier?.id ? `№ ${answer.supplier.id}` : '');
    return setPromoStatus(
      'error',
      `В кабинете WB открыт другой магазин${supplier ? ` (${supplier})` : ''}: его товары не совпадают с кабинетом на сайте. Переключите магазин в кабинете WB и нажмите «Обновить акции».`
    );
  }
  try {
    await api('/api/promos', {
      method: 'POST',
      body: JSON.stringify({ cabinet, fetchedAt: answer.fetchedAt, supplier: answer.supplier, goods })
    });
  } catch (error) {
    toast(`Цены для акций не сохранились: ${error.message}`);
  }
  if (state.cabinet !== cabinet) return;
  applyPromoData({ goods, fetchedAt: answer.fetchedAt, supplier: answer.supplier });
  setPromoStatus('ok', '');
  if (state.activePage === 'prices') renderPrices();
}

function renderPricePromosBar() {
  const bar = $('#pricePromosBar');
  if (!bar) return;
  const v = promosView,
    withPromos = [...v.byNmId.values()].filter(good => good.promotions.length).length;
  const when = v.fetchedAt
    ? new Date(v.fetchedAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    : '';
  const supplier = v.supplier?.name || (v.supplier?.id ? `№ ${escapeHtml(v.supplier.id)}` : '');
  const data = v.fetchedAt
    ? `Акции WB: выгружено ${escapeHtml(when)}${supplier ? ` · кабинет WB ${escapeHtml(supplier)}` : ''} · с акциями ${fmtNum(withPromos)} из ${fmtNum(v.byNmId.size)}`
    : 'Акции WB ещё не выгружались';
  const status =
    v.tone === 'install'
      ? '<span class="promos-warn">Расширение «WB Pulse: цены для акций» не найдено — <button type="button" class="link-button" data-promos-install>как установить</button></span>'
      : v.text
        ? `<span class="promos-${v.tone === 'busy' ? 'busy' : v.tone === 'ok' || !v.tone ? 'note' : 'warn'}">${escapeHtml(v.text)}</span>`
        : '';
  bar.innerHTML =
    `<span>${data}</span>${status}` +
    (state.demo
      ? ''
      : `<button type="button" class="link-button" data-promos-refresh${v.busy ? ' disabled' : ''}>${v.busy ? 'Загружаем…' : 'Обновить акции'}</button>`);
}

// Ячейка столбца «Цена для акций»: «до 25 688 – 29 140 ₽», значок «А» (есть автоакции), плашка участия.
function pricePromoCell(row) {
  if (!promosView.fetchedAt) return '<span class="stock-muted">—</span>';
  const s = row.promo;
  if (!s) return '<span class="stock-muted">нет акций</span>';
  const range =
    s.minPlan == null
      ? ''
      : s.minPlan === s.maxPlan
        ? `до ${promoRub(s.minPlan)}`
        : `до ${fmtNum(Math.round(s.minPlan))} – ${promoRub(s.maxPlan)}`;
  return (
    `<div class="promo-cell"><strong>${range}</strong><div class="promo-badges">` +
    (s.auto ? '<span class="promo-auto" title="Среди акций есть автоакции WB">А</span>' : '') +
    `<button type="button" class="promo-badge ${s.inCount ? 'in' : 'out'}" data-promo-nm="${escapeHtml(row.nmId)}">${s.inCount ? `✓ Участвует в ${s.inCount} из ${s.count}` : `Не участвует в ${s.count}`}</button>` +
    '</div></div>'
  );
}

// --- Окно акций товара при наведении на плашку ---
let promoPopover = null,
  promoHideTimer = 0;
// Окно стоит левее столбца: мыши нужно время дойти от плашки до окна, прежде чем оно закроется.
const PROMO_HIDE_MS = 450;
// Пока окно открыто, его плашка и строка товара подсвечены — видно, чьи это акции.
let promoActiveBadge = null;
function hidePromoPopover() {
  clearTimeout(promoHideTimer);
  promoPopover?.remove();
  promoPopover = null;
  promoActiveBadge?.classList.remove('active');
  promoActiveBadge?.closest('tr')?.classList.remove('promo-active');
  promoActiveBadge = null;
}
// Конец акции WB присылает в UTC (23:59 по Москве = 20:59 UTC) — дата по Москве, как в кабинете WB.
const promoDate = iso =>
  iso ? new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Moscow' }) : '';
function showPromoPopover(badge) {
  const row = (state.prices?.rows || []).find(item => String(item.nmId) === badge.dataset.promoNm);
  if (!row?.promos) return;
  if (promoPopover?.dataset.nm === String(row.nmId)) return clearTimeout(promoHideTimer);
  hidePromoPopover();
  // Сначала акции, которые требуют наименьшего изменения цены (WbPromos.promoOrder); index — номер акции в row.promos
  // для «Применить цену».
  const items = row.promos
    .map((promo, index) => ({ promo, index }))
    .sort((a, b) => WbPromos.promoOrder(a.promo, b.promo))
    .map(({ promo, index }) => {
      // Буст — своей строкой, только если WB сам не написал о поднятии в поиске среди преимуществ.
      const boostShown = promo.advantages.some(item => /поиск/i.test(item));
      const facts = [
        promo.endDate ? `до ${promoDate(promo.endDate)}` : '',
        promo.boosting && !boostShown ? `+${fmtNum(promo.boosting)}% к показам в поиске` : '',
        ...promo.advantages
      ].filter(Boolean);
      return (
        `<div class="promo-item${promo.participates ? ' in' : ''}"><div class="promo-item-head"><b>${escapeHtml(promo.name)}</b>${promo.auto ? '<span class="promo-tag">Автоакция</span>' : ''}</div>` +
        `<div class="promo-item-price">Цена для участия: до <strong>${promo.planPrice == null ? '—' : promoRub(promo.planPrice)}</strong> ` +
        (promo.participates
          ? '<span class="promo-ok">✓ участвует</span>'
          : promo.lower
            ? `<span class="promo-need">снизить на ${promoRub(promo.lower)}</span>`
            : '') +
        '</div>' +
        (facts.length ? `<small>${facts.map(escapeHtml).join(' · ')}</small>` : '') +
        (!promo.participates && promo.planPrice != null && !state.demo
          ? `<button type="button" class="promo-apply" data-promo-apply="${escapeHtml(row.nmId)}" data-promo-index="${index}">Применить цену</button>`
          : '') +
        '</div>'
      );
    })
    .join('');
  promoPopover = document.createElement('div');
  promoPopover.className = 'promo-popover';
  promoPopover.dataset.nm = String(row.nmId);
  const now = row.discountedPrice ? promoRub(row.discountedPrice) : '—';
  const title = [row.vendorCode, row.name].filter(Boolean).join(' · ');
  promoPopover.innerHTML =
    `<div class="promo-popover-head"><div><b>Акции товара</b><small title="${escapeHtml(title)}">${escapeHtml(title)}</small></div>` +
    `<span>сейчас со скидкой ${now}</span></div>${items}`;
  document.body.append(promoPopover);
  promoActiveBadge = badge;
  badge.classList.add('active');
  badge.closest('tr')?.classList.add('promo-active');
  // Окно — сбоку от ячейки «Цена для акций» (слева, если места мало — справа), а не поверх неё: цена, значок «А»,
  // плашка и строка товара остаются видны. По высоте — от строки товара, но в пределах экрана. Нет места ни слева,
  // ни справа — под плашкой или над ней.
  const rect = (badge.closest('td') || badge).getBoundingClientRect(),
    width = promoPopover.offsetWidth,
    height = promoPopover.offsetHeight,
    gap = 8;
  const top = Math.max(gap, Math.min(rect.top - 16, window.innerHeight - height - gap));
  if (rect.left - gap - width >= gap) Object.assign(promoPopover.style, { left: `${rect.left - gap - width}px`, top: `${top}px` });
  else if (rect.right + gap + width <= window.innerWidth - gap)
    Object.assign(promoPopover.style, { left: `${rect.right + gap}px`, top: `${top}px` });
  else {
    promoPopover.style.left = `${Math.max(gap, Math.min(rect.right - width, window.innerWidth - width - gap))}px`;
    promoPopover.style.top = `${rect.bottom + 6 + height > window.innerHeight - gap ? Math.max(gap, rect.top - height - 6) : rect.bottom + 6}px`;
  }
  promoPopover.addEventListener('mouseenter', () => clearTimeout(promoHideTimer));
  promoPopover.addEventListener('mouseleave', () => (promoHideTimer = setTimeout(hidePromoPopover, PROMO_HIDE_MS)));
}

// «Применить цену»: обычное окно цены товара, в нём — цена до скидки, при которой цена со скидкой (при той же скидке)
// не выше цены для участия. В WB ничего не уходит, пока продавец не нажмёт «Сохранить в WB» и не подтвердит.
function applyPromoPrice(nmId, index) {
  const row = (state.prices?.rows || []).find(item => String(item.nmId) === String(nmId)),
    promo = row?.promos?.[index];
  hidePromoPopover();
  if (!row || !promo) return;
  openPriceProduct(row.nmId);
  const input = $('#productPriceInput'),
    price = WbPromos.priceForPromo(promo.planPrice, row.discount);
  if (!input || price == null) return;
  input.value = String(price);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const note =
    `Акция «${escapeHtml(promo.name)}»: цена со скидкой должна быть не выше ${promoRub(promo.planPrice)}. ` +
    `Подставлена цена до скидки ${promoRub(price)} при скидке ${fmtNum(row.discount)}%. Проверьте и нажмите «Сохранить в WB».`;
  const form = input.closest('.price-edit');
  if (form) form.insertAdjacentHTML('beforebegin', `<p class="price-product-note promo-apply-note">${note}</p>`);
}

function openPromosInstall() {
  openModal(
    '<p class="eyebrow">Цены для акций</p><h2>Установите расширение Chrome</h2>' +
      '<p>Открытый API WB не отдаёт цены для автоакций, поэтому их забирает расширение «WB Pulse: цены для акций» из вашего кабинета продавца WB (только чтение).</p>' +
      '<ol class="promos-steps"><li>Откройте в Chrome адрес <b>chrome://extensions</b>.</li><li>Включите справа вверху <b>«Режим разработчика»</b>.</li>' +
      '<li>Нажмите <b>«Загрузить распакованное»</b> и выберите папку <b>extension</b> в папке сайта.</li>' +
      '<li>Войдите в кабинет продавца WB (seller.wildberries.ru) в этом же Chrome и выберите нужный магазин.</li>' +
      '<li>Вернитесь сюда и нажмите <b>«Обновить акции»</b>.</li></ol>'
  );
}

document.addEventListener('mouseover', event => {
  const badge = event.target.closest?.('.promo-badge');
  if (badge) showPromoPopover(badge);
});
document.addEventListener('mouseout', event => {
  const badge = event.target.closest?.('.promo-badge');
  if (badge && promoPopover && !promoPopover.contains(event.relatedTarget)) promoHideTimer = setTimeout(hidePromoPopover, PROMO_HIDE_MS);
});
document.addEventListener('click', event => {
  const badge = event.target.closest('.promo-badge');
  if (badge) {
    // Касанием на телефоне: плашка открывает и закрывает окно.
    if (promoPopover?.dataset.nm === badge.dataset.promoNm) hidePromoPopover();
    else showPromoPopover(badge);
    return;
  }
  const apply = event.target.closest('[data-promo-apply]');
  if (apply) return applyPromoPrice(apply.dataset.promoApply, Number(apply.dataset.promoIndex));
  if (event.target.closest('[data-promos-refresh]')) return loadPricePromos(true);
  if (event.target.closest('[data-promos-install]')) return openPromosInstall();
  if (promoPopover && !promoPopover.contains(event.target)) hidePromoPopover();
});
// Прокрутка страницы или таблицы закрывает окно (оно привязано к плашке), а прокрутка самого списка акций — нет.
window.addEventListener(
  'scroll',
  event => {
    if (promoPopover && !promoPopover.contains(event.target)) hidePromoPopover();
  },
  true
);
