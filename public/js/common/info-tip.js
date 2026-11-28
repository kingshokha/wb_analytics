// --- Значок подсказки «i» рядом с заголовком или подписью поля ---
// Разметка: <span class="info-tip" tabindex="0" role="button" data-tip="текст"></span>, в шаблонах — infoTip('текст').
// Подсказка появляется сразу при наведении, по фокусу с клавиатуры (Tab) и по клику или касанию (на телефоне наведения
// нет) — тогда она остаётся, пока не щёлкнуть мимо или не нажать Esc. Блок подсказки — в <body> с position: fixed,
// поэтому его не обрезают края панелей и таблиц. Перевод строки в тексте (&#10;) сохраняется.
// Раньше вместо значка был символ «ⓘ» в тексте и атрибут title: символа нет в шрифте сайта (выглядел размыто),
// а title показывался только после секунды неподвижного курсора и не открывался касанием.
function infoTip(text) {
  const safe = String(text ?? '').replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
  return `<span class="info-tip" tabindex="0" role="button" aria-label="Подсказка: ${safe}" data-tip="${safe}"></span>`;
}

(() => {
  let bubble = null,
    owner = null,
    pinned = false;
  function hide() {
    bubble?.remove();
    bubble = owner = null;
    pinned = false;
  }
  // Под значком; если снизу не помещается — над ним. По горизонтали — не дальше краёв окна.
  function show(tip) {
    if (owner === tip && bubble) return;
    hide();
    owner = tip;
    bubble = document.createElement('div');
    bubble.className = 'info-tip-bubble';
    bubble.setAttribute('role', 'tooltip');
    bubble.textContent = tip.dataset.tip || '';
    document.body.append(bubble);
    const rect = tip.getBoundingClientRect(),
      width = bubble.offsetWidth,
      height = bubble.offsetHeight;
    const left = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8));
    const below = rect.bottom + 8;
    bubble.style.left = `${left}px`;
    bubble.style.top = `${below + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 8) : below}px`;
  }
  const tipOf = node => (node && node.closest ? node.closest('.info-tip') : null);

  document.addEventListener('mouseover', event => {
    const tip = tipOf(event.target);
    if (tip && !pinned) show(tip);
  });
  document.addEventListener('mouseout', event => {
    const tip = tipOf(event.target);
    if (tip && !pinned && tip !== tipOf(event.relatedTarget)) hide();
  });
  document.addEventListener('focusin', event => {
    const tip = tipOf(event.target);
    if (tip && !pinned) show(tip);
  });
  document.addEventListener('focusout', event => {
    if (tipOf(event.target) && !pinned) hide();
  });
  // Клик по значку не должен срабатывать как клик по подписи поля (фокус в поле) или по заголовку.
  document.addEventListener(
    'click',
    event => {
      const tip = tipOf(event.target);
      if (tip) {
        event.preventDefault();
        event.stopPropagation();
        if (pinned && owner === tip) return hide();
        show(tip);
        pinned = true;
        return;
      }
      if (pinned && !event.target.closest?.('.info-tip-bubble')) hide();
    },
    true
  );
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && bubble) return hide();
    const tip = tipOf(event.target);
    if (tip && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      if (pinned && owner === tip) return hide();
      show(tip);
      pinned = true;
    }
  });
  window.addEventListener('scroll', () => bubble && hide(), true);
  window.addEventListener('resize', () => bubble && hide());
})();
