// 0128（Frank 12-04）：按账号 / 岗位收窄 —— 订单、打卡、指令、询单、SOP
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

test('执行层只看自己的；主管看全部时间的单（0136）；SOP 按岗位', async () => {
  const t = await setup(); const org = t.ids.org;
  const line = [{ product_id: t.ids.bg6mCover, qty_req: 2 }];
  // 一张中方建的报价（热线能看到：待确认）；一张推到找货（库管员能看到）；一张去年的已完结单
  const q1 = await t.val(U.admin, `select app.create_quote($1,$2,'XOF',$3)`, [org, t.ids.camaraAbobo, JSON.stringify(line)]);
  const q2 = await t.val(U.admin, `select app.create_quote($1,$2,'XOF',$3)`, [org, t.ids.bigS, JSON.stringify(line)]);
  await t.as(U.admin, `select app.start_picking($1)`, [q2]);
  const q3 = await t.val(U.admin, `select app.create_quote($1,$2,'XOF',$3)`, [org, t.ids.camaraOme, JSON.stringify(line)]);
  await t.db.query(`update app.deals set status = 'shipped', created_at = now() - interval '400 days' where id = $1`, [q3]);
  const seen = async (uid) => (await t.asRole(uid, `select id from app.deals where org_id = $1`, [org])).map((r) => r.id);
  const a = await seen(U.admin); assert.ok([q1, q2, q3].every((x) => a.includes(x)));
  const h = await seen(U.hotline); assert.ok(h.includes(q1)); assert.ok(!h.includes(q3));
  const p = await seen(U.picker); assert.ok(p.includes(q2)); assert.ok(!p.includes(q1)); assert.ok(!p.includes(q3));
  const m = await seen(U.manager); assert.ok(m.includes(q1) && m.includes(q2)); assert.ok(m.includes(q3), '0136：主管看全部时间的单');
  const f = await seen(U.finance); assert.ok(f.includes(q3));
  // 明细跟着单走
  assert.equal((await t.asRole(U.picker, `select count(*)::int n from app.deal_lines where deal_id = $1`, [q1]))[0].n, 0);
  // 热线做过一步的单（写进事件）以后一直看得到
  await t.db.query(`update app.deals set status = 'shipped', created_at = now() - interval '400 days' where id = $1`, [q1]);
  assert.ok(!(await seen(U.hotline)).includes(q1));
  await t.db.query(`insert into app.deal_events (deal_id, user_id, action) values ($1,$2,'hotline_ok')`, [q1, U.hotline]);
  assert.ok((await seen(U.hotline)).includes(q1));

  // 打卡：执行层只看自己的
  await t.db.query(`insert into app.attendance (org_id, user_id, kind, ok) values ($1,$2,'in',true),($1,$3,'in',true)`, [org, U.hotline, U.picker]);
  const att = await t.asRole(U.hotline, `select user_id from app.attendance where org_id = $1`, [org]);
  assert.deepEqual([...new Set(att.map((r) => r.user_id))], [U.hotline]);
  assert.equal((await t.asRole(U.manager, `select count(*)::int n from app.attendance where org_id = $1`, [org]))[0].n, 2);

  // SOP：热线只看热线 + 全员；仓库主管看仓库 / 仓库主管 / 主管；中方全看
  await t.db.query(`insert into app.sop_docs (org_id, dept, title) values ($1,'全员','a'),($1,'热线','b'),($1,'销售','c'),($1,'仓库主管','d'),($1,'销售主管','e')`, [org]);
  const sop = async (uid) => (await t.asRole(uid, `select dept from app.sop_docs where org_id = $1 order by dept`, [org])).map((r) => r.dept);
  assert.deepEqual(await sop(U.hotline), ['全员', '热线']);
  assert.deepEqual((await sop(U.manager)).sort(), ['仓库主管', '全员'].sort());
  assert.equal((await sop(U.admin)).length, 5);
});
