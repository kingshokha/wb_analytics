// --- Телеграм-бот WB: изменения СПП по категориям (предметам) с прошлого отчёта ---
// Отдельного метода «СПП» у WB нет. Она есть в заказах (spp — скидка WB, %): заказы загружает bot-categories.gs
// (метод статистики «Заказы»), сюда приходят заказы дня отчёта.
// СПП категории за день — самое частое значение spp в заказах предмета (при равенстве — у последнего заказа): у товаров
// одного предмета СПП обычно одна, а частое значение не скачет от единичного заказа с другой ценой.
// Прошлые значения хранятся в свойствах скрипта (SPP:<кабинет>) и обновляются при каждом отчёте за день — «изменения
// с прошлого раза» считаются от последнего отчёта, в котором у категории были заказы.

// Раздел отчёта по заказам дня: '' — если изменений нет (или заказов нет).
function sppSection(cabinet, day, orders) {
  const current = sppBySubject(orders);
  const subjects = Object.keys(current);
  if (!subjects.length) return '';
  const key = sppKey(cabinet);
  const saved = sppSaved(cabinet);
  const before = (saved && saved.values) || {};
  const values = {};
  Object.keys(before).forEach(function (subject) {
    values[subject] = before[subject];
  });
  subjects.forEach(function (subject) {
    values[subject] = current[subject];
  });
  saveSppValues(key, { day: day, values: values }, current);
  const n = subjects.length;
  if (!saved)
    return (
      '🏷 <b>СПП</b> запомнена по ' + n + (n % 10 === 1 && n % 100 !== 11 ? ' категории' : ' категориям') + ' — в следующих отчётах будут её изменения.'
    );
  return formatSppChanges(sppChanges(before, current));
}

function sppKey(cabinet) {
  return 'SPP:' + cabinet.name;
}

function sppSaved(cabinet) {
  try {
    return JSON.parse(botProps().getProperty(sppKey(cabinet)) || 'null');
  } catch (error) {
    return null;
  }
}

// Проверка СПП по кнопке «🏷 СПП» или /spp — только тому, кто нажал: все категории с заказами сегодня (если сегодня
// заказов ещё нет — вчера), со стрелками к последнему отчёту. Запомненные значения не меняет: изменения в утреннем
// отчёте по-прежнему считаются от прошлого отчёта.
function sppCheckText(cabinet) {
  const today = moscowDate();
  let day = today;
  let orders;
  try {
    // Один запрос: заказы за вчера и сегодня.
    const all = loadStatOrders(cabinet.token, addDays(today, -1));
    orders = ordersOfDay(all, today);
    if (!sppOrdersCount(orders)) {
      day = addDays(today, -1);
      orders = ordersOfDay(all, day);
    }
  } catch (error) {
    return '🏷 <b>' + escapeHtml(cabinet.name) + '</b> — СПП: ' + escapeHtml(error.message);
  }
  const current = sppBySubject(orders);
  const subjects = Object.keys(current);
  const when =
    day === today ? 'сегодня, ' + dayLabel(day) + ' (на ' + Utilities.formatDate(new Date(), 'Europe/Moscow', 'HH:mm') + ' МСК)' : 'вчера, ' + dayLabel(day);
  const title = '🏷 <b>' + escapeHtml(cabinet.name) + '</b> — СПП по категориям, ' + when;
  if (!subjects.length) return title + '\nЗаказов нет — СПП узнать не из чего.';
  const saved = sppSaved(cabinet);
  const before = (saved && saved.values) || {};
  const changed = {};
  sppChanges(before, current).forEach(function (item) {
    changed[item.subject] = item;
  });
  const lines = subjects
    .sort(function (a, b) {
      return (changed[b] ? 1 : 0) - (changed[a] ? 1 : 0) || current[b] - current[a] || a.localeCompare(b, 'ru');
    })
    .map(function (subject) {
      return changed[subject] ? formatSppLine(changed[subject]) : '• ' + escapeHtml(subject) + ': <b>' + sppPercent(current[subject]) + '</b>';
    });
  return (
    title +
    ' · заказов ' +
    sppOrdersCount(orders) +
    '\n' +
    lines.join('\n') +
    '\n\n' +
    (saved ? 'Стрелки — изменение к последнему отчёту (' + dayLabel(saved.day) + ').' : 'Прошлых значений ещё нет — сравнение появится после отчёта.')
  );
}

function sppOrdersCount(orders) {
  return orders.filter(function (order) {
    return order.subject && order.spp != null;
  }).length;
}

// Сообщение «⏳ Смотрю СПП…» удаляется, когда ответы по всем кабинетам отправлены.
function sendSppCheck(token, chat) {
  const waiting = sendWaiting(token, chat.id, '⏳ Смотрю СПП в заказах WB…');
  try {
    getCabinets().forEach(function (cabinet, index) {
      if (index) Utilities.sleep(1000);
      try {
        sendText(token, chat.id, sppCheckText(cabinet));
      } catch (error) {
        sendText(token, chat.id, '⚠️ ' + escapeHtml(cabinet.name) + ': ' + escapeHtml(error.message));
      }
    });
  } finally {
    deleteWaiting(token, chat.id, waiting);
  }
}

// { предмет: СПП, % } по заказам дня.
function sppBySubject(orders) {
  const groups = {};
  orders.forEach(function (order) {
    const spp = Number(order.spp);
    if (!order.subject || order.spp == null || !isFinite(spp)) return;
    const value = Math.round(spp * 10) / 10;
    const group = (groups[order.subject] = groups[order.subject] || { counts: {}, last: null, lastDate: '' });
    group.counts[value] = (group.counts[value] || 0) + 1;
    const date = String(order.date || '');
    if (date >= group.lastDate) {
      group.lastDate = date;
      group.last = value;
    }
  });
  const result = {};
  Object.keys(groups).forEach(function (subject) {
    const group = groups[subject];
    let best = null;
    Object.keys(group.counts).forEach(function (value) {
      const count = group.counts[value];
      const number = Number(value);
      if (best === null || count > group.counts[best] || (count === group.counts[best] && number === group.last)) best = number;
    });
    result[subject] = best;
  });
  return result;
}

// Изменившиеся категории: сначала с наибольшим изменением.
function sppChanges(before, current) {
  return Object.keys(current)
    .filter(function (subject) {
      return before[subject] != null && Math.abs(current[subject] - before[subject]) >= 0.1;
    })
    .map(function (subject) {
      return { subject: subject, before: Number(before[subject]), after: current[subject] };
    })
    .sort(function (a, b) {
      return Math.abs(b.after - b.before) - Math.abs(a.after - a.before) || a.subject.localeCompare(b.subject, 'ru');
    });
}

// Рост СПП — зелёная стрелка (покупатель видит цену ниже), снижение — красная.
function formatSppChanges(changes) {
  if (!changes.length) return '';
  return '🏷 <b>СПП по категориям</b> — изменения с прошлого отчёта:\n' + changes.map(formatSppLine).join('\n');
}

function formatSppLine(item) {
  const diff = Math.round((item.after - item.before) * 10) / 10;
  return (
    (diff > 0 ? '🟢⬆️ ' : '🔴⬇️ ') +
    escapeHtml(item.subject) +
    ': ' +
    sppPercent(item.before) +
    ' → <b>' +
    sppPercent(item.after) +
    '</b> (' +
    (diff > 0 ? '+' : '−') +
    decimal(Math.abs(diff), diff % 1 ? 1 : 0) +
    ' п.п.)'
  );
}

function sppPercent(value) {
  return decimal(value, value % 1 ? 1 : 0) + '%';
}

// Значение свойства — до 9 КБ: если все категории не помещаются, храним только сегодняшние.
function saveSppValues(key, data, current) {
  let text = JSON.stringify(data);
  if (text.length > 8500) text = JSON.stringify({ day: data.day, values: current });
  if (text.length <= 8500) botProps().setProperty(key, text);
}
