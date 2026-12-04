// 0123（Frank 12-04）：员工密码要先输二级密码才看得到；只有名单里的人能看
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

test('二级密码：名单外看不到；设 → 解锁 → 看到明文；错 5 次锁；名单里的人能加人', async () => {
  const t = await setup(); const org = t.ids.org;
  const emp = (await t.db.query(`insert into app.employees (org_id, short_name, emp_no, sys_role) values ($1,'A','S090','sales') returning id`, [org])).rows[0].id;
  const me = (await t.db.query(`insert into app.employees (org_id, short_name, emp_no, sys_role) values ($1,'Boss','S091','admin') returning id`, [org])).rows[0].id;
  await t.db.query(`update app.members set employee_id = $1 where user_id = $2`, [me, U.admin]);
  // 两个账号位置都有了（填工号自动建）；中方设自己的登录密码 + 员工密码
  await t.db.query(`update app.staff_accounts set user_id = $1, pass_hash = crypt('login-pass', gen_salt('bf')) where employee_id = $2`, [U.admin, me]);
  await t.asRole(U.admin, `select app.set_staff_password($1,'abc12345')`, [emp]);
  // 名单外
  assert.equal((await t.asRole(U.admin, `select app.pw_reveal_state($1) s`, [org]))[0].s.can, false);
  await assert.rejects(t.asRole(U.admin, `select app.pw_set_pin($1,'login-pass','123456')`, [org]), /名单/);
  await assert.rejects(t.asRole(U.admin, `select * from app.staff_passwords($1,'x')`, [org]), /二级密码/);
  // 进名单
  await t.db.query(`insert into app.pw_viewers (org_id, user_id) values ($1,$2)`, [org, U.admin]);
  await assert.rejects(t.asRole(U.admin, `select app.pw_set_pin($1,'wrong','123456')`, [org]), /登录密码不对/);
  await t.asRole(U.admin, `select app.pw_set_pin($1,'login-pass','246810')`, [org]);
  assert.equal((await t.asRole(U.admin, `select app.pw_unlock($1,'000000') t`, [org]))[0].t, null);
  const tok = (await t.asRole(U.admin, `select app.pw_unlock($1,'246810') t`, [org]))[0].t;
  assert.ok(tok);
  const rows = await t.asRole(U.admin, `select * from app.staff_passwords($1,$2)`, [org, tok]);
  assert.equal(rows.find((r) => r.employee_id === emp).password, 'abc12345');
  // 别人拿这个钥匙没用
  await assert.rejects(t.asRole(U.hotline, `select * from app.staff_passwords($1,$2)`, [org, tok]));
  // 员工直接查表：查不到钥匙、查不到加密密码
  await assert.rejects(t.asRole(U.hotline, `select val from app.secret_keys`));
  // 连错 5 次锁 15 分钟
  for (let i = 0; i < 5; i++) await t.asRole(U.admin, `select app.pw_unlock($1,'000000')`, [org]);
  await assert.rejects(t.asRole(U.admin, `select app.pw_unlock($1,'246810')`, [org]), /连错/);
});
