// 0132（Frank 12-04）：Roland 过路账（公户交款确认 → 公司现金进一笔）、持有人代付要财务核对、员工借款 / 还款
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

test('公户交款 + 代付核对 + 借款', async () => {
  const t = await setup(); const org = t.ids.org;
  const one = async (sql, p) => (await t.db.query(sql, p)).rows[0];
  const rol = (await one(`insert into app.employees (org_id, short_name, emp_no, sys_role) values ($1,'ROLAND','S902','sales_manager') returning id`, [org])).id;
  const cash = (await one(`insert into app.cash_accounts (org_id, name, kind, currency, sort) values ($1,'Cash-XOF-t','cash','XOF',-5) returning id`, [org])).id;
  const rw = (await one(`insert into app.cash_accounts (org_id, name, kind, currency, is_public, holder_employee_id) values ($1,'R·Wave','wave','XOF',true,$2) returning id`, [org, rol])).id;
  const rc = (await one(`insert into app.cash_accounts (org_id, name, kind, currency, is_public, holder_employee_id) values ($1,'R·现金','cash','XOF',true,$2) returning id`, [org, rol])).id;
  const bal = async (a) => Number((await one(`select app.account_balance($1) b`, [a])).b);
  // BEN 付 85 万到 Roland 的 Wave
  await t.asRole(U.admin, `select app.record_deposit($1,'2026-11-05',850000,'BEN','W1','p',null)`, [rw]);
  assert.equal(await bal(rw), 850000); assert.equal(await bal(cash), 0);
  // 他代付 3 万：财务替他补记（没核对前不减）
  const ex = (await t.asRole(U.admin, `select app.holder_expense($1,$2) id`, [org, JSON.stringify({ holder_id: rol, amount: 30000, on: '2026-11-07', note: 'Yango 运费', proof: 'p' })]))[0].id;
  assert.equal(await bal(rw) + await bal(rc), 850000);
  await assert.rejects(t.asRole(U.hotline, `select app.holder_expense($1,$2)`, [org, JSON.stringify({ amount: 1, note: 'x', proof: 'p' })]), /持有人|FORBIDDEN/);
  await assert.rejects(t.asRole(U.admin, `select app.verify_holder_expense($1,true,'{}')`, [ex]), /业务板块/);
  await t.asRole(U.admin, `select app.verify_holder_expense($1,true,$2)`, [ex, JSON.stringify({ biz: '备件', flow: '运营费用', category: '本地物流费' })]);
  assert.equal(await bal(rw) + await bal(rc), 820000);
  // 交现金 50 万：确认前不动，确认后他少 50 万、公司现金多 50 万
  const h = (await t.asRole(U.admin, `select app.request_handover($1,500000,'2026-11-09','p',null) id`, [rc]))[0].id;
  assert.equal(await bal(cash), 0);
  await t.asRole(U.admin, `select app.decide_move($1,true,null)`, [h]);
  assert.equal(await bal(rw) + await bal(rc), 320000); assert.equal(await bal(cash), 500000);
  // 借款 20 万：公司现金少 20 万，他欠借款 20 万；还 5 万现金
  await assert.rejects(t.asRole(U.hotline, `select app.lend_staff($1,$2,200000,'2026-11-10','p',null)`, [rol, cash]));
  await t.asRole(U.admin, `select app.lend_staff($1,$2,200000,'2026-11-10','p',null)`, [rol, cash]);
  assert.equal(await bal(cash), 300000); assert.equal(Number((await t.asRole(U.admin, `select app.loan_balance($1) b`, [rol]))[0].b), 200000);
  await assert.rejects(t.asRole(U.admin, `select app.repay_staff_cash($1,$2,900000,'2026-11-11','p',null)`, [rol, cash]), /只欠/);
  await t.asRole(U.admin, `select app.repay_staff_cash($1,$2,50000,'2026-11-11','p',null)`, [rol, cash]);
  assert.equal(await bal(cash), 350000); assert.equal(Number((await t.asRole(U.admin, `select app.loan_balance($1) b`, [rol]))[0].b), 150000);
  assert.equal((await t.asRole(U.picker, `select app.loan_balance($1) b`, [rol]))[0].b, null);   // 0134：别的员工（库管）查不到他欠多少
  await assert.rejects(t.asRole(U.admin, `select app.repay_staff_payroll($1,'2026-12-01',$2,50000,null)`, [org, rol]), /工资表/);
});
