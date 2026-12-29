// 0179 年度目标 / 结账汇率 / 月度复盘 / 提现 / 生活费
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
const one = async (t, sql, a) => (await t.db.query(sql, a)).rows[0];
test('目标和结账汇率：只有中方能定', async () => {
  const t = await setup(); const org = t.ids.org;
  await assert.rejects(t.as(U.sales, `select app.sales_targets_set($1,2027,$2)`, [org, '{"01":{"local":1}}']), /PERMISSION_DENIED|权限|岗位/);
  await t.as(U.admin, `select app.sales_targets_set($1,2027,$2)`, [org, '{"01":{"local":5000000,"fob":20000}}']);
  await t.as(U.admin, `select app.sales_targets_set($1,2028,$2)`, [org, '{"02":{"local":1}}']);
  const v = (await one(t, `select value from app.org_settings where org_id=$1 and key='sales_targets'`, [org])).value;
  assert.equal(v['2027']['01'].fob, 20000); assert.equal(v['2028']['02'].local, 1);
  await assert.rejects(t.as(U.admin, `select app.close_rate_set($1,'2026-12-01',0,600)`, [org]), /汇率/);
  await t.as(U.admin, `select app.close_rate_set($1,'2026-12-01',84.5,601)`, [org]);
  assert.equal((await one(t, `select value from app.org_settings where org_id=$1 and key='close_rates'`, [org])).value['2026-12'].cny, 84.5);
});
test('复盘：这个月不能写，上个月能写能改，销售写不了', async () => {
  const t = await setup(); const org = t.ids.org; const last = (await one(t, `select (date_trunc('month', current_date) - interval '1 month')::date::text d`)).d;
  await assert.rejects(t.as(U.admin, `select app.month_review_save($1,current_date,$2)`, [org, '{"good":"a"}']), /还没过完/);
  await assert.rejects(t.as(U.sales, `select app.month_review_save($1,$2::date,$3)`, [org, last, '{"good":"a"}']), /PERMISSION_DENIED|权限|岗位/);
  await assert.rejects(t.as(U.admin, `select app.month_review_save($1,$2::date,$3)`, [org, last, '{"issues":"x"}']), /至少写一条/);
  await t.as(U.admin, `select app.month_review_save($1,$2::date,$3)`, [org, last, '{"good":"屏卖得好","facts":{"rev":1}}']);
  await t.as(U.admin, `select app.month_review_save($1,$2::date,$3)`, [org, last, '{"good":"屏卖得好","bad":"电池断货"}']);
  const r = await one(t, `select good, bad, facts from app.month_reviews where org_id=$1`, [org]); assert.equal(r.bad, '电池断货'); assert.equal(r.facts.rev, 1);
});
test('提现：一次三笔，余额对得上；钱不够、手续费太大都拦', async () => {
  const t = await setup(); const org = t.ids.org;
  await t.db.query(`insert into app.cash_accounts (org_id, name, kind, currency) values ($1,'T-Wave','wave','XOF'), ($1,'T-Cash','cash','XOF')`, [org]);
  const acc = (await t.db.query(`select id, name from app.cash_accounts where org_id=$1 and currency='XOF' and active order by name limit 2`, [org])).rows; assert.equal(acc.length, 2);
  const [a, b] = acc; const bal = async (id) => Number((await one(t, `select app.account_balance($1) v`, [id])).v);
  await t.db.query(`insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status) values ($1,$2,'opening',5000000,current_date,'confirmed')`, [org, a.id]);
  const a0 = await bal(a.id), b0 = await bal(b.id);
  await assert.rejects(t.as(U.sales, `select app.cash_withdraw($1,$2)`, [org, JSON.stringify({ from: a.id, to: b.id, amount: 100 })]), /PERMISSION_DENIED|权限|岗位/);
  await assert.rejects(t.as(U.admin, `select app.cash_withdraw($1,$2)`, [org, JSON.stringify({ from: a.id, to: b.id, amount: 99000000 })]), /不够提/);
  await assert.rejects(t.as(U.admin, `select app.cash_withdraw($1,$2)`, [org, JSON.stringify({ from: a.id, to: b.id, amount: 100, fee: 100 })]), /手续费不对/);
  const r = (await t.as(U.admin, `select app.cash_withdraw($1,$2) as r`, [org, JSON.stringify({ from: a.id, to: b.id, amount: 3000000, fee: 30000 })]))[0].r;
  assert.equal(await bal(a.id), a0 - 3030000); assert.equal(await bal(b.id), b0 + 3000000); assert.equal(Number(r.bal_from), a0 - 3030000);
  const mv = (await t.db.query(`select kind, amount::float8 a, category, flow_class from app.cash_moves where pair_id=$1 order by kind`, [r.pair])).rows;
  assert.deepEqual(mv.map((m) => [m.kind, m.a]), [['expense', 30000], ['transfer_in', 3000000], ['transfer_out', 3000000]]); assert.equal(mv[0].category, '手续费');
  const ck = (await t.as(U.admin, `select app.moves_check($1,$2::uuid[]) as r`, [org, `{${r.out},${r.in},${r.fee}}`]))[0].r; assert.equal(ck.length, 3);
});
test('生活费：按天折算、均分 / 各填、自己垫的、作废、清算后锁住；非中方看不到', async () => {
  const t = await setup(); const org = t.ids.org; const mk = async (name, usd, open = 0) => (await t.as(U.admin, `select app.life_member_save($1,$2) as id`, [org, JSON.stringify({ name, monthly_usd: usd, opening_xof: open })]))[0].id;
  const f = await mk('Frank', 300, 10000), w = await mk('汪波', 300), z = await mk('王振宇', 300);
  await assert.rejects(t.as(U.finance, `select app.life_board($1,current_date)`, [org]), /PERMISSION_DENIED|权限|岗位/);
  const days = Number((await one(t, `select extract(day from (date_trunc('month', current_date) + interval '1 month' - interval '1 day'))::int d`)).d);
  await t.as(U.admin, `select app.life_grant_month($1,current_date,600,$2)`, [org, JSON.stringify([{ member_id: f }, { member_id: w, days_off: 10 }, { member_id: z }])]);
  const g = (await t.db.query(`select member_id, amount_xof::float8 a from app.life_grants`)).rows; const of = (id) => g.find((x) => x.member_id === id).a;
  assert.equal(of(f), 180000); assert.equal(of(w), Math.round(180000 * (days - 10) / days));
  await t.db.query(`insert into app.cash_accounts (org_id, name, kind, currency) values ($1,'T-Wave','wave','XOF')`, [org]);
  const acc = (await one(t, `select id from app.cash_accounts where org_id=$1 and currency='XOF' and active limit 1`, [org])).id;
  await t.db.query(`insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status) values ($1,$2,'opening',500000,current_date,'confirmed')`, [org, acc]);
  const b0 = Number((await one(t, `select app.account_balance($1) v`, [acc])).v);
  const add = (p) => t.as(U.admin, `select app.life_expense_add($1,$2) as r`, [org, JSON.stringify(p)]);
  await assert.rejects(add({ amount: 10000, payer_id: z, shares: [{ member_id: f, amount: 3000 }] }), /对不上/);
  const e1 = (await add({ amount: 10000, what: '超市', payer_id: z, account_id: acc, shares: [{ member_id: f, amount: 3000 }, { member_id: w, amount: 3000 }, { member_id: z, amount: 4000 }] }))[0].r;
  assert.equal(Number((await one(t, `select app.account_balance($1) v`, [acc])).v), b0 - 10000);
  await add({ amount: 6000, what: '菜', payer_id: w, shares: [{ member_id: f, amount: 3000 }, { member_id: w, amount: 3000 }] });   // 汪波自己的钱垫的
  let bd = (await t.as(U.admin, `select app.life_board($1,current_date) as r`, [org]))[0].r; const M = (id) => bd.members.find((x) => x.id === id);
  assert.equal(Number(M(f).before), 10000); assert.equal(Number(M(f).spent), 6000); assert.equal(Number(M(w).own), 6000); assert.equal(Number(M(z).spent), 4000); assert.equal(bd.expenses.length, 2);
  await t.as(U.admin, `select app.life_expense_void($1,'记错了')`, [e1.id]);
  assert.equal(Number((await one(t, `select app.account_balance($1) v`, [acc])).v), b0);
  bd = (await t.as(U.admin, `select app.life_board($1,current_date) as r`, [org]))[0].r; assert.equal(Number(M(z).spent), 0);
  await t.as(U.admin, `select app.life_settle($1,current_date)`, [org]);
  await assert.rejects(add({ amount: 100, payer_id: f, shares: [{ member_id: f, amount: 100 }] }), /已经清算过/);
  assert.equal((await t.asRole(U.sales, `select count(*)::int n from app.life_expenses`, []))[0].n, 0);
});
