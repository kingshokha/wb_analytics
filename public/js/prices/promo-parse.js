// --- Цены для акций WB: разбор выгрузки расширения и расчёты (страница «Цены и скидки» и тесты) ---
// Выгрузку присылает расширение «WB Pulse: цены для акций» (папка extension/): товары страницы цен кабинета WB с
// акциями. planPrice акции — максимальная цена со скидкой, при которой товар попадает в акцию; флага «участвует»
// в ответе нет, поэтому участвует = цена со скидкой ≤ planPrice. Подключается и обычным <script> (window.WbPromos),
// и в Node (module.exports) — без доступа к браузеру.
(function (root) {
  'use strict';
  // Пустое значение — «нет данных», а не 0: иначе товар без цены считался бы участвующим в акции.
  const num = value => {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  };
  // Участвует ли товар в акции и на сколько рублей цену со скидкой нужно снизить (0 — уже участвует).
  function promoStatus(discountedPrice, planPrice) {
    const price = num(discountedPrice),
      plan = num(planPrice);
    if (price == null || plan == null) return { participates: null, lower: null };
    return { participates: price <= plan, lower: price > plan ? Math.round((price - plan) * 100) / 100 : 0 };
  }
  // Цена до скидки, при которой цена со скидкой (при той же скидке продавца) не выше planPrice: WB считает цену со
  // скидкой как цена × (100 − скидка) / 100, поэтому округляем вниз до целого рубля.
  function priceForPromo(planPrice, discount) {
    const plan = num(planPrice),
      percent = Math.min(99, Math.max(0, num(discount) || 0));
    if (plan == null || plan <= 0) return null;
    return Math.max(1, Math.floor((plan * 100) / (100 - percent) + 1e-9));
  }
  function normalizePromo(promo, discountedPrice) {
    return {
      id: promo.id,
      type: String(promo.type || ''),
      auto: String(promo.type || '') === 'auto-promo',
      name: String(promo.name || 'Акция'),
      planPrice: num(promo.planPrice),
      entryPrice: num(promo.entryPrice),
      endDate: String(promo.endDate || ''),
      boosting: num(promo.boosting),
      advantages: Array.isArray(promo.advantages) ? promo.advantages.map(String) : [],
      notInActionCount: num(promo.notInActionCount),
      actionUrl: /^https:\/\/seller\.wildberries\.ru\//.test(String(promo.actionUrl || '')) ? String(promo.actionUrl) : '',
      ...promoStatus(discountedPrice, promo.planPrice)
    };
  }
  // Товар выгрузки → { nmId, vendorCode, title, …, promotions: [акции с participates и lower] }.
  function normalizeGood(good) {
    const discountedPrice = num(good.discountedPrice);
    return {
      nmId: Number(good.nmID),
      vendorCode: String(good.vendorCode || ''),
      title: String(good.title || ''),
      brand: String(good.brand || ''),
      subject: String(good.subject || ''),
      price: num(good.price),
      discountedPrice,
      clubDiscountedPrice: num(good.clubDiscountedPrice),
      discount: num(good.discount),
      promotions: (Array.isArray(good.promotions) ? good.promotions : []).map(promo => normalizePromo(promo, discountedPrice))
    };
  }
  function normalizeGoods(goods) {
    return (Array.isArray(goods) ? goods : []).filter(good => Number.isFinite(Number(good && good.nmID))).map(normalizeGood);
  }
  // Сводка по товару для столбца: диапазон цен для участия, сколько акций, в скольких участвует, есть ли автоакции.
  function promoSummary(good) {
    const promos = (good && good.promotions) || [];
    if (!promos.length) return null;
    const plans = promos.map(promo => promo.planPrice).filter(value => value != null);
    return {
      count: promos.length,
      inCount: promos.filter(promo => promo.participates).length,
      minPlan: plans.length ? Math.min(...plans) : null,
      maxPlan: plans.length ? Math.max(...plans) : null,
      auto: promos.some(promo => promo.auto)
    };
  }
  // Порядок акций в окне товара: сначала те, что требуют наименьшего изменения цены — уже участвует (0), потом по
  // возрастанию «снизить на»; при равенстве — где больше запас (цена для участия выше); без цены для участия — в конце.
  function promoOrder(a, b) {
    const lower = promo => (promo.lower == null ? Infinity : promo.lower);
    return lower(a) - lower(b) || (b.planPrice ?? -Infinity) - (a.planPrice ?? -Infinity);
  }
  // Доля товаров выбранного на сайте кабинета, которые нашлись в выгрузке: так видно, что в кабинете WB открыт тот же
  // магазин. Считается от товаров сайта: список цен на сайте приходит частями, и любая его часть должна найтись в выгрузке.
  function cabinetOverlap(goods, siteNmIds) {
    const list = Array.isArray(goods) ? goods : [];
    if (!list.length || !siteNmIds || !siteNmIds.size) return null;
    const found = new Set(list.map(good => String(good.nmId)));
    return [...siteNmIds].filter(id => found.has(String(id))).length / siteNmIds.size;
  }

  const api = { promoStatus, priceForPromo, normalizeGood, normalizeGoods, promoSummary, promoOrder, cabinetOverlap };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WbPromos = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
