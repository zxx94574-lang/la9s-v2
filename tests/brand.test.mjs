import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brandName, byBrand } from '../src/lib/brand.js';
test('按型号写法认品牌；档案填了的优先；拿不准的归其他', () => {
  for (const [m, b] of [['SS A10S', 'SAMSUNG'], ['EB-BA146ABY', 'SAMSUNG'], ['AA 11 GREEN', 'IPHONE'], ['AA _8', 'IPHONE'], ['IPO 6P', 'IPHONE'], ['HW Y7 2018', 'HUAWEI'], ['HB356687ECW', 'HUAWEI'], ['REDMI 9POWER', 'XIAOMI'], ['BN30', 'XIAOMI'], ['BM3L', 'XIAOMI'],
    ['X6882', 'INFINIX'], ['KD7', 'TECNO'], ['BG6M', 'TECNO'], ['ORG  BG6M/X6525', 'TECNO'], ['TECNO BE7POP6', 'TECNO'], ['OP A15(2020)', 'OPPO'], ['A04', '其他'], ['S13', '其他'], ['1.77 16PIN SMALL', '其他']]) assert.equal(brandName({ model: m }), b, m);
  assert.equal(brandName({ model: 'A04', brand: 'samsung' }), 'SAMSUNG');
});
test('品牌按库存排，品牌里面也按库存排，其他在最后', () => {
  const P = (model, s) => ({ model, s }); const g = byBrand([P('A04', 999), P('SS A1', 5), P('KD7', 3), P('KD6', 30), P('SS A2', 9)], (p) => p.s);
  assert.deepEqual(g.map((x) => x.brand), ['TECNO', 'SAMSUNG', '其他']); assert.deepEqual(g[0].list.map((p) => p.model), ['KD6', 'KD7']); assert.deepEqual(g[1].list.map((p) => p.model), ['SS A2', 'SS A1']);
});
