import test from 'node:test'; import assert from 'node:assert/strict';
import { paginate, stockKinds, kindKey } from '../src/lib/stockSheet.js';
import { RULES } from '../src/lib/fixJump.js';
const row = (category, model, qty, kind = 'local') => ({ category, model, qty_available: qty, warehouse_kind: kind });
test('只列本地仓有货的，同型号合并，按最少片数过滤', () => {
  const k = stockKinds([row('LCD', 'BG6M', 3), row('LCD', 'bg6m ', 4), row('LCD', 'X1', 0), row('LCD', 'F1', 9, 'fob'), row('BATTERY', 'B', 1)]);
  assert.deepEqual(k.map((x) => [x.cat, x.list.length, x.n]).sort(), [['BATTERY', 1, 1], ['LCD', 1, 7]]);
  assert.deepEqual(stockKinds([row('LCD', 'A', 4), row('LCD', 'B', 40)], 10)[0].list.map((x) => x.model), ['B']);
});
test('分页不丢不重，断栏的品牌重新写名字，一栏不超高', () => {
  const gs = [{ brand: 'A', list: Array.from({ length: 130 }, (_, i) => ({ model: 'A' + i, n: 1 })) }, { brand: 'B', list: Array.from({ length: 5 }, (_, i) => ({ model: 'B' + i, n: 1 })) }];
  const pg = paginate(gs, 20, 3); const all = pg.flat(2).filter((x) => x.model).map((x) => x.model);
  assert.equal(all.length, 135); assert.equal(new Set(all).size, 135);
  for (const c of pg.flat()) { assert.ok(c[0].brand && !c[0].model); assert.ok(c.length <= 20); }
});
test('BACK COVER 不会认成屏；报错认得出去哪解', () => {
  assert.equal(kindKey('BACK COVER'), 'back'); assert.equal(kindKey('LCD'), 'lcd'); assert.equal(kindKey('CHARGING BOARD'), 'chg'); assert.equal(kindKey('小件辅料'), 'oth');
  const go = (t) => RULES.find(([re]) => re.test(t))?.[1];
  assert.equal(go('这位客户超账期 3 天，先收款或申请放行'), 'debt'); assert.equal(go('新客户第一次出货要中方放行'), 'first'); assert.equal(go('有行改价等中方批'), 'approve'); assert.equal(go('请拍一张找货现场照片'), undefined);
});
