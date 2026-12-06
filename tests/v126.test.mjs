// 0126（Frank 12-04）设备管控：第一台自动过、之后要批准、超台数先停旧的、自己的新设备不能自己批
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

async function link(t, uid, short, role) {
  const org = t.ids.org;
  const e = (await t.db.query(`insert into app.employees (org_id, short_name, emp_no, sys_role) values ($1,$2,$3,$4) returning id`, [org, short, 'S' + Math.floor(Math.random() * 900 + 100), role])).rows[0].id;
  await t.db.query(`update app.members set employee_id = $1 where user_id = $2`, [e, uid]);
  await t.db.query(`update app.staff_accounts set user_id = $1 where employee_id = $2`, [uid, e]);
}
const chk = async (t, u, key, kind = 'pc') => (await t.asRole(u, `select app.device_check($1,$2,'Chrome') s`, [key, kind]))[0].s;

test('设备（0135）：不限的人不用批准；其他人第一台自动过、之后要「不限的中方」批准；设备数按账号定', async () => {
  const t = await setup();
  await link(t, U.hotline, 'Hot', 'hotline'); await link(t, U.admin, 'Boss', 'admin'); await link(t, U.manager, 'Lead', 'manager');
  // 没设过的中方 = 默认 1 台，也批不了别人
  assert.equal((await chk(t, U.admin, 'BOSS1')).status, 'approved');
  assert.equal((await chk(t, U.admin, 'BOSS2')).status, 'pending', '没设成不限的中方，第二台也要批准');
  assert.equal((await chk(t, U.hotline, 'A')).status, 'approved', '第一台自动过');
  assert.equal((await chk(t, U.hotline, 'B')).status, 'pending', '第二台要批准');
  const [b] = (await t.db.query(`select id from app.devices where device_key = 'B'`)).rows;
  const [a] = (await t.db.query(`select id from app.devices where device_key = 'A'`)).rows;
  await assert.rejects(t.asRole(U.admin, `select app.device_decide($1,'approve','{}','BOSS1')`, [b.id]), /不限/);
  // 把这位中方设成不限（库里直接设，等于 Frank 在档案里改）
  await t.db.query(`update app.staff_accounts set device_limit = 0 where user_id = $1`, [U.admin]);
  assert.equal((await chk(t, U.admin, 'ANY-NEW')).status, 'approved', '不限：哪台都直接进');
  assert.equal((await t.asRole(U.admin, `select app.device_ok('WHATEVER') ok`))[0].ok, true);
  // 批准：超了台数先停旧的
  await assert.rejects(t.asRole(U.admin, `select app.device_decide($1,'approve','{}','X')`, [b.id]), /最多 1 台/);
  await t.asRole(U.admin, `select app.device_decide($1,'approve',$2::uuid[],'X')`, [b.id, `{${a.id}}`]);
  assert.equal((await chk(t, U.hotline, 'A')).status, 'revoked', '旧的被停');
  assert.equal((await chk(t, U.hotline, 'B')).status, 'approved');
  assert.equal((await t.asRole(U.hotline, `select app.device_ok('A') ok`))[0].ok, false);
  // 员工、主管都不能批，也不能改设备数
  await assert.rejects(t.asRole(U.hotline, `select app.device_decide($1,'approve')`, [a.id]));
  await assert.rejects(t.asRole(U.manager, `select app.device_decide($1,'approve')`, [a.id]));
  const emp = (await t.db.query(`select employee_id from app.staff_accounts where user_id = $1`, [U.manager])).rows[0].employee_id;
  await assert.rejects(t.asRole(U.manager, `select app.set_device_limit($1,'staff',$2,0)`, [t.ids.org, emp]));
  // 主管默认也是 1 台；中方给他改成 2 台 → 第二台批准时不用停旧的
  assert.equal((await chk(t, U.manager, 'M1')).status, 'approved'); assert.equal((await chk(t, U.manager, 'M2')).status, 'pending');
  await t.asRole(U.admin, `select app.set_device_limit($1,'staff',$2,2)`, [t.ids.org, emp]);
  const [m2] = (await t.db.query(`select id from app.devices where device_key = 'M2'`)).rows;
  await t.asRole(U.admin, `select app.device_decide($1,'approve','{}','X')`, [m2.id]);
  assert.equal((await chk(t, U.manager, 'M2')).status, 'approved'); assert.equal((await chk(t, U.manager, 'M1')).status, 'approved');
  assert.equal((await t.asRole(U.admin, `select app.dev_limit($1,$2) n`, [t.ids.org, U.manager]))[0].n, 2);
  // 客户档案的设备数
  await t.asRole(U.admin, `select app.set_device_limit($1,'customer',$2,2)`, [t.ids.org, t.ids.custA || (await t.db.query(`select id from app.customers limit 1`)).rows[0].id]);
});
