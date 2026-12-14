// 622：搜型号 / 编码 / 通用机型（几个词都要在；忽略大小写空格横杠括号）+ 两种表的解析
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prodHit, compatHits } from '../src/lib/compat.js';
import { compatFromPoRows, compatFromTableRows } from '../src/lib/compatImport.js';

const p = { model: 'BG6M', code: '174C0682', shared_models: ['infinix Smart8（X6525B）', 'infinix Smart8Pro（X6525B）', 'Tecno Spark Go 2024（BG6）'] };
for (const q of ['infinix', 'Smart8', 'X6525B', 'x6525b', 'infinix smart8', '8Pro', 'spark go 2024', 'SPARKGO2024', 'bg6m', '174c0682', 'smart 8'])
  test(`搜「${q}」能出`, () => assert.ok(prodHit(p, q)));
for (const q of ['smart9', 'infinix x9999', 'KL4']) test(`搜「${q}」不出`, () => assert.ok(!prodHit(p, q)));
test('靠通用性搜到的会说是哪条', () => { assert.deepEqual(compatHits(p, '8pro'), ['infinix Smart8Pro（X6525B）']); assert.deepEqual(compatHits(p, 'bg6m'), []); });

test('金蝶采购订单：按编码取兼容性', () => {
  const rows = [['序号', '物料编码', '物料兼容性'], [1, 'A', 'X、Y'], [2, 'A', 'X、Y、Z'], [3, 'B', null]];
  assert.deepEqual(compatFromPoRows(rows), [{ code: 'A', compat: 'X、Y、Z' }]);
});
test('通用机型表：两块并排、合并格', () => {
  const rows = [[], [null, null, '型号', '通用机型', '亮度', null, '型号', '通用机型'], [null, null, 'X6525', 'infinix Smart8（X6525）', '400+', null, 'BG6M', 'a'], [null, null, null, 'infinix Smart8（X6525B）', null, null, null, 'b'],
    [null, null, '型号', '通用机型', '亮度'], [null, null, 'X650/X653', '全系全通']];
  assert.deepEqual(compatFromTableRows(rows), [{ key: 'X6525', entries: ['infinix Smart8（X6525）', 'infinix Smart8（X6525B）'] }, { key: 'X650/X653', entries: ['全系全通'] }, { key: 'BG6M', entries: ['a', 'b'] }]);
});
