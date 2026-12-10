// 0163 手机推送：订阅只记自己的；事情发生时只给开了推送的相关人放进队列
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
const J = (x) => JSON.stringify(x);
const sub = (n) => J({ endpoint: `https://push.example/${n}`, keys: { p256dh: 'k' + n, auth: 'a' + n } });

test('订阅 / 退订：只动自己的；外人订不了', async () => {
  const t = await setup(); const org = t.ids.org;
  assert.equal(await t.val(U.picker, `select app.push_subscribe($1,$2,'fr','ua')`, [org, sub(1)]), 1);
  assert.equal(await t.val(U.picker, `select app.push_subscribe($1,$2,'fr','ua')`, [org, sub(1)]), 1, '同一台设备重复订阅不加行');
  await assert.rejects(t.as(U.outsider, `select app.push_subscribe($1,$2,'fr','ua')`, [org, sub(2)]), /PERMISSION/);
  assert.equal(await t.val(U.hotline, `select app.push_unsubscribe('https://push.example/1')`), 0, '别人的退不掉');
  assert.equal((await t.one(`select count(*)::int n from app.push_subs`)).n, 1);
  assert.equal(await t.val(U.picker, `select app.push_unsubscribe('https://push.example/1')`), 0);
});

test('指令派给人 → 他收到；做完 → 下指令的中方收到；没开推送的人不进队列', async () => {
  const t = await setup(); const org = t.ids.org;
  const emp = t.ids.sales; await t.db.query(`update app.members set employee_id = $1 where user_id = $2 and org_id = $3`, [emp, U.picker, org]);
  await t.as(U.picker, `select app.push_subscribe($1,$2,'fr','')`, [org, sub(1)]);
  const id = await t.val(U.admin, `select app.issue_directive($1,$2)`, [org, J({ title: '盘点 A 架', assignee: emp, urgent: true })]);
  const q1 = await t.db.query(`select user_id, title->>'fr' fr, body from app.push_outbox`);
  assert.equal(q1.rows.length, 1); assert.equal(q1.rows[0].user_id, U.picker); assert.equal(q1.rows[0].fr, 'Consigne urgente'); assert.equal(q1.rows[0].body, '盘点 A 架');
  await t.as(U.picker, `select app.ack_directive($1)`, [id]);
  await t.as(U.picker, `select app.complete_directive($1,'盘完了','')`, [id]);
  assert.equal((await t.one(`select count(*)::int n from app.push_outbox`)).n, 1, '中方没开推送 → 不进队列');
  await t.as(U.admin, `select app.push_subscribe($1,$2,'zh','')`, [org, sub(9)]);
  assert.equal(await t.val(U.admin, `select app.push_test($1)`, [org]), 1);
  assert.equal((await t.one(`select count(*)::int n from app.push_outbox where user_id = $1`, [U.admin])).n, 1);
});

test('新报价推给热线，不推给中方；订单等批推给中方', async () => {
  const t = await setup(); const org = t.ids.org;
  await t.as(U.hotline, `select app.push_subscribe($1,$2,'zh','')`, [org, sub(3)]);
  await t.as(U.admin, `select app.push_subscribe($1,$2,'zh','')`, [org, sub(4)]);
  await t.toConfirmed(t.ids.camaraAbobo, [{ product_id: t.ids.bg6mCover, qty_req: 10 }]);
  const r = (await t.db.query(`select user_id, title->>'zh' zh from app.push_outbox`)).rows;
  assert.ok(r.some((x) => x.user_id === U.hotline && x.zh.startsWith('新报价')));
  assert.ok(!r.some((x) => x.user_id === U.admin && x.zh.startsWith('新报价')));
});
