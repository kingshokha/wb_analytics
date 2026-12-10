// --- Телеграм-бот WB: отчёт по рекламе кабинета за день — данные из WB API и текст сообщения ---
// Методы (раздел «Продвижение», https://dev.wildberries.ru/api/swagger/yaml/ru/08-promotion.yaml, сверено 06.12.2026):
// - GET /api/advert/v3/adverts?statuses=9,11&limit=50&next= — кампании: advertId, status, settings.name; страницы по next,
//   пока он не пустой. 5 запросов в секунду.
// - GET /adv/v1/upd?from&to — документы списания (campName, advertStatus): по ним находятся кампании, которые тратили
//   за последние дни, но уже завершены (статус 7). Период 1–31 день, 1 запрос в секунду.
// - GET /adv/v3/fullstats?ids&beginDate&endDate — статистика по дням: views, clicks, sum (затраты), atbs (корзины), orders,
//   sum_price (сумма заказов). До 50 кампаний, период до 31 дня, только статусы 7, 9, 11; 3 запроса в минуту (раз в 20 с).
//   Расход за день берётся отсюда (sum), а не из upd: upd — документы списания, WB выставляет их кусками (например,
//   по 1 000 ₽), и за сегодня они отстают. Проверено 06.12.2026: sum за 05.12 совпадает с суммой upd за 05.12 с точностью
//   до округления.
// - POST /api/advert/v2/budget { advertIds } — остаток бюджета (total, рубли) для статусов 4, 9, 11; до 50 кампаний,
//   20 запросов в минуту (интервал 3 с).
// Даты статистики WB — по Москве.

const ADV_API = 'https://advert-api.wildberries.ru';
const STATUS_ICON = { 4: '🆕', 7: '⏹', 9: '▶️', 11: '⏸' };
const STAT_FIELDS = ['views', 'clicks', 'sum', 'atbs', 'orders', 'sum_price'];
const MIN_SHOWN_SPEND = 50; // ₽: кампании с меньшим расходом за день в дневном отчёте не расписываются
const WEEKDAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

// method — необязательно: по умолчанию GET без тела и POST с телом (агент передаёт 'patch' для ставок).
function wbFetch(token, url, body, method) {
  const options = { method: method || (body ? 'post' : 'get'), headers: { Authorization: token }, muteHttpExceptions: true };
  if (body) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(body);
  }
  const path = url.replace(/^https:\/\/[^/]+/, '').split('?')[0];
  for (let attempt = 0; attempt < 4; attempt++) {
    const response = UrlFetchApp.fetch(url, options);
    const code = response.getResponseCode();
    const text = response.getContentText();
    if (code === 204) return null;
    if (code === 429 || code >= 500) {
      Utilities.sleep(code === 429 ? 21000 : 5000);
      continue;
    }
    if (code === 401) throw new Error('WB: токен не подходит или истёк (401, ' + path + ')');
    if (code === 403)
      throw new Error('WB: у токена нет доступа (403, ' + path + '). Нужна категория «Продвижение», для действий агента — с правом записи. ' + text.slice(0, 150));
    if (code >= 400) throw new Error('WB ' + code + ' ' + path + ': ' + text.slice(0, 200));
    return text ? JSON.parse(text) : null;
  }
  throw new Error('WB не ответил: ' + path);
}

// Отчёт по всем кабинетам: одно сообщение на кабинет, каждому получателю (по умолчанию — всем из TG_CHATS).
// mode: yesterday / today / week (недельный — bot-weekly.gs).
// Отчёт кабинета собирается один раз. Ошибка одного кабинета или одного получателя не мешает остальным.
function sendReports(mode, source, recipients) {
  const token = botProps().getProperty('TG_TOKEN');
  const chats = recipients || getChats();
  if (!token) throw new Error('Бот не подключён: Бот → Подключить бота.');
  if (!chats.length) throw new Error('Нет получателей: нажмите «Старт» в боте в течение 30 минут после «Подключить бота» или «Добавить получателя».');
  const cabinets = getCabinets();
  if (!cabinets.length) throw new Error('Нет кабинетов: Бот → Добавить кабинет (токен WB).');
  const sendAll = function (text) {
    const failed = [];
    chats.forEach(function (chat) {
      try {
        sendText(token, chat.id, text);
      } catch (error) {
        failed.push(chat.name + ' — ' + error.message);
      }
    });
    return failed;
  };
  cabinets.forEach(function (cabinet) {
    let report = null;
    try {
      report = mode === 'week' ? buildWeeklyReport(cabinet) : buildReport(cabinet, mode);
    } catch (error) {
      const failed = sendAll('⚠️ <b>' + escapeHtml(cabinet.name) + '</b>: не удалось собрать отчёт — ' + escapeHtml(error.message));
      appendLog([new Date(), cabinet.name, { today: 'сегодня', week: 'неделя' }[mode] || 'вчера','', '', '', '', '', source, 'ошибка: ' + error.message + (failed.length ? '; не доставлено: ' + failed.join('; ') : '')]);
      return;
    }
    const failed = sendAll(report.text);
    const t = report.totals;
    appendLog([
      new Date(),
      cabinet.name,
      report.day,
      round2(t.sum),
      t.orders,
      round2(t.sum_price),
      t.sum_price ? round2((t.sum / t.sum_price) * 100) : '',
      report.spenders,
      source,
      failed.length ? 'не доставлено: ' + failed.join('; ') : 'отправлен (' + chats.length + ')'
    ]);
  });
}

function buildReport(cabinet, mode) {
  const today = moscowDate();
  const day = mode === 'today' ? today : addDays(today, -1);
  const from = addDays(day, -7);
  const weekDays = [];
  for (let i = 7; i >= 1; i--) weekDays.push(addDays(day, -i));

  const campaigns = loadCampaigns(cabinet.token, from, day);
  const ids = Object.keys(campaigns);
  const nmStats = {};
  const stats = loadStats(cabinet.token, ids, from, day, nmStats);
  const budgets = loadBudgets(
    cabinet.token,
    ids.filter(function (id) {
      return [4, 9, 11].indexOf(campaigns[id].status) >= 0;
    })
  );

  const totals = emptyStats();
  const week = emptyStats();
  const rows = ids.map(function (id) {
    const byDate = stats[id] || {};
    const current = byDate[day] || emptyStats();
    const weekSum = emptyStats();
    weekDays.forEach(function (date) {
      addStats(weekSum, byDate[date]);
    });
    addStats(totals, current);
    addStats(week, weekSum);
    return { id: id, campaign: campaigns[id], stat: current, avgSpend: weekSum.sum / 7, budget: budgets[id] };
  });

  const spenders = rows
    .filter(function (row) {
      return row.stat.sum >= 1;
    })
    .sort(function (a, b) {
      return b.stat.sum - a.stat.sum;
    });

  const lines = [];
  const title =
    mode === 'today'
      ? 'за сегодня, ' + dayLabel(day) + ' (на ' + Utilities.formatDate(new Date(), 'Europe/Moscow', 'HH:mm') + ' МСК)'
      : 'за ' + dayLabel(day);
  lines.push('📊 <b>' + escapeHtml(cabinet.name) + '</b> — реклама ' + title);

  if (!spenders.length) {
    lines.push('Расходов на рекламу не было.');
  } else {
    const compare = mode === 'today' ? '' : trend(totals.sum, week.sum / 7, ' к среднему за 7 дн.: ' + rub(week.sum / 7));
    lines.push(
      [
        '💸 Расход: <b>' + rub(totals.sum) + '</b>' + compare,
        '👁 Показы ' + num(totals.views) + ' · Клики ' + num(totals.clicks) + ' · CTR ' + percent(totals.clicks, totals.views) + ' · CPC ' + cpc(totals),
        '🛒 Корзины ' + num(totals.atbs) + ' · Заказы ' + num(totals.orders) + (mode === 'today' ? '' : trend(totals.orders, week.orders / 7, '')) +
          ' на ' + rub(totals.sum_price) + ' · ДРР ' + percent(totals.sum, totals.sum_price)
      ].join('\n')
    );
    // Кампании с расходом меньше MIN_SHOWN_SPEND не расписываются — только их число и сумма одной строкой (в итогах
    // выше они учтены).
    const shown = spenders.filter(function (row) {
      return row.stat.sum >= MIN_SHOWN_SPEND;
    });
    const small = spenders.length - shown.length;
    const smallSum = spenders.reduce(function (sum, row) {
      return sum + (row.stat.sum < MIN_SHOWN_SPEND ? row.stat.sum : 0);
    }, 0);
    if (shown.length) lines.push('<b>Кампании с расходом от ' + rub(MIN_SHOWN_SPEND) + ' (' + shown.length + '):</b>');
    shown.forEach(function (row) {
      const s = row.stat;
      lines.push(
        (STATUS_ICON[row.campaign.status] || '•') + ' <b>' + escapeHtml(row.campaign.name || 'Без названия') + '</b> · <code>' + row.id + '</code>\n' +
          rub(s.sum) + ' · показы ' + num(s.views) + ' · клики ' + num(s.clicks) + ' · CTR ' + percent(s.clicks, s.views) + ' · CPC ' + cpc(s) + '\n' +
          'корзины ' + num(s.atbs) + ' · заказы ' + num(s.orders) + (s.orders ? ' на ' + rub(s.sum_price) : '') + ' · ДРР ' + percent(s.sum, s.sum_price) +
          (row.budget != null ? ' · бюджет ' + rub(row.budget) : '')
      );
    });
    if (small)
      lines.push(
        '<i>Ещё ' + small + ' ' + pluralRu(small, ['кампания', 'кампании', 'кампаний']) + ' с расходом меньше ' + rub(MIN_SHOWN_SPEND) + ' — всего ' + rub(smallSum) + ', не показаны.</i>'
      );
  }

  const noOrders = spenders.filter(function (row) {
    return !row.stat.orders && row.stat.sum >= MIN_SHOWN_SPEND;
  });
  if (noOrders.length)
    lines.push(
      '⚠️ <b>Расход без заказов:</b>\n' +
        noOrders
          .map(function (row) {
            return '• ' + escapeHtml(row.campaign.name || row.id) + ' — ' + rub(row.stat.sum);
          })
          .join('\n')
    );

  // Бюджет на исходе: активная кампания, остатка меньше чем на день по среднему расходу за 7 дней.
  const low = rows.filter(function (row) {
    return row.campaign.status === 9 && row.budget != null && row.avgSpend >= 1 && row.budget < row.avgSpend;
  });
  if (low.length)
    lines.push(
      '💰 <b>Бюджет на исходе:</b>\n' +
        low
          .map(function (row) {
            return '• ' + escapeHtml(row.campaign.name || row.id) + ' — ' + rub(row.budget) + ' (расход ~' + rub(row.avgSpend) + ' в день)';
          })
          .join('\n')
    );

  // На паузе с нулевым бюджетом, хотя за неделю тратили: так WB останавливает кампанию, когда бюджет кончился.
  const stopped = rows.filter(function (row) {
    return row.campaign.status === 11 && row.budget === 0 && (row.avgSpend >= 1 || row.stat.sum >= 1);
  });
  if (stopped.length)
    lines.push(
      '⏸ <b>На паузе, бюджет 0 ₽</b> (тратили за последнюю неделю):\n' +
        stopped
          .map(function (row) {
            return '• ' + escapeHtml(row.campaign.name || row.id) + ' · <code>' + row.id + '</code>';
          })
          .join('\n')
    );

  // Заказы по категориям к предыдущему дню, изменения СПП с прошлого отчёта и — в отчёте за вчера — чистая прибыль
  // (bot-categories.gs, bot-spp.gs, bot-profit.gs). Для прибыли — расход на рекламу за день по товарам.
  const adByNm = {};
  Object.keys(nmStats).forEach(function (nmId) {
    const byCampaign = nmStats[nmId].byCampaign;
    Object.keys(byCampaign).forEach(function (id) {
      const spend = byCampaign[id][day] ? byCampaign[id][day].sum : 0;
      if (spend) adByNm[nmId] = (adByNm[nmId] || 0) + spend;
    });
  });
  categorySections(cabinet, day, mode, mode === 'today' ? null : adByNm).forEach(function (section) {
    lines.push(section);
  });

  return { text: lines.join('\n\n'), totals: totals, spenders: spenders.length, day: day };
}

// Кампании: действующие и на паузе — из списка кампаний; завершённые, но тратившие в эти дни, — из документов списания.
function loadCampaigns(token, from, to) {
  const campaigns = {};
  let next = '';
  for (let page = 0; page < 200; page++) {
    const data = wbFetch(token, ADV_API + '/api/advert/v3/adverts?statuses=9,11&limit=50' + (next ? '&next=' + encodeURIComponent(next) : '')) || {};
    (data.adverts || []).forEach(function (item) {
      campaigns[String(item.advertId)] = { name: (item.settings && item.settings.name) || '', status: Number(item.status) };
    });
    next = data.next || '';
    if (!next) break;
  }
  const upd = wbFetch(token, ADV_API + '/adv/v1/upd?from=' + from + '&to=' + to) || [];
  upd.forEach(function (item) {
    const id = String(item.advertId);
    const status = Number(item.advertStatus);
    if (!campaigns[id] && [7, 9, 11].indexOf(status) >= 0) campaigns[id] = { name: item.campName || '', status: status };
    else if (campaigns[id] && !campaigns[id].name) campaigns[id].name = item.campName || '';
  });
  return campaigns;
}

// { id: { 'ГГГГ-ММ-ДД': метрики } } за период. Пачки по 50 кампаний, между запросами — 20,5 с (лимит WB).
// nmStats (необязательно) заполняется статистикой по товарам: { nmId: { name, byCampaign: { id: { дата: метрики } } } } —
// из days[].apps[].nms[] (поля те же: views, clicks, sum, atbs, orders, sum_price; плюс nmId и name).
function loadStats(token, ids, from, to, nmStats) {
  const stats = {};
  for (let offset = 0; offset < ids.length; offset += 50) {
    if (offset) Utilities.sleep(20500);
    const chunk = ids.slice(offset, offset + 50);
    const data = wbFetch(token, ADV_API + '/adv/v3/fullstats?ids=' + chunk.join(',') + '&beginDate=' + from + '&endDate=' + to) || [];
    data.forEach(function (item) {
      const id = String(item.advertId);
      const byDate = (stats[id] = stats[id] || {});
      (item.days || []).forEach(function (dayStat) {
        const date = String(dayStat.date || '').slice(0, 10);
        byDate[date] = addStats(byDate[date] || emptyStats(), dayStat);
        if (!nmStats) return;
        (dayStat.apps || []).forEach(function (app) {
          (app.nms || []).forEach(function (nm) {
            const product = (nmStats[nm.nmId] = nmStats[nm.nmId] || { name: '', byCampaign: {} });
            if (nm.name) product.name = nm.name;
            const days = (product.byCampaign[id] = product.byCampaign[id] || {});
            days[date] = addStats(days[date] || emptyStats(), nm);
          });
        });
      });
    });
  }
  return stats;
}

function loadBudgets(token, ids) {
  const budgets = {};
  for (let offset = 0; offset < ids.length; offset += 50) {
    if (offset) Utilities.sleep(3100);
    const data = wbFetch(token, ADV_API + '/api/advert/v2/budget', { advertIds: ids.slice(offset, offset + 50).map(Number) }) || {};
    (data.adverts || []).forEach(function (item) {
      if (item && item.advertId != null && item.total != null) budgets[String(item.advertId)] = Number(item.total);
    });
  }
  return budgets;
}

function emptyStats() {
  const stat = {};
  STAT_FIELDS.forEach(function (field) {
    stat[field] = 0;
  });
  return stat;
}

function addStats(target, source) {
  if (source)
    STAT_FIELDS.forEach(function (field) {
      target[field] += Number(source[field]) || 0;
    });
  return target;
}

function moscowDate() {
  return Utilities.formatDate(new Date(), 'Europe/Moscow', 'yyyy-MM-dd');
}

function addDays(date, days) {
  const value = new Date(date + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function dayLabel(date) {
  const value = new Date(date + 'T00:00:00Z');
  return date.slice(8, 10) + '.' + date.slice(5, 7) + ', ' + WEEKDAYS[value.getUTCDay()];
}

// 1 кампания, 3 кампании, 5 кампаний: forms — [одна, две-четыре, пять].
function pluralRu(n, forms) {
  const tens = n % 100;
  const ones = n % 10;
  if (tens >= 11 && tens <= 14) return forms[2];
  if (ones === 1) return forms[0];
  return ones >= 2 && ones <= 4 ? forms[1] : forms[2];
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function num(value) {
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

function decimal(value, digits) {
  return value.toFixed(digits).replace('.', ',');
}

function rub(value) {
  return num(value) + ' ₽';
}

function percent(part, whole) {
  return whole ? decimal((part / whole) * 100, 1) + '%' : '—';
}

function cpc(stat) {
  return stat.clicks ? decimal(stat.sum / stat.clicks, 1) + ' ₽' : '—';
}

function trend(value, average, suffix) {
  if (!average) return '';
  const change = Math.round((value / average - 1) * 100);
  return ' (' + (change > 0 ? '↑' : change < 0 ? '↓' : '=') + Math.abs(change) + '%' + suffix + ')';
}

function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
