// 0138（Frank 12-07，待改 581）：长假 / 产假 —— 申请、中方批、休假中、带薪假算出勤
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

test('长假：员工申请 → 中方批 → 带薪的工作日算出勤；不带薪不算；没打卡不算异常', async () => {
  const t = await setup(); const org = t.ids.org;
  const emp = t.ids.picker; await t.db.query(`update app.members set employee_id = $1 where user_id = $2 and org_id = $3`, [emp, U.picker, org]);
  await t.db.query(`insert into app.attendance_settings (org_id) values ($1) on conflict do nothing`, [org]);
  await t.db.query(`update app.employees set emp_no = 'S777', joined_on = '2026-01-01' where id = $1`, [emp]);
  const wd = async (m) => Number((await t.db.query(`select app.worked_days($1,$2,$3) as n`, [org, emp, m])).rows[0].n);
  // 2026-10：周一到周六 27 个工作日（10-01 是周四）
  assert.equal(await wd('2026-10-01'), 0);
  await assert.rejects(t.as(U.picker, `select app.long_leave_request($1,$2)`, [org, JSON.stringify({ kind: '产假', from: '2026-10-20', to: '2026-10-10' })]), /起止日期/);
  const id = await t.val(U.picker, `select app.long_leave_request($1,$2)`, [org, JSON.stringify({ kind: '产假', paid: false, from: '2026-10-05', to: '2026-11-07', reason: '预产期 10 月中' })]);
  assert.equal(await wd('2026-10-01'), 0, '没批之前不算');
  await assert.rejects(t.as(U.picker, `select app.long_leave_decide($1,true,true,null)`, [id]), /PERMISSION|FORBIDDEN|权限/);
  await assert.rejects(t.as(U.admin, `select app.long_leave_decide($1,true,null,null)`, [id]), /带薪还是不带薪/);
  await assert.rejects(t.as(U.picker, `select app.long_leave_request($1,$2)`, [org, JSON.stringify({ kind: '年假', from: '2026-10-30', to: '2026-11-02' })]), /已经有一条/);
  await assert.rejects(t.as(U.picker, `select app.long_leave_request($1,$2)`, [org, JSON.stringify({ kind: '年假', from: '2026-12-01', to: '2026-12-02', employee_id: t.ids.sales })]), /PERMISSION/);
  await t.as(U.admin, `select app.long_leave_decide($1,true,true,'批了')`, [id]);
  // 10-05（周一）→ 10-31：周日 11 / 18 / 25 不算 → 24 个工作日；11 月 11-02 → 11-07 = 6 个
  assert.equal(await wd('2026-10-01'), 24); assert.equal(await wd('2026-11-01'), 6); assert.equal(await wd('2026-09-01'), 0);
  const an = (await t.as(U.admin, `select * from app.attendance_anomalies($1,'2026-10-01','2026-10-31')`, [org])).find((r) => r.employee_id === emp);
  assert.equal(an.missing, 3, '休假前 10-01 → 10-03 三个工作日没打卡算异常，假期里的不算');
  assert.equal(Number(an.leave_days), 24);
  // 提前回来：结束日期改到 10-17 → 10 月只剩 12 个工作日
  await t.as(U.admin, `select app.long_leave_set_end($1,'2026-10-17','提前回来')`, [id]);
  assert.equal(await wd('2026-10-01'), 12); assert.equal(await wd('2026-11-01'), 0);
  // 改成不带薪的另一条：不算出勤，但也不算异常
  const id2 = await t.val(U.admin, `select app.long_leave_request($1,$2)`, [org, JSON.stringify({ employee_id: emp, kind: '事假', paid: false, from: '2026-10-19', to: '2026-10-24' })]);
  assert.equal((await t.db.query(`select status from app.long_leaves where id = $1`, [id2])).rows[0].status, 'approved', '中方登记直接生效');
  assert.equal(await wd('2026-10-01'), 12);
  const m = (await t.as(U.admin, `select * from app.long_leave_month($1,'2026-10-01')`, [org])).find((r) => r.employee_id === emp);
  assert.equal(m.paid_days, 12); assert.equal(m.unpaid_days, 6);
  // 别人看不到这条休假的内容；清单里也没有
  assert.equal((await t.asRole(U.hotline, `select count(*)::int n from app.long_leaves`, []))[0].n, 0);
  assert.equal((await t.asRole(U.picker, `select count(*)::int n from app.long_leaves`, []))[0].n, 2);
  assert.equal((await t.as(U.hotline, `select * from app.long_leave_list($1)`, [org])).length, 0);
  // 撤销：员工撤不了已批准的，中方能
  await assert.rejects(t.as(U.picker, `select app.long_leave_cancel($1,null)`, [id]), /找中方/);
  await t.as(U.admin, `select app.long_leave_cancel($1,'登记错了')`, [id]);
  assert.equal(await wd('2026-10-01'), 0);
});

test('休假中：今天在批准的假期里就是；类型只有中方看得到', async () => {
  const t = await setup(); const org = t.ids.org;
  await t.as(U.admin, `select app.long_leave_request($1,$2)`, [org, JSON.stringify({ employee_id: t.ids.sales, kind: '产假', paid: true, from: new Date(Date.now() - 864e5).toISOString().slice(0, 10), to: new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10) })]);
  const a = await t.as(U.admin, `select * from app.on_leave($1)`, [org]); assert.equal(a.length, 1); assert.equal(a[0].kind, '产假'); assert.equal(a[0].employee_id, t.ids.sales);
  const h = await t.as(U.hotline, `select * from app.on_leave($1)`, [org]); assert.equal(h.length, 1); assert.equal(h[0].kind, null);
});

test('长假通知：中方看到等批的；本人看到结果，点「知道了」才消', async () => {
  const t = await setup(); const org = t.ids.org;
  await t.db.query(`update app.members set employee_id = $1 where user_id = $2 and org_id = $3`, [t.ids.picker, U.picker, org]);
  const notes = (who) => t.as(who, `select * from app.long_leave_notes($1)`, [org]);
  const id = await t.val(U.picker, `select app.long_leave_request($1,$2)`, [org, JSON.stringify({ kind: '年假', from: '2027-02-01', to: '2027-02-06' })]);
  assert.deepEqual((await notes(U.admin)).map((r) => r.what), ['approve']);
  assert.equal((await notes(U.picker)).length, 0); assert.equal((await notes(U.hotline)).length, 0);
  await t.as(U.admin, `select app.long_leave_decide($1,true,false,null)`, [id]);
  assert.equal((await notes(U.admin)).length, 0);
  const mine = await notes(U.picker); assert.equal(mine.length, 1); assert.equal(mine[0].what, 'result'); assert.equal(mine[0].paid, false);
  await assert.rejects(t.as(U.hotline, `select app.long_leave_seen($1)`, [id]), /PERMISSION/);
  await t.as(U.picker, `select app.long_leave_seen($1)`, [id]);
  assert.equal((await notes(U.picker)).length, 0);
});
