// --- Скелетон загрузки: вместо данных — серые «заготовки» строк и плашек, пока идёт загрузка раздела ---
// Загрузка раздела отмечается классом loading у кнопки «Обновить» (#refresh) — его ставят и снимают сами разделы.
// Пока он есть, в открытом разделе видимые таблицы показывают строки-заготовки (по числу столбцов в шапке),
// плашки показателей (.metrics) — заготовки плашек, а баланс и график по часам закрываются мерцающей подложкой.
// Настоящие строки и плашки не уничтожаются, а откладываются: если раздел за время загрузки ничего не нарисовал
// (ошибка, открытие окна поставки), они возвращаются на место вместе с обработчиками.
(() => {
  const ROWS = 8,
    METRICS = 4,
    COVER = '.balance-strip, .orders-hourly-panel .summary-chart, .orders-hourly-panel .hourly-insights',
    WIDTHS = [62, 48, 74, 36, 56, 68, 42, 80, 52, 30],
    applied = new Map(); // элемент → отложенные дочерние узлы

  const line = (width, extra = '') => `<span class="sk-line${extra}" style="width:${width}%"></span>`;
  const isVisible = element => element.offsetParent !== null;

  // Строки-заготовки по шапке таблицы: столбец с галочкой — квадратик, остальные — полоски разной длины.
  function tableSkeleton(table) {
    const heads = [...(table.tHead?.rows[0]?.cells || [])],
      columns = heads.length ? heads : Array.from({ length: 6 }, () => null);
    let html = '';
    for (let row = 0; row < ROWS; row++) {
      html += '<tr class="sk-row" data-sk="1" data-copy-ready="1">';
      columns.forEach((th, col) => {
        const span = th?.colSpan > 1 ? ` colspan="${th.colSpan}"` : '';
        html += th?.classList.contains('check-col')
          ? `<td${span}><span class="sk-box"></span></td>`
          : `<td${span}>${line(WIDTHS[(row * 3 + col) % WIDTHS.length])}</td>`;
      });
      html += '</tr>';
    }
    return html;
  }
  function metricsSkeleton(container) {
    const count = Math.max(container.querySelectorAll(':scope > .metric').length, METRICS);
    return Array.from(
      { length: count },
      (_, i) =>
        `<article class="metric sk-metric" data-sk="1">${line(40 + (i % 3) * 8)}${line(58 + (i % 2) * 14, ' sk-lg')}${line(72)}</article>`
    ).join('');
  }
  function stash(container, html) {
    if (applied.has(container)) return;
    const fragment = document.createDocumentFragment();
    fragment.append(...container.childNodes);
    applied.set(container, fragment);
    container.innerHTML = html;
  }

  function show(page) {
    if (page.classList.contains('skeleton-loading')) return;
    page.classList.add('skeleton-loading');
    page.querySelectorAll('.table-wrap table').forEach(table => {
      const body = table.tBodies[0];
      if (body && isVisible(table)) stash(body, tableSkeleton(table));
    });
    page.querySelectorAll('.metrics').forEach(container => {
      if (isVisible(container)) stash(container, metricsSkeleton(container));
    });
    page.querySelectorAll(COVER).forEach(element => element.classList.add('sk-cover'));
  }
  // Раздел нарисовал своё — отложенное выбрасываем; не нарисовал (остались заготовки) — возвращаем прежнее.
  function hideAll() {
    applied.forEach((fragment, container) => {
      if (container.querySelector(':scope > [data-sk]')) container.replaceChildren(fragment);
    });
    applied.clear();
    $$('.page.skeleton-loading').forEach(page => page.classList.remove('skeleton-loading'));
    $$('.sk-cover').forEach(element => element.classList.remove('sk-cover'));
  }
  function sync() {
    const loading = $('#refresh')?.classList.contains('loading'),
      page = $('.page.active');
    if (loading && page) show(page);
    else if (!loading) hideAll();
  }

  // Следим за кнопкой «Обновить» и за сменой раздела (переход во время загрузки — скелетон и в новом разделе).
  setTimeout(() => {
    const observer = new MutationObserver(sync);
    const refresh = $('#refresh');
    if (refresh) observer.observe(refresh, { attributes: true, attributeFilter: ['class'] });
    $$('.page').forEach(page => observer.observe(page, { attributes: true, attributeFilter: ['class'] }));
    sync();
  }, 0);
})();
