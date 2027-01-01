const test = require('node:test');
const assert = require('node:assert/strict');
const { bulkPriceDefaults, priceForFinal, bulkPricePlan } = require('../public/js/prices/price-bulk');

const row = (nmId, price, discount) => ({ nmId, price, discount, discountedPrice: (price * (100 - discount)) / 100 });
const fields = (price, discount, final) => ({ price, discount, final });

test('окно заполняется общей ценой и скидкой; при разных скидках скидка пустая', () => {
  assert.deepEqual(bulkPriceDefaults([row(1, 1000, 40), row(2, 1000, 40)]), { price: 1000, discount: 40 });
  assert.deepEqual(bulkPriceDefaults([row(1, 1000, 40), row(2, 1000, 50)]), { price: 1000, discount: '' });
  assert.deepEqual(bulkPriceDefaults([row(1, 1000, 40), row(2, 2000, 40)]), { price: '', discount: 0 });
});

test('подбор под окончательную цену: без сдвига, без копеек рядом, с копейками', () => {
  assert.deepEqual(priceForFinal(1000, 600), { price: 1000, discount: 40 });
  assert.deepEqual(priceForFinal(1000, 1000), { price: 1000, discount: 0 });
  // 29 402 × 50% = 14 701 ровно; сдвиг цены до скидки меньше 5%.
  assert.deepEqual(priceForFinal(29984, 14701), { price: 29402, discount: 50 });
  // Без копеек рядом нет: 30 770 × 13% = 4 000,10.
  assert.deepEqual(priceForFinal(29984, 4000), { price: 30770, discount: 87 });
  // Окончательная выше цены до скидки — цена до скидки поднимается.
  assert.deepEqual(priceForFinal(400, 500), { price: 500, discount: 0 });
});

test('окончательная цена выходит ровно в рублях при любых ценах, цена до скидки и скидка — целые', () => {
  for (let base = 300; base < 60000; base += 1237)
    for (let final = 1; final < base * 1.2; final += 173) {
      const { price, discount } = priceForFinal(base, final),
        kopecks = price * (100 - discount) - final * 100;
      assert.ok(Number.isInteger(price) && Number.isInteger(discount) && discount >= 0 && discount <= 99);
      assert.ok(kopecks >= 0 && kopecks < 50, `${base} → ${final}: ${price} − ${discount}%`);
    }
});

test('окончательная цена без цены до скидки: у каждого товара своя цена и своя скидка', () => {
  const plan = bulkPricePlan([row(1, 1000, 10), row(2, 2000, 20)], fields('', '', '500'), 'final');
  assert.deepEqual(
    plan.items.map(item => [item.row.nmId, item.price, item.discount, item.discounted]),
    [
      [1, 1000, 50, 500],
      [2, 2000, 75, 500]
    ]
  );
});

test('окончательная цена с общей ценой до скидки', () => {
  assert.deepEqual(
    bulkPricePlan([row(1, 400, 10), row(2, 2000, 20)], fields('1000', '', '500'), 'final').items.map(item => [item.price, item.discount]),
    [
      [1000, 50],
      [1000, 50]
    ]
  );
});

test('обычный ввод скидки цену до скидки не меняет; неполные и неверные поля отправить нельзя', () => {
  const rows = [row(1, 1000, 10), row(2, 1000, 20)];
  assert.deepEqual(
    bulkPricePlan(rows, fields('1000', '30', ''), 'discount').items.map(item => [item.price, item.discount, item.discounted]),
    [
      [1000, 30, 700],
      [1000, 30, 700]
    ]
  );
  for (const [input, mode, key] of [
    [fields('1000', '', ''), 'discount', 'hint'],
    [fields('', '0', ''), 'discount', 'hint'],
    [fields('1000', '30', ''), 'final', 'hint'],
    [fields('0', '30', ''), 'discount', 'error'],
    [fields('1000', '100', ''), 'discount', 'error'],
    [fields('1000', '1.5', ''), 'discount', 'error'],
    [fields('', '', '-5'), 'final', 'error'],
    [fields('', '', '99.5'), 'final', 'error']
  ]) {
    const result = bulkPricePlan(rows, input, mode);
    assert.equal(result.items.length, 0);
    assert.ok(result[key]);
  }
});
