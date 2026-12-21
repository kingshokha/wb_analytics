// --- Телеграм-бот WB: разделы дневного отчёта по категориям (предметам) — заказы и СПП (bot-spp.gs) ---
// Число заказов — из «Ленты заказов» (https://dev.wildberries.ru/api/swagger/yaml/ru/11-analytics.yaml, сверено 10.12.2026):
// - POST https://seller-analytics-api.wildberries.ru/api/analytics/v1/order-feed { selectedPeriod: { start, end },
//   pagination: { limit, offset, snapshotTime } } → data.orders[]: nmId, srid, createdAt (оформление), updatedAt (текущий
//   статус), status (created / buyout / cancel / return / returnDefective). 1 заказ = 1 сборочное задание = 1 единица.
//   Период — по времени ТЕКУЩЕГО статуса, не больше 31 дня назад; поэтому запрос — с начала предыдущего дня до «сейчас»
//   (заказ, оформленный вчера и уже выкупленный сегодня, иначе бы выпал), а день заказа берётся из createdAt. Каждый заказ
//   в ленте один раз. До 10 000 заказов в ответе, дальше страницы по offset с тем же snapshotTime. Данные — в реальном
//   времени. Лимит — 1 запрос в минуту (базовый токен — раз в 3 часа), категория токена «Аналитика».
// Почему не метод статистики «Заказы»: 09.12.2026 он отдал по Samiri 18 строк одной корзины фенов, по которым не было
// ни сборочных заданий FBS, ни событий в ленте, — 25 «заказов» фенов вместо 8. Лента совпала со сборочными заданиями.
// Предмета в ленте нет: он берётся из заказов статистики (subject по nmId; их всё равно загружаем для СПП) и
// запоминается в свойствах скрипта SUBJECTS:<кабинет> — так известны и товары без заказов в статистике за эти дни.
// Товары, которых нет ни там, ни там (заказ есть в ленте, а в статистике за эти дни — нет), дозапрашиваются в «Воронке
// продаж» (11-analytics.yaml, сверено 10.12.2026): POST https://seller-analytics-api.wildberries.ru/api/analytics/v3/
// sales-funnel/products { selectedPeriod: { start, end } — даты ГГГГ-ММ-ДД, обязательно; nmIds — до 1000; limit — до
// 1000 } → data.products[].product: nmId, subjectName. 3 запроса в минуту с интервалом 20 с (базовый токен — 2 в час),
// категория токена «Аналитика». Если и там не нашлось — строка «Артикул N».
// Метод статистики «Заказы» (12-reports.yaml, сверено 09.12.2026): GET https://statistics-api.wildberries.ru/api/v1/supplier/
// orders?dateFrom=ГГГГ-ММ-ДД — заказы, изменённые после dateFrom (время по Москве), до 80 000 строк; date — дата заказа,
// subject — предмет, spp — скидка WB, %. 1 запрос в минуту, категория токена «Статистика».
// Заказы здесь — все заказы кабинета (не только с рекламы), включая отменённые: так их считает WB.

const STATS_API = 'https://statistics-api.wildberries.ru';
const ANALYTICS_API = 'https://seller-analytics-api.wildberries.ru';
const FEED_PAGE = 10000;
const CATEGORY_LINES = 20; // строк категорий в разделе заказов, остальные — одной строкой
const MOSCOW_OFFSET = 3 * 3600 * 1000; // Москва — UTC+3 без перехода на летнее время

// Разделы отчёта: заказы по категориям к предыдущему дню и изменения СПП. За сегодня предыдущий день берётся до того же
// времени, что и сейчас, — иначе неполный день сравнивался бы с полным. adByNm (не null — в отчёте за вчера) — расход на
// рекламу за день по товарам: тогда последним разделом идёт чистая прибыль (bot-profit.gs) по той же ленте заказов —
// второй раз ленту не запрашиваем (лимит — 1 запрос в минуту). top — итоги для начала отчёта (bot-summary.gs): суммы
// заказов дня и предыдущего дня по этой же ленте, остальное заполняет profitSection.
function categorySections(cabinet, day, mode, adByNm, top) {
  const sections = [];
  let stat = null;
  let statError = '';
  let feed = null;
  try {
    stat = loadStatOrders(cabinet.token, addDays(day, -1));
  } catch (error) {
    statError = error.message;
  }
  const subjects = subjectsOf(cabinet, stat || []);
  try {
    feed = loadOrderFeed(cabinet.token, addDays(day, -1));
    addMissingSubjects(cabinet, subjects, feed, day);
    const current = feedOfDay(feed, day);
    let previous = feedOfDay(feed, addDays(day, -1));
    if (mode === 'today') {
      const now = moscowTime(new Date().toISOString());
      previous = previous.filter(function (order) {
        return moscowTime(order.createdAt) <= now;
      });
    }
    const price = function (order) {
      return Math.abs(Number(order.sellerPrice) || 0);
    };
    top.orders = sumOf(current, price);
    top.orders.beforeSum = sumOf(previous, price).sum;
    sections.push(categoryOrdersSection(current, previous, day, mode, subjects));
  } catch (error) {
    top.orders = { error: error.message };
    sections.push('📦 <b>Заказы по категориям</b>: ' + escapeHtml(error.message));
  }
  sections.push(stat ? sppSection(cabinet, day, ordersOfDay(stat, day)) : '🏷 <b>СПП</b>: ' + escapeHtml(statError));
  if (adByNm) {
    try {
      sections.push(profitSection(cabinet, day, feed, subjects, adByNm, top));
    } catch (error) {
      top.profitError = error.message;
      sections.push('💰 <b>Чистая прибыль</b>: не посчитана — ' + escapeHtml(error.message));
    }
  }
  return sections.filter(Boolean);
}

// Дата и время по Москве из даты со смещением или в UTC: «ГГГГ-ММ-ДД» и «ЧЧ:ММ:СС».
function moscowDay(value) {
  return new Date(Date.parse(value) + MOSCOW_OFFSET).toISOString().slice(0, 10);
}

function moscowTime(value) {
  return new Date(Date.parse(value) + MOSCOW_OFFSET).toISOString().slice(11, 19);
}

// «ГГГГ-ММ-ДДTЧЧ:ММ:ССZ» без долей секунды.
function utcSeconds(time) {
  return new Date(time).toISOString().slice(0, 19) + 'Z';
}

function feedOfDay(feed, day) {
  return feed.filter(function (order) {
    return moscowDay(order.createdAt) === day;
  });
}

// Лента заказов с начала дня fromDay (по Москве) до текущего момента, все страницы.
function loadOrderFeed(token, fromDay) {
  const orders = [];
  let snapshotTime = '';
  for (let page = 0; page < 20; page++) {
    if (page) Utilities.sleep(61000); // лимит метода — 1 запрос в минуту
    const pagination = { limit: FEED_PAGE, offset: page * FEED_PAGE };
    if (snapshotTime) pagination.snapshotTime = snapshotTime;
    // Начало и конец — в одном часовом поясе (иначе 400 «selectedPeriod.start and selectedPeriod.end different timezone»,
    // проверено 10.12.2026), поэтому оба в UTC: полночь по Москве — 21:00 UTC предыдущих суток.
    const body = { selectedPeriod: { start: utcSeconds(Date.parse(fromDay + 'T00:00:00+03:00')), end: utcSeconds(Date.now()) }, pagination: pagination };
    const data =
      limitedFetch(
        token,
        ANALYTICS_API + '/api/analytics/v1/order-feed',
        { method: 'post', contentType: 'application/json', payload: JSON.stringify(body) },
        'Аналитика',
        'ленты заказов'
      ) || {};
    const result = data.data || {};
    const batch = Array.isArray(result.orders) ? result.orders : [];
    orders.push.apply(orders, batch);
    snapshotTime = snapshotTime || result.snapshotTime || '';
    if (batch.length < FEED_PAGE) break;
  }
  return orders;
}

// { nmId: предмет }: запомненные и из заказов статистики. Новые — сохраняются (значение свойства — до 9 КБ).
function subjectsOf(cabinet, statOrders) {
  const key = 'SUBJECTS:' + cabinet.name;
  let map = {};
  try {
    map = JSON.parse(botProps().getProperty(key) || '{}') || {};
  } catch (error) {
    map = {};
  }
  let changed = false;
  statOrders.forEach(function (order) {
    if (order.nmId && order.subject && map[order.nmId] !== order.subject) {
      map[order.nmId] = order.subject;
      changed = true;
    }
  });
  if (changed) saveSubjects(cabinet, map, statOrders);
  return map;
}

// Запомнить предметы. Значение свойства — до 9 КБ: если все не помещаются, остаются только товары из текущих заказов
// (это кэш названий, не данные пользователя — остальные при нужде запросятся снова).
function saveSubjects(cabinet, map, orders) {
  let text = JSON.stringify(map);
  if (text.length > 8500) {
    const recent = {};
    orders.forEach(function (order) {
      if (map[order.nmId]) recent[order.nmId] = map[order.nmId];
    });
    text = JSON.stringify(recent);
    if (text.length > 8500) return;
  }
  botProps().setProperty('SUBJECTS:' + cabinet.name, text);
}

// Предметы товаров из ленты, которых нет в subjects, — из «Воронки продаж» (по 1000 артикулов за запрос). Ошибка не
// мешает отчёту: такие товары останутся строкой «Артикул N».
function addMissingSubjects(cabinet, subjects, feed, day) {
  const missing = [];
  feed.forEach(function (order) {
    const nmId = Number(order.nmId);
    if (nmId && !subjects[nmId] && missing.indexOf(nmId) < 0) missing.push(nmId);
  });
  if (!missing.length) return;
  let found = false;
  for (let start = 0; start < missing.length; start += 1000) {
    if (start) Utilities.sleep(21000); // интервал метода — 20 с
    const nmIds = missing.slice(start, start + 1000);
    let data;
    try {
      data = limitedFetch(
        cabinet.token,
        ANALYTICS_API + '/api/analytics/v3/sales-funnel/products',
        {
          method: 'post',
          contentType: 'application/json',
          payload: JSON.stringify({ selectedPeriod: { start: addDays(day, -1), end: day }, nmIds: nmIds, limit: nmIds.length, offset: 0 })
        },
        'Аналитика',
        'карточек'
      );
    } catch (error) {
      console.log('Предметы товаров ' + cabinet.name + ': ' + error.message);
      break;
    }
    const products = (data && data.data && data.data.products) || [];
    products.forEach(function (item) {
      const product = (item && item.product) || {};
      if (product.nmId && product.subjectName) {
        subjects[product.nmId] = product.subjectName;
        found = true;
      }
    });
  }
  if (found) saveSubjects(cabinet, subjects, feed);
}

function ordersOfDay(orders, day) {
  return orders.filter(function (order) {
    return String(order.date || '').slice(0, 10) === day;
  });
}

function loadStatOrders(token, dateFrom) {
  const data = limitedFetch(token, STATS_API + '/api/v1/supplier/orders?dateFrom=' + dateFrom, {}, 'Статистика', 'заказов');
  return Array.isArray(data) ? data : [];
}

// Запрос к методу с лимитом «1 в минуту»: на 429 — одна повторная попытка, если WB просит подождать не больше минуты
// (базовый токен — раз в 3 часа — ждать нельзя); на 5XX — одна повторная попытка через 5 с.
function limitedFetch(token, url, options, category, what) {
  const request = { headers: { Authorization: token }, muteHttpExceptions: true };
  Object.keys(options).forEach(function (name) {
    request[name] = options[name];
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = UrlFetchApp.fetch(url, request);
    const code = response.getResponseCode();
    if (code === 200) {
      const text = response.getContentText();
      return text ? JSON.parse(text) : null;
    }
    if (code === 204) return null; // «Нет данных» (так отвечает, например, детализация отчётов реализации)
    if (code === 401 || code === 403) throw new Error('нет данных — токену кабинета нужна категория «' + category + '» (' + code + ')');
    if (code === 429) {
      const headers = response.getHeaders();
      const wait = Number(headers['X-Ratelimit-Retry'] || headers['x-ratelimit-retry']) || 0;
      if (!attempt && wait > 0 && wait <= 65) {
        Utilities.sleep(wait * 1000 + 500);
        continue;
      }
      throw new Error('WB ограничил запросы ' + what + ' (429) — данные будут в следующем отчёте');
    }
    if (code >= 500 && !attempt) {
      Utilities.sleep(5000);
      continue;
    }
    // Причина от WB (detail / message) — в текст ошибки, чтобы её было видно в отчёте.
    let reason = '';
    try {
      const error = JSON.parse(response.getContentText() || '{}');
      reason = error.detail || error.message || error.title || '';
    } catch (parseError) {
      reason = '';
    }
    throw new Error('данные ' + what + ' WB не загрузились (' + code + (reason ? ': ' + String(reason).slice(0, 150) : '') + ')');
  }
  throw new Error('данные ' + what + ' WB не загрузились');
}

// { предмет: число заказов } по ленте: предмет — по nmId из subjects, неизвестный и в «Воронке продаж» — «Артикул N».
function ordersBySubject(orders, subjects) {
  const counts = {};
  orders.forEach(function (order) {
    const subject = subjects[order.nmId] || 'Артикул ' + order.nmId;
    counts[subject] = (counts[subject] || 0) + 1;
  });
  return counts;
}

// Рост заказов — зелёная стрелка, падение — красная, без изменений — белый кружок. Сначала категории с большим числом
// заказов; не поместившиеся — одной строкой.
function categoryOrdersSection(current, previous, day, mode, subjectOf) {
  if (!current.length && !previous.length) return '';
  const now = ordersBySubject(current, subjectOf);
  const before = ordersBySubject(previous, subjectOf);
  const subjects = Object.keys(now);
  Object.keys(before).forEach(function (subject) {
    if (!(subject in now)) subjects.push(subject);
  });
  subjects.sort(function (a, b) {
    return (now[b] || 0) - (now[a] || 0) || (before[b] || 0) - (before[a] || 0) || a.localeCompare(b, 'ru');
  });
  const lines = subjects.slice(0, CATEGORY_LINES).map(function (subject) {
    return ordersChangeLine(escapeHtml(subject), now[subject] || 0, before[subject] || 0);
  });
  const rest = subjects.slice(CATEGORY_LINES);
  if (rest.length) {
    const restNow = rest.reduce(function (sum, subject) {
      return sum + (now[subject] || 0);
    }, 0);
    const restBefore = rest.reduce(function (sum, subject) {
      return sum + (before[subject] || 0);
    }, 0);
    lines.push(ordersChangeLine('ещё ' + rest.length + ' ' + pluralRu(rest.length, ['категория', 'категории', 'категорий']), restNow, restBefore));
  }
  const compare = mode === 'today' ? 'к вчерашнему дню на это же время' : 'к ' + dayLabel(addDays(day, -1));
  return (
    '📦 <b>Заказы по категориям</b> (все, не только с рекламы) ' +
    compare +
    ':\n' +
    ordersChangeLine('<b>Всего</b>', current.length, previous.length) +
    '\n' +
    lines.join('\n')
  );
}

function ordersChangeLine(label, now, before) {
  const icon = now > before ? '🟢⬆️' : now < before ? '🔴⬇️' : '⚪️';
  let change = 'без изменений';
  if (now !== before) {
    const diff = now - before;
    change = 'было ' + num(before) + (before ? ', ' + (diff > 0 ? '+' : '−') + Math.round((Math.abs(diff) / before) * 100) + '%' : '');
  }
  return icon + ' ' + label + ': <b>' + num(now) + '</b> (' + change + ')';
}
