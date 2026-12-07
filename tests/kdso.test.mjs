import test from 'node:test'; import assert from 'node:assert/strict';
import { KD_SO_HEAD, KD_SO_LINE, kdSoRows, kdSoMissing, KD_SO_FIXED } from '../src/lib/kdSalesOrder.js';
test('金蝶销售订单模板 = 48 列，单据编号在第 5 列', () => { assert.equal(KD_SO_HEAD.length + KD_SO_LINE.length, 48); assert.equal(KD_SO_HEAD[4][0], 'billno'); assert.equal(KD_SO_LINE[0][0], 'producttype'); });
test('同一张单只有第一行带单头；现金客户 = 现销', () => {
  const L = [{ biz_no: 'CISO261207001', order_date: '2026-12-07T10:00:00Z', customer_code: 'CI0045', currency: 'XOF', cash: true, code: '12704498', qty: 147, unit_price: 3400 },
    { biz_no: 'CISO261207001', order_date: '2026-12-07T10:00:00Z', customer_code: 'CI0045', currency: 'XOF', cash: true, code: '12704161', qty: 53, unit_price: 3400 },
    { biz_no: 'CISO261207002', order_date: '2026-12-07', customer_code: 'CI0024', currency: 'XOF', cash: false, code: '174C0549', qty: 200, unit_price: 3300 }];
  const r = kdSoRows(L, { country: 'CI' });
  assert.equal(r.length, 3); assert.equal(r[0].length, 48);
  assert.equal(r[0][4], 'CISO261207001'); assert.equal(r[0][2], '现销'); assert.equal(r[0][5], '2026-12-07'); assert.equal(r[0][6], '暂存'); assert.equal(r[0][17], 'CI0045'); assert.equal(r[0][21], 'CI');
  assert.equal(r[1][4], null); assert.equal(r[1][17], null); assert.equal(r[1][28], 53); assert.equal(r[1][34], '12704161');
  assert.equal(r[2][4], 'CISO261207002'); assert.equal(r[2][2], '赊销'); assert.equal(r[2][29], 3300);
});
test('没填的必填固定值会被点名', () => { assert.equal(kdSoMissing(KD_SO_FIXED).length, 4); assert.equal(kdSoMissing({ ...KD_SO_FIXED, country: 'a', biz2: 'b', signature: 'c', dept: 'd' }).length, 0); });
