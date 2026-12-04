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

test('设备：普通员工 1 台、中方 3 台；新设备等批准；超了要停旧的', async () => {
  const t = await setup();
  await link(t, U.hotline, 'Hot', 'hotline'); await link(t, U.admin, 'Boss', 'admin');
  assert.equal((await chk(t, U.hotline, 'A')).status, 'approved', '第一台自动过');
  assert.equal((await chk(t, U.hotline, 'B')).status, 'pending', '第二台要批准');
  assert.equal((await t.asRole(U.hotline, `select app.device_ok('B') ok`))[0].ok, false);
  assert.equal((await t.asRole(U.hotline, `select app.device_ok('A') ok`))[0].ok, true);
  const [b] = (await t.db.query(`select id from app.devices where device_key = 'B'`)).rows;
  const [a] = (await t.db.query(`select id from app.devices where device_key = 'A'`)).rows;
  await chk(t, U.admin, 'BOSS1');
  await assert.rejects(t.asRole(U.admin, `select app.device_decide($1,'approve','{}','BOSS1')`, [b.id]), /最多 1 台/);
  await t.asRole(U.admin, `select app.device_decide($1,'approve',$2::uuid[],'BOSS1')`, [b.id, `{${a.id}}`]);
  assert.equal((await chk(t, U.hotline, 'A')).status, 'revoked', '旧的被停');
  assert.equal((await chk(t, U.hotline, 'B')).status, 'approved');
  // 员工不能批
  await assert.rejects(t.asRole(U.hotline, `select app.device_decide($1,'approve')`, [a.id]));
  // 中方自己的新设备：在新设备上批不了自己
  assert.equal((await chk(t, U.admin, 'BOSS2')).status, 'pending');
  const [b2] = (await t.db.query(`select id from app.devices where device_key = 'BOSS2'`)).rows;
  await assert.rejects(t.asRole(U.admin, `select app.device_decide($1,'approve','{}','BOSS2')`, [b2.id]), /已批准的设备/);
  await t.asRole(U.admin, `select app.device_decide($1,'approve','{}','BOSS1')`, [b2.id]);
  assert.equal((await chk(t, U.admin, 'BOSS2')).status, 'approved');
  assert.equal((await t.asRole(U.admin, `select app.dev_limit($1,$2) n`, [t.ids.org, U.admin]))[0].n, 3);
});
