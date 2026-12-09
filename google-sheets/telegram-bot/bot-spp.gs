// --- Телеграм-бот WB: изменения СПП по категориям (предметам) с прошлого отчёта ---
// Отдельного метода «СПП» у WB нет. Она есть в заказах: метод статистики «Заказы»
// (https://dev.wildberries.ru/api/swagger/yaml/ru/12-reports.yaml, сверено 09.12.2026):
// - GET https://statistics-api.wildberries.ru/api/v1/supplier/orders?dateFrom=ГГГГ-ММ-ДД&flag=1 — все заказы с датой
//   заказа dateFrom (время по Москве). У заказа: subject — предмет, category — категория верхнего уровня, spp — скидка
//   WB, %, date — дата и время заказа. Данные обновляются раз в 30 минут.
// - Лимит на профиль продавца: 1 запрос в минуту (персональный, сервисный, базовый с секретом токен), базовый — 1 раз
//   в 3 часа. Токену нужна категория «Статистика».
// СПП категории за день — самое частое значение spp в заказах предмета (при равенстве — у последнего заказа): у товаров
// одного предмета СПП обычно одна, а частое значение не скачет от единичного заказа с другой ценой.
// Прошлые значения хранятся в свойствах скрипта (SPP:<кабинет>) и обновляются при каждом отчёте за день — «изменения
// с прошлого раза» считаются от последнего отчёта, в котором у категории были заказы.

const STATS_API = 'https://statistics-api.wildberries.ru';

// Раздел отчёта: '' — если изменений нет (или нет заказов за день).
function sppSection(cabinet, day) {
  let orders;
  try {
    orders = loadSppOrders(cabinet.token, day);
  } catch (error) {
    return '🏷 <b>СПП</b>: ' + escapeHtml(error.message);
  }
  const current = sppBySubject(orders);
  const subjects = Object.keys(current);
  if (!subjects.length) return '';
  const key = 'SPP:' + cabinet.name;
  let saved = null;
  try {
    saved = JSON.parse(botProps().getProperty(key) || 'null');
  } catch (error) {
    saved = null;
  }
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

function loadSppOrders(token, day) {
  const url = STATS_API + '/api/v1/supplier/orders?dateFrom=' + day + '&flag=1';
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = UrlFetchApp.fetch(url, { headers: { Authorization: token }, muteHttpExceptions: true });
    const code = response.getResponseCode();
    if (code === 200) {
      const text = response.getContentText();
      const data = text ? JSON.parse(text) : [];
      return Array.isArray(data) ? data : [];
    }
    if (code === 401 || code === 403) throw new Error('нет данных — токену кабинета нужна категория «Статистика» (' + code + ')');
    if (code === 429) {
      const headers = response.getHeaders();
      const wait = Number(headers['X-Ratelimit-Retry'] || headers['x-ratelimit-retry']) || 0;
      // Лимит раз в минуту — подождём; базовый токен (раз в 3 часа) ждать нельзя.
      if (!attempt && wait > 0 && wait <= 65) {
        Utilities.sleep(wait * 1000 + 500);
        continue;
      }
      throw new Error('WB ограничил запросы заказов (429) — СПП будет в следующем отчёте');
    }
    if (code >= 500 && !attempt) {
      Utilities.sleep(5000);
      continue;
    }
    throw new Error('заказы WB не загрузились (' + code + ')');
  }
  throw new Error('заказы WB не загрузились');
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
  return (
    '🏷 <b>СПП по категориям</b> — изменения с прошлого отчёта:\n' +
    changes
      .map(function (item) {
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
      })
      .join('\n')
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
