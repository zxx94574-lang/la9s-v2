// 0133（Frank 12-04）：FOB 国内直付确认到账才冲单；回款报价方向 + 国内确认
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

test('FOB 国内直付 + 我的往来', async () => {
  const t = await setup(); const org = t.ids.org;
  const cust = (await t.db.query(`select id from app.customers where org_id = $1 limit 1`, [org])).rows[0].id;
  const f = (await t.db.query(`insert into app.fob_projects (org_id, fob_no, customer_id, country, currency) values ($1,'FOB-T1',$2,(select code from app.countries limit 1),'CNY') returning id`, [org, cust])).rows[0].id;
  const paid = async () => Number((await t.db.query(`select coalesce(sum(amount),0) s from app.fob_payments where project_id = $1`, [f])).rows[0].s);
  await assert.rejects(t.asRole(U.admin, `select app.fob_direct_register($1,$2)`, [f, JSON.stringify({ amount_cny: 112108, payer: 'PDG' })]), /截图/);
  const id = (await t.asRole(U.admin, `select app.fob_direct_register($1,$2) id`, [f, JSON.stringify({ amount_cny: 112108, payer: 'PDG', region: 'Guangzhou', receiver: 'Li', proof: 'p', kind: 'deposit' })]))[0].id;
  assert.equal(await paid(), 0);                                   // 登记了、没到账：不冲
  await assert.rejects(t.asRole(U.hotline, `select app.fob_direct_arrive($1,null,null)`, [id]));
  await t.asRole(U.admin, `select app.fob_direct_arrive($1,null,null)`, [id]);
  assert.equal(await paid(), 112108);                              // 到账才冲
  await assert.rejects(t.asRole(U.admin, `select app.fob_direct_arrive($1,null,null)`, [id]), /处理过/);
  // 国内财务岗位：能看两张清单、能确认到账；库管不行
  const cn = '00000000-0000-0000-0000-0000000000cb';
  await t.db.query(`insert into app.members (org_id, user_id, roles, active) values ($1,$2,'{cn_finance}',true)`, [org, cn]);
  assert.equal((await t.asRole(cn, `select app.fob_direct_list($1) j`, [org]))[0].j.length, 1);
  assert.ok(Array.isArray((await t.asRole(cn, `select app.remit_list_cn($1) j`, [org]))[0].j));
  const id2 = (await t.asRole(U.admin, `select app.fob_direct_register($1,$2) id`, [f, JSON.stringify({ amount_cny: 100, payer: 'PDG', proof: 'p2', kind: 'balance' })]))[0].id;
  await t.asRole(cn, `select app.fob_direct_arrive($1,null,null)`, [id2]);
  assert.equal(await paid(), 112208);
  await assert.rejects(t.asRole(U.picker, `select app.fob_direct_list($1)`, [org]));
  const mh = (await t.asRole(U.admin, `select app.my_holding($1) j`, [org]))[0].j;
  assert.equal(mh.is_holder, false);
});
