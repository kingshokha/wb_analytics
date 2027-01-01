// Заблокированные карточки в «Карточках»: загрузка причин и пункт «Заблокирована WB» в фильтре «Что проверить».
// Сама пометка с причиной — в ячейке «Проверка», js/cards/card-verdict.js.
// Данные — /api/cards/blocked (сервер: server/cards/blocked-cards.js, отчёт WB «Заблокированные карточки»).
// Подключается после js/cards/cards.js.
function loadCardBlocked(key, force, done) {
  const x = cardsView.extras;
  x.blockedLoading = true;
  api(`/api/cards/blocked?${new URLSearchParams({ cabinet: key, ...(force ? { force: '1' } : {}) })}`)
    .then(
      data => {
        if (x.key !== key) return;
        x.blocked = new Map(Object.entries(data.byNmId || {}).map(([nmId, reason]) => [Number(nmId), reason]));
        x.blockedError = '';
      },
      error => {
        if (x.key === key) x.blockedError = error.message;
      }
    )
    .finally(() => {
      if (x.key === key) x.blockedLoading = false;
      // Отчёт не загрузился — об этом нужно сказать: без пометок все карточки выглядят незаблокированными.
      if (done())
        setNotices('cards', 'blocked', x.blockedError ? [`Заблокированные карточки не загрузились, пометок нет: ${x.blockedError}`] : []);
    });
}
// Число для пункта фильтра: пока отчёт грузится — «…», не загрузился — «—».
function cardBlockedCount(cards) {
  const x = cardsView.extras;
  if (!x.blocked) return x.blockedError ? '—' : '…';
  return fmtNum(cards.filter(card => card.blocked).length);
}
