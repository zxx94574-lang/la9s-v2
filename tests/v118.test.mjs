// 0118 员工忘记密码：填工号 → 中方待办出现 → 重设密码就了结；工号不存在也不报错；同一个人不重复记
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); return true; });

test('忘记密码：记一条 → 中方看得到 → 重设后了结', async () => {
  const t = await setup(); const org = t.ids.org; const emp = t.ids.picker;
  await t.db.query(`update app.employees set emp_no = 'S007', sys_role = 'picker' where id = $1`, [emp]);
  const n = async () => (await t.one(`select count(*)::int n from app.staff_reset_requests where done_at is null`)).n;
  await t.db.query(`select app.staff_forgot('S999')`); assert.equal(await n(), 0, '工号不存在：不记、也不报错');
  await t.db.query(`select app.staff_forgot(' s007 ')`); assert.equal(await n(), 1, '大小写、空格都认');
  await t.db.query(`select app.staff_forgot('S007')`); assert.equal(await n(), 1, '没了结之前不重复记');
  await rejects(t.as(U.manager, `select * from app.staff_reset_open($1)`, [org]), /PERMISSION_DENIED/);
  const open = await t.as(U.admin, `select * from app.staff_reset_open($1)`, [org]);
  assert.equal(open.length, 1); assert.equal(open[0].login, 'S007');
  assert.equal((await t.asRole(U.picker, `select count(*)::int n from app.staff_reset_requests`))[0].n, 0, '别的员工看不到谁忘了密码');
  await t.as(U.admin, `select app.set_staff_password($1,'abc12345')`, [emp]);
  assert.equal(await n(), 0, '重设密码 = 了结');
  await t.db.query(`select app.staff_forgot('S007')`); assert.equal(await n(), 1);
  const id = (await t.as(U.admin, `select * from app.staff_reset_open($1)`, [org]))[0].id;
  await rejects(t.as(U.manager, `select app.staff_reset_dismiss($1)`, [id]), /PERMISSION_DENIED/);
  await t.as(U.admin, `select app.staff_reset_dismiss($1)`, [id]); assert.equal(await n(), 0);
});

test('0119 导出整库：中方以员工的数据库角色也能整表导出（含成本列）；别人不行；只导本公司', async () => {
  const t = await setup(); const org = t.ids.org;
  await rejects(t.asRole(U.admin, `select * from app.products limit 1`), /permission denied/);
  const rows = (await t.asRole(U.admin, `select app.export_table($1,'products') r`, [org]))[0].r;
  assert.ok(rows.length > 0); assert.ok('rmb_cost' in rows[0], '成本列在导出里');
  assert.equal(rows.length, (await t.one(`select count(*)::int n from app.products where org_id = $1`, [org])).n);
  for (const tb of ['employees', 'shipment_lines', 'fob_lines', 'staff_accounts', 'currencies', 'orgs']) await t.asRole(U.admin, `select app.export_table($1,$2)`, [org, tb]);
  await rejects(t.asRole(U.manager, `select app.export_table($1,'products')`, [org]), /PERMISSION_DENIED/);
  await rejects(t.asRole(U.admin, `select app.export_table($1,'account_otps')`, [org]), /NOT_FOUND/);
  await rejects(t.asRole(U.admin, `select app.export_table($1,'nope; drop table x')`, [org]), /NOT_FOUND/);
});
