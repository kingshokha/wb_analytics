// --- Агент по рекламе: цель по прибыли — лист «Агент — товары», допустимый ДРР товара и кампании ---
// Допустимый ДРР товара, % = 100 − расходы WB % − налог % − (закупка + сборка) / средняя цена заказа × 100 − желаемая прибыль %.
// Средняя цена заказа = сумма заказов / заказы товара по рекламной статистике за 7 полных дней (fullstats, days[].apps[].nms[]);
// если заказов за неделю не было — берётся прежняя цена из листа. Цель кампании — средний допустимый ДРР её товаров,
// взвешенный по заказам товаров в этой кампании за 7 дней (без заказов — простое среднее). Товары без закупки не учитываются.
// Столбцы пользователя: закупка, сборка и свои проценты товара (пусто — общие из листа «Агент»). Агент заполняет
// кабинет, название, цену, допустимый ДРР и время; строки не удаляет. Ключ строки — артикул WB (он уникален во всём WB).

const AGENT_PRODUCTS_SHEET = 'Агент — товары';
const AGENT_PRODUCT_HEADERS = ['Кабинет', 'Артикул WB', 'Название', 'Закупка, ₽', 'Сборка, ₽', 'Расходы WB, %', 'Налог, %', 'Желаемая прибыль, %', 'Средняя цена заказа, ₽', 'Допустимый ДРР, %', 'Обновлено'];

function profitMode(settings) {
  return /^приб/i.test(String(settings['Ставки: цель'] || '').trim());
}

// Допустимый ДРР по строке листа (массив значений) и цене; null — если не хватает закупки или цены.
function allowedDrr(row, price, settings) {
  const cost = numberOrNull(row[3]);
  if (cost == null || !(price > 0)) return null;
  const assembly = numberOrNull(row[4]) || 0;
  const own = function (index, key) {
    const value = row[index] === '' || row[index] == null ? NaN : Number(String(row[index]).replace(',', '.').replace(/\s/g, ''));
    return isFinite(value) ? value : settingNumber(settings, key);
  };
  const value = 100 - own(5, 'Прибыль: расходы WB, % от цены') - own(6, 'Прибыль: налог, %') - ((cost + assembly) / price) * 100 - own(7, 'Прибыль: желаемая прибыль, %');
  return round2(value);
}

// Обновляет лист товаров кабинета и возвращает { nmId: допустимый ДРР } (только товары, где его можно посчитать).
function syncAgentProducts(cabinetName, adverts, nmStats, settings, weekDates) {
  const sheet = agentBook().getSheetByName(AGENT_PRODUCTS_SHEET);
  const width = AGENT_PRODUCT_HEADERS.length;
  const rows = sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, width).getValues() : [];
  const index = {};
  rows.forEach(function (row, i) {
    if (row[1] !== '') index[String(row[1]).trim()] = i;
  });
  const names = {};
  adverts.forEach(function (advert) {
    advert.nms.forEach(function (nm) {
      names[String(nm.nmId)] = names[String(nm.nmId)] || '';
    });
  });
  Object.keys(nmStats).forEach(function (nmId) {
    if (names[nmId] != null || index[nmId] != null) names[nmId] = nmStats[nmId].name || names[nmId] || '';
  });
  const now = new Date();
  const fresh = [];
  const allowed = {};
  let touched = false;
  Object.keys(names).forEach(function (nmId) {
    const week = emptyStats();
    const product = nmStats[nmId];
    if (product)
      Object.keys(product.byCampaign).forEach(function (id) {
        addStats(week, sumDates(product.byCampaign[id], weekDates));
      });
    const at = index[nmId];
    const row = at == null ? [cabinetName, Number(nmId), names[nmId], '', '', '', '', '', '', '', now] : rows[at];
    const price = week.orders > 0 && week.sum_price > 0 ? round2(week.sum_price / week.orders) : numberOrNull(row[8]);
    const drr = allowedDrr(row, price, settings);
    if (drr != null) allowed[nmId] = drr;
    row[0] = cabinetName;
    if (names[nmId]) row[2] = names[nmId];
    row[8] = price == null ? '' : price;
    row[9] = drr == null ? '' : drr;
    row[10] = now;
    if (at == null) fresh.push(row);
    else touched = true;
  });
  // Пишем только столбцы агента — закупку, сборку и проценты пользователя не трогаем.
  if (touched && rows.length) {
    sheet.getRange(2, 1, rows.length, 1).setValues(rows.map(function (row) { return [row[0]]; }));
    sheet.getRange(2, 3, rows.length, 1).setValues(rows.map(function (row) { return [row[2]]; }));
    sheet.getRange(2, 9, rows.length, 3).setValues(rows.map(function (row) { return [row[8], row[9], row[10]]; }));
  }
  if (fresh.length) sheet.getRange(sheet.getLastRow() + 1, 1, fresh.length, width).setValues(fresh);
  return allowed;
}

// { id кампании: { value, products } } — цель по прибыли для кампаний, где хотя бы у одного товара есть допустимый ДРР.
function campaignProfitTargets(ctx, allowed) {
  const targets = {};
  ctx.adverts.forEach(function (advert) {
    const id = String(advert.advertId);
    let weighted = 0;
    let weight = 0;
    let plain = 0;
    let count = 0;
    advert.nms.forEach(function (nm) {
      const value = allowed[String(nm.nmId)];
      if (value == null) return;
      const product = ctx.nmStats[nm.nmId];
      const orders = product && product.byCampaign[id] ? sumDates(product.byCampaign[id], ctx.weekDates).orders : 0;
      weighted += value * orders;
      weight += orders;
      plain += value;
      count++;
    });
    if (count) targets[id] = { value: round2(weight ? weighted / weight : plain / count), products: count };
  });
  return targets;
}

// Цель кампании: своя (лист «Агент — кампании») → по прибыли (если включена) → общая.
function targetInfo(ctx, id) {
  const option = ctx.options[id] || {};
  if (option.targetDrr) return { value: option.targetDrr, label: 'цель кампании' };
  if (ctx.profitTargets && ctx.profitTargets[id]) return { value: ctx.profitTargets[id].value, label: 'цель по прибыли' };
  return { value: settingNumber(ctx.settings, 'Ставки: целевой ДРР, %'), label: 'общая цель' };
}

function targetText(target) {
  return (
    decimal(target.value, target.value % 1 ? 1 : 0).replace('-', '−') + '% (' + target.label + ')' +
    (target.value <= 0 ? ' — при такой цене и закупке реклама не окупается, проверьте цену и закупку на листе «Агент — товары»' : '')
  );
}

// Строки «артикул - закупка - сборка» (как в файле Закуп.txt). Окно ввода Google однострочное: переносы при вставке
// становятся пробелами или пропадают совсем («…50.00200724819 - …»). Поэтому разбор идёт по шаблону, а у цен не больше
// двух знаков после точки — иначе следующий артикул приклеился бы к сборке. Возвращает [{ nm, cost, assembly }].
function parseCosts(text) {
  const result = [];
  const pattern = /(\d{5,})\s*[-–—]\s*(\d+(?:[.,]\d{1,2})?)\s*[-–—]\s*(\d+(?:[.,]\d{1,2})?)/g;
  let match;
  while ((match = pattern.exec(String(text)))) result.push({ nm: match[1], cost: Number(match[2].replace(',', '.')), assembly: Number(match[3].replace(',', '.')) });
  return result;
}

// Меню: вставить закупку текстом. Существующим товарам меняются только закупка и сборка, новые дописываются в конец.
function menuAgentImportCosts() {
  const ui = SpreadsheetApp.getUi();
  ensureAgentSheets();
  const text = askText('Закупка и сборка', 'Вставьте строки вида «артикул - закупка - сборка», например:\n198831669 - 130.00 - 50.00\n200724819 - 140.00 - 50.00');
  if (!text) return;
  const costs = parseCosts(text);
  if (!costs.length) return ui.alert('Не нашёл ни одной строки вида «артикул - закупка - сборка».');
  const plan = planCosts(costs);
  if (plan.changes.length) {
    const answer = ui.alert('Закупка и сборка', 'Найдено строк: ' + costs.length + '. У ' + plan.changes.length + ' товаров на листе закупка или сборка изменятся, новых товаров: ' + plan.fresh.length + '. Продолжить?', ui.ButtonSet.YES_NO);
    if (answer !== ui.Button.YES) return;
  }
  applyCosts(plan);
  ui.alert('Готово: изменено ' + plan.changes.length + ', добавлено ' + plan.fresh.length + '. Допустимый ДРР посчитается при следующей ежедневной проверке агента (или «Проверить сейчас»).');
}

// Что изменит загрузка закупки: changes — товары листа с другой закупкой или сборкой (before — прежние значения),
// fresh — новые товары (повторы в тексте — один раз). Лист не меняет.
function planCosts(costs) {
  const sheet = agentBook().getSheetByName(AGENT_PRODUCTS_SHEET);
  const width = AGENT_PRODUCT_HEADERS.length;
  const rows = sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, width).getValues() : [];
  const index = {};
  rows.forEach(function (row, i) {
    if (row[1] !== '') index[String(row[1]).trim()] = i;
  });
  const changes = costs
    .filter(function (item) {
      const at = index[item.nm];
      return at != null && (numberOrNull(rows[at][3]) !== (item.cost || null) || (numberOrNull(rows[at][4]) || 0) !== item.assembly);
    })
    .map(function (item) {
      const row = rows[index[item.nm]];
      return { nm: item.nm, cost: item.cost, assembly: item.assembly, row: index[item.nm] + 2, before: [row[3], row[4]] };
    });
  const fresh = costs.filter(function (item, i) {
    return index[item.nm] == null && costs.map(function (c) { return c.nm; }).indexOf(item.nm) === i;
  });
  return { sheet: sheet, changes: changes, fresh: fresh };
}

// Записывает план: существующим товарам — только закупку и сборку, новые — в конец листа. Строки не удаляются.
function applyCosts(plan) {
  const sheet = plan.sheet;
  plan.changes.forEach(function (item) {
    sheet.getRange(item.row, 4, 1, 2).setValues([[item.cost, item.assembly]]);
  });
  if (plan.fresh.length)
    sheet.getRange(sheet.getLastRow() + 1, 1, plan.fresh.length, AGENT_PRODUCT_HEADERS.length).setValues(
      plan.fresh.map(function (item) { return ['', Number(item.nm), '', item.cost, item.assembly, '', '', '', '', '', '']; })
    );
}
