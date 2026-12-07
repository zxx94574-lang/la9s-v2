// 0142（Frank 12-07）：FOB 到港 → 提货（要附件）→ 系统入库 → 金蝶入库 → 互检；过了预计日期没到 → 待办里改日期
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

test('FOB 到港 / 提货 / 入库 / 金蝶入库 / 互检，每一步待办跟着变', async () => {
  const t = await setup(); const org = t.ids.org;
  await t.db.query(`update app.org_settings set value = '{"pickup_first":true}' where org_id = $1 and key = 'fob_flow'`, [org]);
  const f = await t.val(U.hotline, `select app.create_fob($1,$2,'CI','warehouse','XOF',$3)`, [org, t.ids.bigS, JSON.stringify([{ product_id: t.ids.x6516, qty: 100 }])]);
  const [l] = await t.as(U.admin, `select id from app.fob_lines where project_id=$1`, [f]);
  await t.as(U.admin, `select app.set_fob_price($1,1000)`, [l.id]);
  await t.as(U.manager, `select app.fob_advance($1,'purchasing','{"po_no":"PO1"}')`, [f]);
  await t.as(U.manager, `select app.fob_advance($1,'in_transit','{"eta":"2026-01-10"}')`, [f]);
  const todo = async () => (await t.as(U.admin, `select * from app.fob_todo($1)`, [org])).filter((r) => r.project_id === f).map((r) => r.step);
  assert.deepEqual(await todo(), ['eta_due'], '过了预计日期还在途 → 待办问到了没');
  assert.equal((await t.as(U.hotline, `select * from app.fob_todo($1)`, [org])).length, 0, '热线看不到这类待办');
  // 没到：改预计日期（要原因）→ 新日期没到之前不再提醒
  await assert.rejects(t.as(U.manager, `select app.fob_set_eta($1,'2099-01-01','')`, [f]), /为什么改/);
  await t.as(U.manager, `select app.fob_set_eta($1,'2099-01-01','船期推迟')`, [f]);
  assert.deepEqual(await todo(), []);
  const port = async () => (await t.as(U.admin, `select * from app.fob_port_list($1)`, [org])).find((r) => r.project_id === f);
  assert.equal((await port()).eta_changes, 1);
  // 没提货不能入库
  await assert.rejects(t.as(U.manager, `select app.fob_receive($1,$2)`, [f, JSON.stringify([{ line_id: l.id, qty: 100 }])]), /先登记提货/);
  await t.as(U.manager, `select app.fob_port_arrive($1,'2026-12-05')`, [f]);
  assert.deepEqual(await todo(), ['pickup']);
  await assert.rejects(t.as(U.manager, `select app.fob_pickup($1,'','2026-12-06')`, [f]), /附件/);
  await assert.rejects(t.as(U.hotline, `select app.fob_pickup($1,'doc.jpg','2026-12-06')`, [f]), /PERMISSION/);
  await t.as(U.manager, `select app.fob_pickup($1,'doc.jpg','2026-12-06')`, [f]);
  assert.deepEqual(await todo(), ['receive']);
  await assert.rejects(t.as(U.manager, `select app.fob_kd_in($1,null)`, [f]), /还没入库/);
  await t.as(U.manager, `select app.fob_receive($1,$2)`, [f, JSON.stringify([{ line_id: l.id, qty: 100 }])]);
  assert.deepEqual(await todo(), ['kd_in']);
  await assert.rejects(t.as(U.finance, `select app.fob_kd_check($1,true,null)`, [f]), /金蝶还没入库/);
  await t.as(U.finance, `select app.fob_kd_in($1,'金蝶入库单 CIRK001')`, [f]);
  assert.deepEqual(await todo(), ['kd_check']);
  await assert.rejects(t.as(U.finance, `select app.fob_kd_check($1,false,'')`, [f]), /差在哪/);
  await t.as(U.finance, `select app.fob_kd_check($1,false,'金蝶少 2 片')`, [f]);
  assert.deepEqual(await todo(), ['kd_diff'], '不一致的留在待办里');
  await t.as(U.finance, `select app.fob_kd_check($1,true,'补录后一致')`, [f]);
  assert.deepEqual(await todo(), []);
  assert.equal((await port()).kd_check, 'ok');
});
