// 617：每张表的智能搜索（纯函数）。一行一句问法 → 期望认出来的小块（label）和剩下按字面找的字。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gridAsk } from '../src/lib/gridAsk.js';

const now = new Date(2026, 11, 12);
const cols = [
  { key: 'biz_no', label: '订单号', values: ['CISO261212002', 'CISO261212001', 'CISO260126013'] },
  { key: 'created_at', label: '创建时间', isDate: true, values: [] },
  { key: 'last_shipped_at', label: '发货日期', isDate: true, values: [] },
  { key: 'customer_name', label: '客户', values: ['AJM PRINCE CI0047 Abidjan Retail shop', 'YPG PERRIN CI0002 Abidjan Retail shop', 'CI-THOMAS-AJM CI0001 Adjamé S'] },
  { key: 'city', label: '城市', values: ['Abidjan', 'Daloa'] },
  { key: 'light', label: '订单状态', values: ['进行中', '待收款', '已完成', '已取消'] },
  { key: 'owner', label: '销售员', values: ['Roland', 'Koffi'] },
  { key: 'models', label: '机型', values: ['BG6M / KL4', 'BF7'] },
];
const models = (w) => (w === 'BG6M' ? { model: 'BG6M', all: ['BG6M', 'BG6', 'BG6S'] } : null);
const ctx = { cols, models, now };
const L = (r) => r.items.map((x) => x.label).sort();

const CASES = [
  ['12月 欠钱的', ['创建时间：12 月', '订单状态：待收款'], ''],
  ['last week thomas', ['创建时间：上周', '客户：CI-THOMAS-AJM CI0001 Adjamé S'], ''],
  ['bg6m commandes de décembre', ['BG6M（含通用 2 个）', '创建时间：12 月'], ''],
  ['impayé daloa', ['订单状态：待收款', '城市：Daloa'], ''],
  ['12-01 到 12-05', ['创建时间：12-01 到 12-05'], ''],
  ['发货 12-10', ['发货日期：12-10'], ''],
  ['按客户分组', ['按客户分组'], ''],
  ['en cours par vendeur', ['订单状态：进行中', '按销售员分组'], ''],
  ['261212002', ['订单号：CISO261212002'], ''],
  ['ＰＲＩＮＣＥ', ['客户：AJM PRINCE CI0047 Abidjan Retail shop'], ''],
  ['你好帮我看看', [], '你好帮我看看'],
];
for (const [q, want, rest] of CASES) test(`gridAsk「${q}」`, () => { const r = gridAsk(q, ctx); assert.deepEqual(L(r), [...want].sort()); assert.equal(r.rest, rest); });

test('单号正好一张 → open', () => { assert.deepEqual(gridAsk('CISO261212002', ctx).open, { key: 'biz_no', value: 'CISO261212002' }); });
test('拼错一个字母 → 虚线猜测，不自动生效', () => { const r = gridAsk('prinse', ctx); assert.equal(r.items.length, 0); assert.equal(r.alts[0].label, '客户：AJM PRINCE CI0047 Abidjan Retail shop'); assert.equal(r.alts[0].sure, false); });
test('近义词 done / terminé', () => { assert.deepEqual(L(gridAsk('terminé', ctx)), ['订单状态：已完成']); assert.deepEqual(L(gridAsk('done', ctx)), ['订单状态：已完成']); });
