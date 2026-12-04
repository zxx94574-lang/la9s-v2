// 0122（Frank 12-03）：谁能看谁的按岗位定；填一半自动存（一人一张，作废要原因）；拜访 / 回访当场建询单并挂上
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
const J = JSON.stringify;
const R = {
  sales1: '00000000-0000-0000-0000-0000000000a1', sales2: '00000000-0000-0000-0000-0000000000a2',
  rec1: '00000000-0000-0000-0000-0000000000b1', smgr: '00000000-0000-0000-0000-0000000000c1', rmgr: '00000000-0000-0000-0000-0000000000c2',
};

async function team(t) {
  const org = t.ids.org; const e = {};
  for (const [k, name, role] of [['s1', 'S1', 'sales'], ['s2', 'S2', 'sales'], ['r1', 'R1', 'recycler'], ['sm', 'SM', 'sales_manager'], ['rm', 'RM', 'recycle_manager']]) {
    e[k] = (await t.db.query(`insert into app.employees (org_id, short_name, sys_role) values ($1,$2,$3) returning id`, [org, name, role])).rows[0].id;
  }
  for (const [u, k, role] of [[R.sales1, 's1', 'sales'], [R.sales2, 's2', 'sales'], [R.rec1, 'r1', 'recycler'], [R.smgr, 'sm', 'sales_manager'], [R.rmgr, 'rm', 'recycle_manager']]) {
    await t.db.query(`insert into app.members (user_id, org_id, roles, employee_id) values ($1,$2,$3,$4)`, [u, org, `{${role}}`, e[k]]);
  }
  const c = {};
  for (const [k, own] of [['c1', 's1'], ['c2', 's2'], ['cr', 'r1'], ['cn', null]]) {
    c[k] = (await t.db.query(`insert into app.customers (org_id, name, city, status, owner_employee_id, temp_code) values ($1,$2,'Abidjan','prospect',$3,$4) returning id`, [org, 'K' + k, own ? e[own] : null, 'T-' + k])).rows[0].id;
  }
  return { e, c };
}
const names = async (t, u) => (await t.asRole(u, `select name from app.customers where name like 'K%' order by name`)).map((r) => r.name).join(',');

test('客户：底层只看自己的，主管看手下那一类的 + 没归属的，其余看全部；换岗位跟着变', async () => {
  const t = await setup(); const { e } = await team(t);
  assert.equal(await names(t, R.sales1), 'Kc1');
  assert.equal(await names(t, R.rec1), 'Kcr');
  assert.equal(await names(t, R.smgr), 'Kc1,Kc2,Kcn', '销售主管：销售员的 + 没归属的，不看回收员的');
  assert.equal(await names(t, R.rmgr), 'Kcn,Kcr', '回收主管：回收员的 + 没归属的');
  assert.equal(await names(t, U.hotline), 'Kc1,Kc2,Kcn,Kcr', '热线看全部');
  assert.equal(await names(t, U.admin), 'Kc1,Kc2,Kcn,Kcr');
  // S2 升成销售主管（档案岗位 + 账号岗位都改）→ 马上看到手下的
  await t.db.query(`update app.members set roles = '{sales_manager}' where user_id = $1`, [R.sales2]);
  assert.equal(await names(t, R.sales2), 'Kc1,Kc2,Kcn');
  // 主管降回销售员 → 只看自己的
  await t.db.query(`update app.members set roles = '{sales}' where user_id = $1`, [R.smgr]);
  assert.equal(await names(t, R.smgr), '');
  void e;
});

test('拜访 / 询单：只看自己客户的；拜访当场建询单并挂上；不能给别人的客户记', async () => {
  const t = await setup(); const { c } = await team(t); const org = t.ids.org;
  const vid = (await t.asRole(R.sales1, `select app.log_visit($1,'quote',$2) as id`, [c.c1, J({ photo: 'data:x' })]))[0].id;
  const iid = (await t.asRole(R.sales1, `select app.submit_inquiry($1,$2,$3,null) as id`, [org, c.c1, J([{ product_id: t.ids.bg6mScreen, qty: 20 }])]))[0].id;
  await t.asRole(R.sales1, `select app.inquiry_link($1,'visit')`, [iid]);
  const v = (await t.db.query(`select inquiry_id from app.visits where id = $1`, [vid])).rows[0];
  assert.equal(v.inquiry_id, iid, '拜访挂上了询单');
  assert.equal((await t.db.query(`select visit_id from app.inquiries where id = $1`, [iid])).rows[0].visit_id, vid);
  // 回收员也能记拜访、建询单
  await t.asRole(R.rec1, `select app.log_visit($1,'interested',$2)`, [c.cr, J({ photo: 'data:x' })]);
  await t.asRole(R.rec1, `select app.submit_inquiry($1,$2,$3,null)`, [org, c.cr, J([{ product_id: t.ids.bg6mCover, qty: 5 }])]);
  // 别人的客户：记不了
  await assert.rejects(t.asRole(R.sales1, `select app.log_visit($1,'quote',$2)`, [c.c2, J({ photo: 'data:x' })]), /FORBIDDEN/);
  await assert.rejects(t.asRole(R.rec1, `select app.submit_inquiry($1,$2,$3,null)`, [org, c.c1, J([{ product_id: t.ids.bg6mCover, qty: 5 }])]), /PERMISSION_DENIED/);
  // 看得到的范围
  const cnt = async (u, rel) => (await t.asRole(u, `select count(*)::int n from app.${rel}`))[0].n;
  assert.equal(await cnt(R.sales1, 'visits'), 1); assert.equal(await cnt(R.sales2, 'visits'), 0); assert.equal(await cnt(R.rec1, 'visits'), 1);
  assert.equal(await cnt(R.smgr, 'visits'), 1, '销售主管看销售员的拜访，不看回收员的');
  assert.equal(await cnt(R.rmgr, 'visits'), 1); assert.equal(await cnt(U.admin, 'visits'), 2);
  assert.equal(await cnt(R.sales1, 'inquiries'), 1); assert.equal(await cnt(R.sales2, 'inquiries'), 0); assert.equal(await cnt(U.hotline, 'inquiries'), 0, '0128：热线是执行层，只看自己建的'); assert.equal(await cnt(U.manager, 'inquiries'), 2);
});

test('没填完的单子：一人一种一张，只看得到自己的；作废要原因并留记录', async () => {
  const t = await setup(); await team(t); const org = t.ids.org;
  await t.asRole(R.sales1, `select app.wip_save($1,'visit',$2)`, [org, J({ cust: 'x', f: { note: 'a' } })]);
  await t.asRole(R.sales1, `select app.wip_save($1,'visit',$2)`, [org, J({ cust: 'x', f: { note: 'ab' } })]);
  const mine = await t.asRole(R.sales1, `select data from app.form_wip where kind = 'visit'`);
  assert.equal(mine.length, 1); assert.equal(mine[0].data.f.note, 'ab', '同一种只有一张，后存的覆盖');
  assert.equal((await t.asRole(R.sales2, `select count(*)::int n from app.form_wip`))[0].n, 0, '看不到别人的');
  await t.asRole(R.sales1, `select app.wip_clear($1,'visit','客户不要了')`, [org]);
  const r = (await t.db.query(`select data, void_reason from app.form_wip where user_id = $1`, [R.sales1])).rows[0];
  assert.equal(r.data, null); assert.equal(r.void_reason, '客户不要了');
  assert.equal((await t.db.query(`select count(*)::int n from app.audit_log where action = 'wip_void'`)).rows[0].n, 1);
});
