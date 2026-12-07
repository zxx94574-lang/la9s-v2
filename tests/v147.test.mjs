import test from 'node:test'; import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
import { creditReview } from '../src/lib/creditReview.js';

test('账期评估（0147）：credit_deals 给出每张出过货的单；只有中方 / 财务能取；「知道了」只中方', async () => {
  const t = await setup();
  const org = t.ids.org;
  const d1 = await t.toConfirmed(t.ids.camaraAbobo, [{ product_id: t.ids.bg6mCover, qty_req: 10 }]);
  await t.shipAll(d1);
  const rows = await t.as(U.admin, `select * from app.credit_deals($1)`, [org]);
  const r = rows.find((x) => x.deal_id === d1);
  assert.ok(r); assert.ok(Number(r.amount) > 0); assert.equal(r.paid_on, null); assert.equal(Number(r.due), Number(r.amount));
  assert.equal((await t.as(U.admin, `select * from app.credit_deals($1,$2)`, [org, t.ids.bigS])).length, 0);
  await assert.rejects(t.as(U.hotline, `select * from app.credit_deals($1)`, [org]), /PERMISSION|FORBIDDEN|权限|只有/);
  const cr = creditReview({ credit_days: 0, credit_limit: null }, rows.filter((x) => x.customer_id === t.ids.camaraAbobo).map((x) => ({ ...x, shipped_on: new Date(x.shipped_on).toISOString().slice(0, 10) })), new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10), 6);
  assert.equal(cr.pay.late, 1); assert.equal(cr.verdict, 'keep_cash');
  await assert.rejects(t.as(U.manager, `select app.credit_mark_seen($1,'m1',null)`, [t.ids.camaraAbobo]), /PERMISSION|FORBIDDEN|权限|只有/);
  await t.as(U.admin, `select app.credit_mark_seen($1,'m1',null)`, [t.ids.camaraAbobo]);
  await t.as(U.admin, `select app.credit_mark_seen($1,'m1','再看')`, [t.ids.camaraAbobo]);
  assert.equal((await t.one(`select count(*)::int n from app.credit_marks where customer_id = $1`, [t.ids.camaraAbobo])).n, 1);
});

test('盘点待办（0148）：没派 → 进行中 → 等确认 → 金蝶没录；销售看不到', async () => {
  const t = await setup();
  const org = t.ids.org;
  const steps = async (u) => (await t.as(u, `select step, a, b from app.count_todo($1)`, [org])).map((r) => r.step);
  assert.deepEqual(await steps(U.admin), []);
  const c = await t.val(U.admin, `select app.count_start($1,'x',false)`, [org]);
  assert.deepEqual(await steps(U.admin), ['assign']); assert.deepEqual(await steps(U.hotline), []);
  const tk = await t.val(U.admin, `select app.count_task_set2($1,$2,$3,null)`, [c, t.ids.picker, ['SS-A']]);
  assert.deepEqual(await steps(U.manager), ['open']);
  await t.as(U.admin, `select app.count_add($1,'SS-A-1',$2,5,null)`, [c, t.ids.bg6mScreen]);
  await t.as(U.admin, `select app.count_task_done($1,true)`, [tk]);
  assert.deepEqual(await steps(U.admin), ['confirm']); assert.deepEqual(await steps(U.manager), []);
  await t.val(U.admin, `select app.count_apply($1)`, [c]);
  assert.deepEqual(await steps(U.admin), ['kd']); assert.deepEqual(await steps(U.finance), ['kd']);
  await t.as(U.admin, `select app.count_kd_done($1)`, [c]);
  assert.deepEqual(await steps(U.admin), []);
});
