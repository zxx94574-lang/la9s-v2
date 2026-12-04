// 0127（Frank 12-04）：密码至少 8 位 + 字母数字；统一初始密码；没改初始密码前服务器只放行改密码；只有名单里的人能切换账号
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

test('密码规矩 + 统一初始密码 + 过期 + 切换名单', async () => {
  const t = await setup(); const org = t.ids.org;
  const add = async (no, role, extra = '') => (await t.db.query(`insert into app.employees (org_id, short_name, emp_no, sys_role${extra ? ', active' : ''}) values ($1,$2,$2,$3${extra ? ', false' : ''}) returning id`, [org, no, role])).rows[0].id;
  const a = await add('S101', 'sales'); const b = await add('S102', 'picker'); const off = await add('S103', 'sales', 'off');
  const me = await add('S100', 'admin');
  await t.db.query(`update app.members set employee_id = $1 where user_id = $2`, [me, U.admin]);
  await t.db.query(`update app.staff_accounts set user_id = $1, pass_hash = crypt('MyOwn2026x', gen_salt('bf')), must_change = false where employee_id = $2`, [U.admin, me]);
  // 规矩
  for (const [pw, re] of [['abc123', /8 位/], ['abcdefgh', /字母和数字/], ['12345678', /字母和数字/], ['xS101x99', /工号/], ['admin123', /常见/]])
    await assert.rejects(t.asRole(U.admin, `select app.set_staff_password($1,$2)`, [a, pw]), re);
  await assert.rejects(t.asRole(U.admin, `select app.staff_set_initial_password($1,'short1')`, [org]), /8 位/);
  // 员工不能批量设
  await assert.rejects(t.asRole(U.hotline, `select app.staff_set_initial_password($1,'Start2026')`, [org]));
  // 统一设：在职的两个人，不含停用的、不含中方自己
  const r = (await t.asRole(U.admin, `select app.staff_set_initial_password($1,'Start2026') r`, [org]))[0].r;
  assert.deepEqual(r.logins, ['S101', 'S102']);
  const rows = (await t.db.query(`select login, locked, must_change, init_expires_at is not null as exp, pass_hash = crypt('Start2026', pass_hash) as ok from app.staff_accounts where org_id = $1 order by login`, [org])).rows;
  const by = Object.fromEntries(rows.map((x) => [x.login, x]));
  assert.equal(by.S101.ok, true); assert.equal(by.S101.locked, false); assert.equal(by.S101.must_change, true); assert.equal(by.S101.exp, true);
  assert.ok(!by.S103.ok); assert.ok(!by.S100.ok);
  // 员工改密码：同样规矩；改完 must_change 关、能看明文同步
  const ua = (await t.db.query(`select user_id from app.staff_accounts where employee_id = $1`, [a])).rows[0].user_id;
  assert.equal((await t.asRole(ua, `select app.pw_gate() g`))[0].g, 'MUST_CHANGE');
  await assert.rejects(t.asRole(ua, `select app.staff_change_password('Start2026','onlyletters')`), /字母和数字/);
  await t.asRole(ua, `select app.staff_change_password('Start2026','Koffi2026ok')`);
  assert.equal((await t.asRole(ua, `select app.pw_gate() g`))[0].g, null);
  assert.equal((await t.db.query(`select pgp_sym_decrypt(pass_enc, app.pw_key()) p from app.staff_accounts where employee_id = $1`, [a])).rows[0].p, 'Koffi2026ok');
  // 再统一设一次：默认跳过已经自己改过的
  const r2 = (await t.asRole(U.admin, `select app.staff_set_initial_password($1,'Again2026') r`, [org]))[0].r;
  assert.deepEqual(r2.logins, ['S102']);
  // 过期：没改的 → EXPIRED，改密码也不行
  const ub = (await t.db.query(`select user_id from app.staff_accounts where employee_id = $1`, [b])).rows[0].user_id;
  await t.db.query(`update app.staff_accounts set init_expires_at = now() - interval '1 hour' where employee_id = $1`, [b]);
  assert.equal((await t.asRole(ub, `select app.pw_gate() g`))[0].g, 'EXPIRED');
  await assert.rejects(t.asRole(ub, `select app.staff_change_password('Again2026','Grace2026ok')`), /过期/);
  // 切换账号：名单外的中方不行
  assert.equal((await t.asRole(U.admin, `select app.can_switch($1) c`, [org]))[0].c, false);
  assert.equal((await t.asRole(U.admin, `select app.can_view_as($1) c`, [ua]))[0].c, false);
  await t.db.query(`insert into app.pw_viewers (org_id, user_id) values ($1,$2)`, [org, U.admin]);
  assert.equal((await t.asRole(U.admin, `select app.can_switch($1) c`, [org]))[0].c, true);
  assert.equal((await t.asRole(U.admin, `select app.can_view_as($1) c`, [ua]))[0].c, true);
  // 客户老板账号也能看
  const cust = (await t.db.query(`select id from app.customers where org_id = $1 limit 1`, [org])).rows[0].id;
  await t.asRole(U.admin, `select app.account_open($1,'boss01')`, [cust]);
  const ub2 = (await t.db.query(`select user_id from app.customer_accounts where customer_id = $1`, [cust])).rows[0].user_id;
  assert.equal((await t.asRole(U.admin, `select app.can_view_as($1) c`, [ub2]))[0].c, true);
  assert.equal((await t.asRole(U.hotline, `select app.can_view_as($1) c`, [ub2]))[0].c, false);
});
