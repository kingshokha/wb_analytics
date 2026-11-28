const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../extension/promo-core');
const promos = require('../public/js/prices/promo-parse');

// Фикстура: ответ метода list/goods/filter страницы цен кабинета WB — три товара, без реальных токенов и данных.
const FIXTURE = {
  data: {
    listGoods: [
      {
        nmID: 101,
        vendorCode: 'CUP-1',
        title: 'Кружка',
        brand: 'Дом',
        subject: 'Кружки',
        prices: [2000],
        discountedPrices: [1500],
        clubDiscountedPrices: [1450],
        discount: 25,
        photoUrl: 'https://basket.example/101.webp',
        secretField: 'не нужно сайту',
        promotions: [
          {
            id: 7,
            type: 'auto-promo',
            name: 'Распродажа',
            planPrice: 1600,
            entryPrice: 1700,
            endDate: '2026-12-01T20:59:59Z',
            boosting: 30,
            advantages: ['Плашка'],
            notInActionCount: 3,
            actionUrl: 'https://seller.wildberries.ru/dp-promo-calendar?action=7'
          },
          { id: 8, type: 'regular', name: 'Чёрная пятница', planPrice: 1200, endDate: '2026-11-30T20:59:59Z' }
        ]
      },
      { nmID: 102, vendorCode: 'CUP-2', title: 'Кружка 2', prices: [1000], discountedPrices: [900], discount: 10 },
      {
        nmID: 103,
        vendorCode: 'PLATE',
        prices: [3000],
        discountedPrices: [2700],
        discount: 10,
        promotions: [{ id: 9, type: 'auto-promo', name: 'Автоакция', planPrice: 2500, actionUrl: 'https://evil.example/x' }]
      }
    ]
  }
};

test('расширение: запрос страницы цен и только нужные заголовки', () => {
  const base = 'https://discounts-prices.wildberries.ru/ns/dp-api/discounts-prices/suppliers/api/v1';
  assert.equal(core.isGoodsFilterUrl(`${base}/list/goods/filter`), true);
  assert.equal(core.isGoodsFilterUrl(`${base}/nm/add_to_action`), false);
  assert.equal(core.isGoodsFilterUrl('https://evil.example/ns/dp-api/discounts-prices/suppliers/api/v1/list/goods/filter'), false);
  // Headers-подобный объект, массив пар (XMLHttpRequest) и обычный объект; лишние заголовки отбрасываются.
  const headers = new Map([
    ['authorizev3', 'TOKEN'],
    ['Root-Version', 'v2'],
    ['Cookie', 'x']
  ]);
  assert.deepEqual(core.pickHeaders(headers), { AuthorizeV3: 'TOKEN', 'root-version': 'v2', 'Content-type': 'application/json' });
  assert.deepEqual(
    core.pickHeaders([
      ['AuthorizeV3', 'T'],
      ['Content-type', 'application/json']
    ]),
    { AuthorizeV3: 'T', 'Content-type': 'application/json' }
  );
  assert.equal(core.pickHeaders({ 'Content-type': 'application/json' }), null, 'без AuthorizeV3 — не берём');
});

test('расширение: все страницы по 100, повторы убираются, остановка на неполной странице', async () => {
  const total = 230,
    asked = [];
  const goods = await core.collectGoods(async offset => {
    asked.push(offset);
    const list = [];
    for (let i = offset; i < Math.min(total, offset + 100); i++) list.push({ nmID: i + 1 });
    if (offset === 100) list.push({ nmID: 1 });
    return { data: { listGoods: list } };
  });
  assert.equal(goods.length, total);
  assert.deepEqual(asked, [0, 100, 200]);
  assert.deepEqual(core.pageBody(200), {
    limit: 100,
    offset: 200,
    facets: [],
    filterWithoutPrice: false,
    filterWithLeftovers: false,
    filterWithoutCompetitivePrice: false,
    sort: 'price',
    sortOrder: 0
  });
});

test('расширение: наружу — только товар, цены и акции', () => {
  const slim = core.slimGood(FIXTURE.data.listGoods[0]);
  assert.equal(slim.secretField, undefined);
  assert.equal(slim.price, 2000);
  assert.equal(slim.discountedPrice, 1500);
  assert.equal(slim.promotions.length, 2);
  assert.deepEqual(Object.keys(slim.promotions[0]).sort(), [
    'actionUrl',
    'advantages',
    'boosting',
    'endDate',
    'entryPrice',
    'id',
    'name',
    'notInActionCount',
    'planPrice',
    'type'
  ]);
  assert.equal(core.supplierFromCookies('a=1; x-supplier-id-external=abc-123; b=2'), 'abc-123');
  assert.equal(core.supplierFromCookies(''), '');
});

test('сайт: участвует = цена со скидкой ≤ цены для участия, разница и сводка', () => {
  const goods = promos.normalizeGoods(FIXTURE.data.listGoods.map(core.slimGood));
  assert.equal(goods.length, 3);
  const [cup, cup2, plate] = goods;
  assert.equal(cup.promotions[0].participates, true);
  assert.equal(cup.promotions[0].lower, 0);
  assert.equal(cup.promotions[0].auto, true);
  assert.equal(cup.promotions[1].participates, false);
  assert.equal(cup.promotions[1].lower, 300);
  assert.deepEqual(promos.promoSummary(cup), { count: 2, inCount: 1, minPlan: 1200, maxPlan: 1600, auto: true });
  assert.equal(promos.promoSummary(cup2), null, 'без акций — без сводки');
  assert.equal(plate.promotions[0].lower, 200);
  assert.equal(plate.promotions[0].actionUrl, '', 'ссылки не на кабинет WB не показываются');
  // Ровно на границе — участвует.
  assert.deepEqual(promos.promoStatus(1600, 1600), { participates: true, lower: 0 });
  assert.deepEqual(promos.promoStatus(null, 1600), { participates: null, lower: null });
});

test('сайт: порядок акций — сначала наименьшее изменение цены', () => {
  const list = [
    { name: 'снизить на 300', lower: 300, planPrice: 1200 },
    { name: 'нет цены', lower: null, planPrice: null },
    { name: 'участвует, запас 100', lower: 0, planPrice: 1600 },
    { name: 'снизить на 50', lower: 50, planPrice: 1450 },
    { name: 'участвует, запас 400', lower: 0, planPrice: 1900 }
  ];
  assert.deepEqual(
    [...list].sort(promos.promoOrder).map(item => item.name),
    ['участвует, запас 400', 'участвует, запас 100', 'снизить на 50', 'снизить на 300', 'нет цены']
  );
});

test('сайт: цена до скидки для участия и проверка кабинета', () => {
  // 1200 ₽ со скидкой 25% → до скидки не больше 1600 ₽; 2500 ₽ при 10% → 2777 ₽ (2777 × 0,9 = 2499,3 ≤ 2500).
  assert.equal(promos.priceForPromo(1200, 25), 1600);
  assert.equal(promos.priceForPromo(2500, 10), 2777);
  assert.ok(2777 * 0.9 <= 2500 && 2778 * 0.9 > 2500);
  assert.equal(promos.priceForPromo(0, 10), null);
  const goods = promos.normalizeGoods(FIXTURE.data.listGoods);
  assert.equal(promos.cabinetOverlap(goods, new Set(['101', '102'])), 1);
  assert.equal(promos.cabinetOverlap(goods, new Set(['555', '556'])), 0, 'в кабинете WB открыт другой магазин');
  assert.equal(promos.cabinetOverlap(goods, new Set()), null);
});
