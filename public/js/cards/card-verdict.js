// Ячейка столбца «Проверка» в «Карточках»: блокировка WB, итог проверки документов, маркировка, ТН ВЭД, габариты.
// Все строки таблицы должны быть одной высоты, поэтому в ячейке не больше трёх строк: плашка и две строки текста,
// длинное обрезается многоточием (cards.css, .card-verdict), а целиком всё написано в подсказке при наведении.
// Подключается после js/cards/cards.js.
const CARD_VERDICTS = {
  ok: ['status-complete', 'пройдена', 'документы проверены'],
  fail: ['status-cancel', 'не пройдена', 'документы не пройдены'],
  pending: ['status-confirm', 'на проверке', 'документы на проверке']
};
// Пометки, кроме причин ошибок документов: [текст, пояснение для подсказки, предупреждение].
function cardVerdictNotes(card) {
  const notes = [];
  if (card.noTnved)
    notes.push(
      card.tnvedCodeOnly
        ? [
            'нет ТН ВЭД, есть только «Код ТН ВЭД»',
            'Поле «ТНВЭД» пустое, заполнен только «Код ТН ВЭД» — другая характеристика WB. На странице карточки код можно перенести в «ТНВЭД» одной кнопкой',
            true
          ]
        : ['нет ТН ВЭД', 'В карточке нет характеристики «ТНВЭД» — укажите код на странице карточки', true]
    );
  if (card.needKiz) {
    const text = card.kizMarked ? 'маркировка подтверждена' : 'маркировка не подтверждена';
    notes.push([text, text, !card.kizMarked]);
  }
  if (card.dimensions?.isValid === false) notes.push(['габариты под вопросом', 'габариты под вопросом', true]);
  return notes;
}
function cardVerdictCell(card) {
  const [tone, label, docsText] = CARD_VERDICTS[card.verdict] || ['', '', 'нет документов'],
    errors = card.verdict === 'fail' ? card.docErrors.map(cardDocError).join(', ') : '',
    notes = cardVerdictNotes(card);
  const line = items =>
    items.length
      ? `<small>${items.map(([text, , warn]) => (warn ? `<b class="card-warn">${escapeHtml(text)}</b>` : escapeHtml(text))).join(' · ')}</small>`
      : '';
  const title = [
    card.blocked ? `Заблокирована WB: ${card.blocked}` : '',
    errors ? `${docsText}: ${errors}` : docsText,
    ...notes.map(([, hint]) => hint)
  ].filter(Boolean);
  // У заблокированной карточки главное — причина блокировки, остальное — одной строкой под ней.
  const body = card.blocked
    ? `<span class="status status-cancel">Заблокирована</span><small class="card-blocked-reason">${escapeHtml(card.blocked)}</small>` +
      line([...notes.filter(note => note[2]), [docsText, '', card.verdict === 'fail'], ...notes.filter(note => !note[2])])
    : (label ? `<span class="status ${tone}">${label}</span>` : `<span class="muted">${docsText}</span>`) +
      (errors ? `<small>${escapeHtml(errors)}</small>` : '') +
      line(notes);
  return `<td><div class="card-verdict" title="${escapeHtml(title.join('\n'))}">${body}</div></td>`;
}
