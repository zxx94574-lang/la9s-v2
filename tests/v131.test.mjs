// 0131（Frank 12-04）：记支出选 业务板块 → 收支大类 → 科目；回收采购带数量 / 回收员 / 卖家，卖家的回收单数跟着加
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

test('记支出：三级分类 + 回收采购', async () => {
  const t = await setup(); const org = t.ids.org;
  const acc = (await t.db.query(`select id from app.cash_accounts where org_id = $1 limit 1`, [org])).rows[0]?.id
    || (await t.db.query(`insert into app.cash_accounts (org_id, name, kind, currency) values ($1,'测试现金','cash','XOF') returning id`, [org])).rows[0].id;
  const emp = (await t.db.query(`insert into app.employees (org_id, short_name, emp_no, sys_role) values ($1,'YAO','S901','recycler') returning id`, [org])).rows[0].id;
  const seller = (await t.db.query(`insert into app.customers (org_id, name, temp_code, status, kind) values ($1,'卖家甲','T-X1','prospect','recycle') returning id`, [org])).rows[0].id;
  const rec = (p) => t.asRole(U.admin, `select app.record_expense2($1,$2) s`, [acc, JSON.stringify(p)]);
  await assert.rejects(rec({ amount: 1000, flow: '运营费用', category: '差旅费', proof: 'p' }), /业务板块/);
  await assert.rejects(rec({ amount: 1000, biz: '备件', proof: 'p' }), /收支大类/);
  await assert.rejects(rec({ amount: 1000, biz: '备件', flow: '运营费用', proof: 'p' }), /科目/);
  await assert.rejects(rec({ amount: 1000, biz: '备件', flow: '运营费用', category: '差旅费' }), /凭证/);
  await assert.rejects(t.asRole(U.hotline, `select app.record_expense2($1,$2)`, [acc, JSON.stringify({ amount: 1, biz: '备件', flow: '采购支出', proof: 'p' })]));
  assert.equal((await rec({ amount: 1000, biz: '备件', flow: '运营费用', category: '差旅费', proof: 'p', note: '打车' }))[0].s, 'approved');
  // 采购支出不用科目；回收带数量 / 员工 / 卖家
  await rec({ amount: 8080, biz: '回收', flow: '采购支出', proof: 'p', qty: 2, staff_id: emp, seller_id: seller, on: '2026-12-01' });
  await rec({ amount: 29895, biz: '回收', flow: '采购支出', proof: 'p', qty: 13, staff_id: emp, seller_id: seller, on: '2026-12-03' });
  const m = (await t.db.query(`select biz_type, flow_class, category, qty, staff_id from app.cash_moves where seller_id = $1 order by on_date`, [seller])).rows;
  assert.equal(m.length, 2); assert.equal(m[0].qty, 2); assert.equal(m[0].category, null); assert.equal(m[0].biz_type, '回收');
  const c = (await t.db.query(`select recycle_orders, recycle_qty, recycle_first::text f, recycle_last::text l from app.customers where id = $1`, [seller])).rows[0];
  assert.deepEqual([c.recycle_orders, c.recycle_qty, c.f, c.l], [2, 15, '2026-12-01', '2026-12-03']);
});
