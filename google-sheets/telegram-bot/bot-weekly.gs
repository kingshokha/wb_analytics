// --- Телеграм-бот WB: недельный отчёт по рекламе — прошлая неделя (пн–вс по Москве) против позапрошлой ---
// Данные — теми же методами, что дневной отчёт (bot-report.gs): кампании, документы списания, fullstats за 14 дней одним
// запросом на 50 кампаний. Раздел агента — из журнала «Агент — действия»: что предложено, применено, отклонено, итоги
// изменений и исключённые кластеры. Отправляется по понедельникам около 8:00 (триггер weeklyReport), по /week и из меню.

function weekBounds() {
  const today = moscowDate();
  const weekday = new Date(today + 'T00:00:00Z').getUTCDay(); // 0 — воскресенье
  const monday = addDays(today, -((weekday + 6) % 7) - 7);
  return { from: monday, to: addDays(monday, 6), prevFrom: addDays(monday, -7), prevTo: addDays(monday, -1) };
}

function weekLabel(from, to) {
  return from.slice(8, 10) + '.' + from.slice(5, 7) + '–' + to.slice(8, 10) + '.' + to.slice(5, 7);
}

function buildWeeklyReport(cabinet) {
  const w = weekBounds();
  const campaigns = loadCampaigns(cabinet.token, w.prevFrom, w.to);
  const ids = Object.keys(campaigns);
  const stats = loadStats(cabinet.token, ids, w.prevFrom, w.to);
  const weekDates = datesBack(w.to, 7);
  const prevDates = datesBack(w.prevTo, 7);
  const totals = emptyStats();
  const prev = emptyStats();
  const rows = ids.map(function (id) {
    const current = sumDates(stats[id], weekDates);
    const before = sumDates(stats[id], prevDates);
    addStats(totals, current);
    addStats(prev, before);
    return { id: id, campaign: campaigns[id], stat: current, before: before };
  });
  const spenders = rows
    .filter(function (row) { return row.stat.sum >= 1; })
    .sort(function (a, b) { return b.stat.sum - a.stat.sum; });

  const lines = ['📅 <b>' + escapeHtml(cabinet.name) + '</b> — реклама за неделю ' + weekLabel(w.from, w.to) + ' (к неделе ' + weekLabel(w.prevFrom, w.prevTo) + ')'];
  if (!spenders.length) lines.push('Расходов на рекламу не было.');
  else {
    lines.push(
      [
        '💸 Расход: <b>' + rub(totals.sum) + '</b>' + trend(totals.sum, prev.sum, ', было ' + rub(prev.sum)),
        '👁 Показы ' + num(totals.views) + ' · Клики ' + num(totals.clicks) + ' · CTR ' + percent(totals.clicks, totals.views) + ' · CPC ' + cpc(totals),
        '🛒 Корзины ' + num(totals.atbs) + ' · Заказы ' + num(totals.orders) + trend(totals.orders, prev.orders, ', было ' + num(prev.orders)) +
          ' на ' + rub(totals.sum_price) + ' · ДРР ' + percent(totals.sum, totals.sum_price) + ' (было ' + percent(prev.sum, prev.sum_price) + ')'
      ].join('\n')
    );
    lines.push('<b>Кампании с расходом (' + spenders.length + '):</b>');
    spenders.forEach(function (row) {
      const s = row.stat;
      lines.push(
        (STATUS_ICON[row.campaign.status] || '•') + ' <b>' + escapeHtml(row.campaign.name || 'Без названия') + '</b> · <code>' + row.id + '</code>\n' +
          rub(s.sum) + trend(s.sum, row.before.sum, '') + ' · заказы ' + num(s.orders) + trend(s.orders, row.before.orders, '') +
          (s.orders ? ' на ' + rub(s.sum_price) : '') + ' · ДРР ' + percent(s.sum, s.sum_price) + ' (было ' + percent(row.before.sum, row.before.sum_price) + ')'
      );
    });
  }
  weeklyAgentLines(cabinet.name, w.from, w.to).forEach(function (block) {
    lines.push(block);
  });
  lines.push('<i>WB досчитывает расход и заказы до 3 дней — цифры последних дней недели ещё могут немного измениться.</i>');
  return { text: lines.join('\n\n'), totals: totals, spenders: spenders.length, day: 'неделя ' + weekLabel(w.from, w.to) };
}

// Блоки отчёта об агенте за неделю по журналу «Агент — действия». Пусто, если журнала нет или агент ничего не делал.
function weeklyAgentLines(cabinetName, from, to) {
  let sheet = null;
  try {
    sheet = agentBook().getSheetByName(AGENT_LOG_SHEET);
  } catch (error) {
    return [];
  }
  if (!sheet || sheet.getLastRow() < 2) return [];
  const all = sheet
    .getRange(2, 1, sheet.getLastRow() - 1, AGENT_LOG_HEADERS.length)
    .getValues()
    .filter(function (row) { return row[1] === cabinetName && row[0] instanceof Date; });
  const inWeek = all.filter(function (row) {
    const date = Utilities.formatDate(row[0], 'Europe/Moscow', 'yyyy-MM-dd');
    return date >= from && date <= to;
  });
  const blocks = [];
  const actions = inWeek.filter(function (row) { return row[3] !== EFFECT_RULE; });
  if (actions.length) {
    const counts = {};
    actions.forEach(function (row) {
      counts[row[8]] = (counts[row[8]] || 0) + 1;
    });
    const done = actions.filter(function (row) { return row[8] === 'выполнено' || row[8] === 'применено'; });
    blocks.push(
      '🤖 <b>Агент за неделю</b>: ' +
        Object.keys(counts).map(function (status) { return status + ' ' + counts[status]; }).join(', ') +
        (done.length
          ? '\n' + done.slice(0, 15).map(function (row) {
              return '• ' + escapeHtml(row[3]) + ' — ' + escapeHtml(row[2] || 'кабинет') + ': ' + escapeHtml(firstLine(row[4])) + ' (' + escapeHtml(row[9]) + ')';
            }).join('\n') + (done.length > 15 ? '\n• … и ещё ' + (done.length - 15) : '')
          : '')
    );
  }
  const effects = inWeek.filter(function (row) { return row[3] === EFFECT_RULE && /^(лучше|хуже|неясно)$/.test(row[8]); });
  if (effects.length) {
    const marks = { лучше: '✅', хуже: '⚠️', неясно: '➖' };
    blocks.push(
      '📏 <b>Итоги изменений</b>:\n' +
        effects.map(function (row) {
          return marks[row[8]] + ' ' + escapeHtml(row[2]) + ': ' + escapeHtml(row[4]) + ' — ' + escapeHtml(row[10]);
        }).join('\n')
    );
  }
  // Исключённые агентом кластеры: число берётся из результата «исключено N» в столбце «Стало».
  const excluded = function (rows) {
    return rows
      .filter(function (row) { return row[3] === 'Кластеры' && (row[8] === 'выполнено' || row[8] === 'применено'); })
      .reduce(function (total, row) {
        let sum = 0;
        String(row[6]).replace(/исключено (\d+)/g, function (match, count) {
          sum += Number(count);
          return match;
        });
        return total + sum;
      }, 0);
  };
  const week = excluded(inWeek);
  const ever = excluded(all);
  if (ever)
    blocks.push(
      '🚫 <b>Минус-фразы</b>: кластеров исключено агентом за неделю — ' + num(week) + ', всего — ' + num(ever) + '. ' +
        'Раз в месяц стоит пересматривать исключённые кластеры на сайте (Реклама → кампания → запросы): спрос меняется, и кластер может снова продавать.'
    );
  return blocks;
}

function weeklyReport() {
  sendReports('week', 'расписание');
}

function menuReportWeek() {
  menuReport('week');
}

// Недельный отчёт — по понедельникам около 8:00 (часовой пояс скрипта).
function enableWeekly() {
  removeWeeklyTriggers();
  ScriptApp.newTrigger('weeklyReport').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(DAILY_HOUR).nearMinute(0).create();
  SpreadsheetApp.getUi().alert('Недельный отчёт включён: по понедельникам около ' + DAILY_HOUR + ':00 (' + Session.getScriptTimeZone() + '), за прошлую неделю.');
}

function disableWeekly() {
  removeWeeklyTriggers();
  SpreadsheetApp.getUi().alert('Недельный отчёт по расписанию выключен. /week в Telegram работает как раньше.');
}

function removeWeeklyTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === 'weeklyReport') ScriptApp.deleteTrigger(trigger);
  });
}
