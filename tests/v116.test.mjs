// 0116 工号登录：中方设密码 → 有了登录身份和岗位；第一次必须改密码；锁 / 停用立刻失效；一个账号可以挂几个岗位
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); return true; });

test('设密码 → 登录身份 + 岗位；首次改密码；锁住 / 停用后什么都读不到', async () => {
  const t = await setup(); const org = t.ids.org; const emp = t.ids.picker;
  await t.db.query(`update app.employees set emp_no = 'S007', sys_role = 'picker' where id = $1`, [emp]);
  const acc = () => t.one(`select * from app.staff_accounts where employee_id = $1`, [emp]);
  assert.equal((await acc()).user_id, null, '没设密码：还没有登录身份');
  await rejects(t.as(U.manager, `select app.set_staff_password($1,'abc12345')`, [emp]), /PERMISSION_DENIED/);
  await t.as(U.admin, `select app.set_staff_password($1,'abc12345')`, [emp]);
  let a = await acc(); assert.ok(a.user_id); assert.equal(a.must_change, true); assert.equal(a.locked, false, '0129：设了密码就自动解锁');
  const mem = () => t.one(`select roles::text[] as roles, active, employee_id from app.members where user_id = $1`, [a.user_id]);
  assert.deepEqual((await mem()).roles, ['picker']); assert.equal((await mem()).active, true, '0129：设完密码身份就生效');
  await t.as(U.admin, `select app.set_staff_lock($1,true)`, [emp]); assert.equal((await mem()).active, false, '锁着：身份不生效');
  assert.equal((await t.asRole(a.user_id, `select count(*)::int n from app.customers`))[0].n, 0);
  await t.as(U.admin, `select app.set_staff_lock($1,false)`, [emp]);
  assert.equal((await mem()).active, true);
  assert.ok((await t.asRole(a.user_id, `select count(*)::int n from app.customers`))[0].n > 0, '解锁后能读本公司数据');
  const me = (await t.asRole(a.user_id, `select app.staff_me() m`))[0].m;
  assert.equal(me.login, 'S007'); assert.equal(me.must_change, true); assert.deepEqual(me.roles, ['picker']);
  // 自己改密码
  await rejects(t.asRole(a.user_id, `select app.staff_change_password('wrong','newpass99')`), /原密码不对/);
  await rejects(t.asRole(a.user_id, `select app.staff_change_password('abc12345','short')`), /至少 8 位/);
  await rejects(t.asRole(a.user_id, `select app.staff_change_password('abc12345','abc12345')`), /不能和原来的一样/);
  await t.asRole(a.user_id, `select app.staff_change_password('abc12345','newpass99')`);
  assert.equal((await acc()).must_change, false);
  assert.equal((await t.one(`select (pass_hash = crypt('newpass99', pass_hash)) ok from app.staff_accounts where employee_id = $1`, [emp])).ok, true);
  // 中方重设 → 又要改一次
  await t.as(U.admin, `select app.set_staff_password($1,'reset4567')`, [emp]);
  assert.equal((await acc()).must_change, true);
  // 额外岗位 + 档案里改主岗位
  await t.as(U.admin, `select app.set_staff_roles($1,$2)`, [emp, ['hotline', 'boss', 'nonsense']]);
  assert.deepEqual((await mem()).roles.sort(), ['hotline', 'picker'], '客户端岗位 / 不认识的岗位不收');
  await t.db.query(`update app.employees set sys_role = 'manager' where id = $1`, [emp]);
  assert.deepEqual((await mem()).roles.sort(), ['hotline', 'manager']);
  await rejects(t.asRole(a.user_id, `select app.set_staff_roles($1,$2)`, [emp, ['admin']]), /PERMISSION_DENIED/);
  // 停用（离职）→ 自动锁、身份失效
  await t.db.query(`update app.employees set active = false where id = $1`, [emp]);
  assert.equal((await acc()).locked, true); assert.equal((await mem()).active, false);
  assert.equal((await t.asRole(a.user_id, `select count(*)::int n from app.customers`))[0].n, 0, '离职：马上什么都读不到');
  await rejects(t.as(U.admin, `select app.set_staff_lock($1,false)`, [emp]), /已经停用/);
  void org;
});

test('演示身份那些成员行不被动到', async () => {
  const t = await setup();
  const before = await t.db.query(`select user_id, roles::text[] r, active from app.members order by user_id`);
  await t.db.query(`update app.employees set emp_no = 'S00' || (row_number)::text from (select id, row_number() over () from app.employees) x where x.id = app.employees.id`);
  for (const e of (await t.db.query(`select id from app.employees`)).rows) await t.as(U.admin, `select app.set_staff_password($1,'abc12345')`, [e.id]);
  const after = await t.db.query(`select user_id, roles::text[] r, active from app.members where user_id = any($1) order by user_id`, [before.rows.map((x) => x.user_id)]);
  assert.deepEqual(after.rows, before.rows);
});
