// --- Общие функции расширения «WB Pulse: цены для акций» ---
// Чистые функции без доступа к браузеру: на странице кабинета их берёт page-hook.js (тот же world MAIN, файл
// подключается первым), в тестах — Node (test/promos.test.js). Ничего не отправляют и не хранят.
(function (root) {
  'use strict';
  // Запрос, который страница цен кабинета делает сама (найдено в DevTools): внутренний метод кабинета, не открытый
  // API WB — документации на него нет, поля взяты из реального ответа.
  const GOODS_PATH = '/ns/dp-api/discounts-prices/suppliers/api/v1/list/goods/filter';
  const GOODS_HOST = 'discounts-prices.wildberries.ru';
  const PAGE_LIMIT = 100;
  // Заголовки, которые ставит приложение кабинета. Без AuthorizeV3 метод отвечает 401 — одних cookie мало.
  // Берутся только они; токен живёт лишь в памяти вкладки на время выгрузки.
  const HEADER_NAMES = { authorizev3: 'AuthorizeV3', 'root-version': 'root-version', 'content-type': 'Content-type' };

  function isGoodsFilterUrl(url) {
    try {
      const target = new URL(String(url), 'https://seller.wildberries.ru');
      return target.hostname === GOODS_HOST && target.pathname === GOODS_PATH;
    } catch {
      return false;
    }
  }
  // Заголовки запроса (Headers, массив пар или объект) → только нужные; без AuthorizeV3 — null.
  function pickHeaders(headers) {
    if (!headers) return null;
    const entries =
      typeof headers.forEach === 'function' && !Array.isArray(headers)
        ? (() => {
            const list = [];
            headers.forEach((value, name) => list.push([name, value]));
            return list;
          })()
        : Array.isArray(headers)
          ? headers
          : Object.entries(headers);
    const result = {};
    for (const [name, value] of entries) {
      const key = HEADER_NAMES[String(name).toLowerCase()];
      if (key) result[key] = String(value);
    }
    if (!result.AuthorizeV3) return null;
    if (!result['Content-type']) result['Content-type'] = 'application/json';
    return result;
  }
  // Тело страницы — как у приложения кабинета, только offset свой.
  function pageBody(offset) {
    return {
      limit: PAGE_LIMIT,
      offset,
      facets: [],
      filterWithoutPrice: false,
      filterWithLeftovers: false,
      filterWithoutCompetitivePrice: false,
      sort: 'price',
      sortOrder: 0
    };
  }
  // Все товары: по 100, до трёх страниц одновременно (у кабинета на 15 000 товаров — 150 страниц), пока страница
  // не придёт неполной. fetchPage(offset) → ответ метода; onProgress(число товаров).
  async function collectGoods(fetchPage, onProgress, options) {
    const settings = Object.assign({ concurrency: 3, maxPages: 1000 }, options || {});
    const goods = [],
      seen = new Set();
    for (let page = 0; page < settings.maxPages; page += settings.concurrency) {
      const offsets = [];
      for (let i = 0; i < settings.concurrency && page + i < settings.maxPages; i++) offsets.push((page + i) * PAGE_LIMIT);
      const responses = await Promise.all(offsets.map(offset => fetchPage(offset)));
      let last = false;
      for (const response of responses) {
        const list = (response && response.data && Array.isArray(response.data.listGoods) && response.data.listGoods) || [];
        for (const good of list) {
          const id = good && good.nmID;
          if (id == null || seen.has(id)) continue;
          seen.add(id);
          goods.push(good);
        }
        if (list.length < PAGE_LIMIT) last = true;
      }
      if (onProgress) onProgress(goods.length);
      if (last) break;
    }
    return goods;
  }
  const first = value => (Array.isArray(value) ? value[0] : value);
  // Только то, что нужно сайту: товар, цены и акции. Остальные поля ответа не передаются.
  function slimGood(good) {
    return {
      nmID: good.nmID,
      vendorCode: good.vendorCode || '',
      title: good.title || '',
      brand: good.brand || '',
      subject: good.subject || '',
      price: first(good.prices),
      discountedPrice: first(good.discountedPrices),
      clubDiscountedPrice: first(good.clubDiscountedPrices),
      discount: good.discount,
      photoUrl: good.photoUrl || '',
      promotions: (Array.isArray(good.promotions) ? good.promotions : []).map(promo => ({
        id: promo.id,
        type: promo.type || '',
        name: promo.name || '',
        planPrice: promo.planPrice,
        entryPrice: promo.entryPrice,
        endDate: promo.endDate || '',
        boosting: promo.boosting,
        advantages: Array.isArray(promo.advantages) ? promo.advantages.map(String) : [],
        notInActionCount: promo.notInActionCount,
        actionUrl: promo.actionUrl || ''
      }))
    };
  }
  // Кабинет, выбранный в кабинете WB: номер — из cookie кабинета (если он там есть), название — из шапки страницы,
  // если найдётся. Только для подписи над таблицей и проверки, что данные не из другого магазина.
  function supplierFromCookies(cookie) {
    const pairs = String(cookie || '')
      .split(';')
      .map(part => part.trim().split('='));
    const get = name => {
      const pair = pairs.find(([key]) => key === name);
      return pair ? decodeURIComponent(pair.slice(1).join('=')) : '';
    };
    return get('x-supplier-id-external') || get('x-supplier-id') || '';
  }

  const api = { GOODS_PATH, GOODS_HOST, PAGE_LIMIT, isGoodsFilterUrl, pickHeaders, pageBody, collectGoods, slimGood, supplierFromCookies };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.__wbPromoCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
