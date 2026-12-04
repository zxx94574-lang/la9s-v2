// 0125（Frank 12-04）员工删除 = 收起来：客户进待认领、账号锁、能撤销
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

test('删员工：收起来、客户进待认领、撤销后都回来；只有中方能删', async () => {
  const t = await setup(); const org = t.ids.org;
  const e = (await t.db.query(`insert into app.employees (org_id, short_name, sys_role) values ($1,'Old','sales') returning id`, [org])).rows[0].id;
  const c = (await t.db.query(`insert into app.customers (org_id, name, city, status, owner_employee_id, temp_code) values ($1,'K','Abidjan','prospect',$2,'T-x') returning id`, [org, e])).rows[0].id;
  await assert.rejects(t.asRole(U.hotline, `select app.delete_employees($1,$2::uuid[],'x')`, [org, `{${e}}`]));
  assert.equal((await t.asRole(U.admin, `select app.delete_employees($1,$2::uuid[],'上系统前就离职了') n`, [org, `{${e}}`]))[0].n, 1);
  let r = (await t.db.query(`select deleted_at is not null d, active from app.employees where id = $1`, [e])).rows[0];
  assert.equal(r.d, true); assert.equal(r.active, false);
  let cu = (await t.db.query(`select owner_employee_id, former_owner from app.customers where id = $1`, [c])).rows[0];
  assert.equal(cu.owner_employee_id, null); assert.equal(cu.former_owner, 'Old');
  await t.asRole(U.admin, `select app.restore_employees($1,$2::uuid[])`, [org, `{${e}}`]);
  r = (await t.db.query(`select deleted_at, active from app.employees where id = $1`, [e])).rows[0];
  assert.equal(r.deleted_at, null); assert.equal(r.active, true);
  cu = (await t.db.query(`select owner_employee_id, former_owner from app.customers where id = $1`, [c])).rows[0];
  assert.equal(cu.owner_employee_id, e); assert.equal(cu.former_owner, null);
});
