// 0176（624 ③）：FOB 资料 / 附件 / 回款计划（到期没收够进清单）/ 转本地金蝶单号
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

test('FOB 资料 + 附件 + 回款计划 + 转本地金蝶单号', async () => {
  const t = await setup(); const org = t.ids.org;
  const one = async (sql, p) => (await t.db.query(sql, p)).rows[0];
  const fob = (await one(`insert into app.fob_projects (org_id, fob_no, customer_id, country, control, currency, status) values ($1,'FOB-T9',$2,'CI','warehouse','CNY','in_transit') returning id`, [org, t.ids.bigS])).id;
  await t.as(U.admin, `select app.fob_info_set($1,$2)`, [fob, JSON.stringify({ contract: 'PI-001', container: 'MSKU1' })]);
  await t.as(U.admin, `select app.fob_info_set($1,$2)`, [fob, JSON.stringify({ bl: 'BL-9' })]);
  assert.deepEqual((await one(`select info from app.fob_info where project_id = $1`, [fob])).info, { contract: 'PI-001', container: 'MSKU1', bl: 'BL-9' });
  await assert.rejects(t.as(U.hotline, `select app.fob_info_set($1,'{}')`, [fob]), /PERMISSION_DENIED/);
  const d = await t.val(U.admin, `select app.fob_doc_add($1,'合同','pi.pdf','data:x',null)`, [fob]);
  await assert.rejects(t.as(U.admin, `select app.fob_doc_remove($1,'')`, [d]), /拿掉/);
  await t.as(U.admin, `select app.fob_doc_remove($1,'传错了')`, [d]);
  assert.ok((await one(`select removed_at from app.fob_docs where id = $1`, [d])).removed_at);
  // 回款计划：昨天 1000、今天 2000、下周 3000；收了 1500 → 到期没收够 = 累计 3000 − 1500
  for (const [days, amt] of [[-1, 1000], [0, 2000], [7, 3000]]) await t.as(U.admin, `select app.fob_plan_add($1,$2)`, [fob, JSON.stringify({ due_on: new Date(Date.now() + days * 864e5).toISOString().slice(0, 10), amount: amt })]);
  await t.db.query(`insert into app.fob_payments (project_id, kind, amount, on_date, method) values ($1,'deposit',1500,current_date,'cash')`, [fob]);
  const due = await t.as(U.admin, `select * from app.fob_plan_due($1)`, [org]);
  assert.equal(due.length, 1); assert.equal(Number(due[0].short), 1500);
  assert.equal((await t.as(U.hotline, `select * from app.fob_plan_due($1)`, [org])).length, 0);
  // 转本地金蝶单号
  await t.db.query(`insert into app.fob_events (project_id, action, detail) values ($1,'to_local','{"warehouse":"LA"}'), ($1,'price','{}')`, [fob]);
  const ev = await one(`select id from app.fob_events where project_id = $1 and action = 'to_local'`, [fob]);
  const ev2 = await one(`select id from app.fob_events where project_id = $1 and action = 'price'`, [fob]);
  await assert.rejects(t.as(U.admin, `select app.fob_event_kd($1,'X')`, [ev2.id]), /转本地/);
  await t.as(U.admin, `select app.fob_event_kd($1,' ciDB001 ')`, [ev.id]);
  assert.equal((await one(`select detail->>'kd_no' k from app.fob_events where id = $1`, [ev.id])).k, 'CIDB001');
});
