// 0175（624 ④）：档案改动自动记 改前 → 改后；中方单条回退；之后又改过的不让退；设置也能单条退
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

test('档案修改记录 + 单条回退', async () => {
  const t = await setup(); const org = t.ids.org;
  const cid = t.ids.bigS;
  await t.as(U.admin, `select app.edit_customer_info($1,$2)`, [cid, JSON.stringify({ city: 'Bouaké' })]);
  await t.as(U.admin, `select app.edit_customer_info($1,$2)`, [cid, JSON.stringify({ phone: '+225 07 09 64 10 77' })]);
  const list = await t.as(U.admin, `select * from app.row_history_list($1, 50) where tbl = 'customers' and row_id = $2`, [org, cid]);
  assert.ok(list.length >= 2);
  const cityRow = list.find((r) => r.new?.city === 'Bouaké');
  assert.equal(cityRow.old.city, 'Adjamé');
  await assert.rejects(t.as(U.hotline, `select * from app.row_history_list($1, 50)`, [org]), /PERMISSION_DENIED/);
  await assert.rejects(t.as(U.manager, `select app.row_history_revert($1,'x')`, [cityRow.id]), /PERMISSION_DENIED/);
  await assert.rejects(t.as(U.admin, `select app.row_history_revert($1,'')`, [cityRow.id]), /为什么/);
  // 城市之后又改了一次 → 先退后面那条
  await t.as(U.admin, `select app.edit_customer_info($1,$2)`, [cid, JSON.stringify({ city: 'Daloa' })]);
  await assert.rejects(t.as(U.admin, `select app.row_history_revert($1,'录错了')`, [cityRow.id]), /之后又被改过/);
  const last = (await t.as(U.admin, `select * from app.row_history_list($1, 50) where tbl = 'customers' and row_id = $2 and new->>'city' = 'Daloa'`, [org, cid]))[0];
  await t.as(U.admin, `select app.row_history_revert($1,'录错了')`, [last.id]);
  assert.equal((await t.db.query(`select city from app.customers where id = $1`, [cid])).rows[0].city, 'Bouaké');
  await assert.rejects(t.as(U.admin, `select app.row_history_revert($1,'再来')`, [last.id]), /退回过了/);
  await t.as(U.admin, `select app.row_history_revert($1,'录错了')`, [cityRow.id]);
  const c = (await t.db.query(`select city, phone from app.customers where id = $1`, [cid])).rows[0];
  assert.equal(c.city, 'Adjamé'); assert.equal(c.phone, '+225 07 09 64 10 77');   // 电话那条没动
  const rv = (await t.as(U.admin, `select * from app.row_history_list($1, 50) where revert_of = $2`, [org, cityRow.id]))[0];
  assert.equal(rv.note, '录错了');

  // 设置单条退回
  await t.as(U.admin, `select app.set_org_setting($1,'test_k','{"a":1}'::jsonb)`, [org]);
  await t.as(U.admin, `select app.set_org_setting($1,'test_k','{"a":2}'::jsonb)`, [org]);
  const aid = (await t.db.query(`select id from app.audit_log where action = 'set_org_setting' and detail->>'key' = 'test_k' order by id desc limit 1`)).rows[0].id;
  await t.as(U.admin, `select app.setting_revert($1,'改回去')`, [aid]);
  assert.deepEqual((await t.db.query(`select value from app.org_settings where org_id = $1 and key = 'test_k'`, [org])).rows[0].value, { a: 1 });
  await assert.rejects(t.as(U.admin, `select app.setting_revert($1,'再来')`, [aid]), /之后又被改过/);
});
