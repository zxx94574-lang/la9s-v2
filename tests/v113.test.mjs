// 0113 退货：先跟客户对账，中方「确认」才动账；中方没确认单子不关
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); return true; });
const J = JSON.stringify;

test('退货新顺序：登记 → 跟客户对账（凭证）→ 中方确认（账才减）→ 检货 → 关', async () => {
  const t = await setup(); const c = t.ids.camaraAbobo;
  await t.db.query(`update app.org_settings set value = '{"proof_first":true}' where org_id = $1 and key = 'return_flow'`, [t.ids.org]);
  const open = async () => (await t.as(U.admin, `select rt_no, pending from app.v_open_returns where org_id=$1 and customer_id=$2`, [t.ids.org, c])).map((x) => x.pending);
  const kinds = async () => (await t.as(U.finance, `select * from app.ar_open_items($1)`, [t.ids.org])).filter((x) => x.customer_id === c && x.kind.startsWith('return')).map((x) => x.kind).sort();
  const d = await t.toConfirmed(c, [{ product_id: t.ids.bg6mCover, qty_req: 10 }]); await t.shipAll(d);
  const [l] = await t.lines(d); const due0 = await t.due(d);
  const r = await t.val(U.hotline, `select app.request_return($1,'quality','坏',$2,null,now(),'r.jpg')`, [d, J([{ line_id: l.id, qty: 2 }])]);
  assert.deepEqual(await open(), ['reconcile']); assert.deepEqual(await kinds(), ['return_recon']);
  // 没跟客户对账，中方不能确认；可以不认（写原因）
  await rejects(t.as(U.admin, `select app.decide_return($1,true,null)`, [r]), /还没跟客户对账/);
  assert.equal(await t.due(d), due0, '没确认：账不动');
  await t.as(U.hotline, `select app.return_reconciled($1,'ok.jpg')`, [r]);
  await rejects(t.as(U.hotline, `select app.return_reconciled($1,'ok2.jpg')`, [r]), /已经对过账/);
  assert.deepEqual(await open(), ['decide'], '对完账 → 等中方确认，单子没关');
  assert.deepEqual(await kinds(), ['return_wait']);
  assert.equal(await t.due(d), due0, '对了账但中方没确认：账还是不动');
  await rejects(t.as(U.hotline, `select app.decide_return($1,true,null)`, [r]), /FORBIDDEN|权限|admin/i);
  await t.as(U.admin, `select app.decide_return($1,true,null)`, [r]);
  assert.equal(Number(await t.due(d)), Number(due0) - 2 * 550, '中方确认：账减');
  assert.deepEqual(await open(), ['inspect']); assert.deepEqual(await kinds(), ['return_inspect']);
  const rl = await t.one(`select id from app.return_lines where return_id=$1`, [r]);
  await t.as(U.manager, `select app.inspect_return_line($1,1,1)`, [rl.id]);
  assert.deepEqual(await open(), [], '确认 + 对账 + 检货都做完才关'); assert.deepEqual(await kinds(), []);
});

test('退货当天没对清（按登记那天算）→ 这位客户出不了货；中方不认 → 放开', async () => {
  const t = await setup(); const c = t.ids.camaraAbobo;
  await t.db.query(`update app.org_settings set value = '{"proof_first":true}' where org_id = $1 and key = 'return_flow'`, [t.ids.org]);
  const mk = () => t.toConfirmed(c, [{ product_id: t.ids.bg6mCover, qty_req: 10 }]);
  const d = await mk(); await t.shipAll(d); const [l] = await t.lines(d);
  const r = await t.val(U.hotline, `select app.request_return($1,'other','客户不要了',$2,null,now(),'r.jpg')`, [d, J([{ line_id: l.id, qty: 2 }])]);
  await t.shipAll(await mk());                                       // 当天：还能出
  await t.db.query(`update app.returns set requested_at = now() - interval '1 day' where id = $1`, [r]);
  const d3 = await mk(); await rejects(t.shipAll(d3), /还没跟客户对清/);
  await rejects(t.as(U.admin, `select app.decide_return($1,false,null)`, [r]), /原因/);
  await t.as(U.admin, `select app.decide_return($1,false,'和我们发的批次对不上')`, [r]);
  await t.shipAll(d3);
  await rejects(t.as(U.hotline, `select app.return_reconciled($1,'x.jpg')`, [r]), /已经驳回/);
});

test('原则上不认的退货（人为损坏）：先中方定，认了再对账；等中方期间不拦出货', async () => {
  const t = await setup(); const c = t.ids.camaraAbobo;
  await t.db.query(`update app.org_settings set value = '{"proof_first":true}' where org_id = $1 and key = 'return_flow'`, [t.ids.org]);
  const mk = () => t.toConfirmed(c, [{ product_id: t.ids.bg6mCover, qty_req: 10 }]);
  const d = await mk(); await t.shipAll(d); const [l] = await t.lines(d);
  const r = await t.val(U.hotline, `select app.request_return($1,'customer_damage','摔了',$2,null,now(),'r.jpg')`, [d, J([{ line_id: l.id, qty: 1 }])]);
  const open = async () => (await t.as(U.admin, `select pending from app.v_open_returns where id=$1`, [r])).map((x) => x.pending);
  assert.deepEqual(await open(), ['decide']);
  await rejects(t.as(U.hotline, `select app.return_reconciled($1,'x.jpg')`, [r]), /先等中方/);
  await t.db.query(`update app.returns set requested_at = now() - interval '3 days' where id = $1`, [r]);
  await t.shipAll(await mk());                                       // 等中方定：不怪员工，不拦
  await rejects(t.as(U.admin, `select app.decide_return($1,true,null)`, [r]), /破例原因/);
  await t.as(U.admin, `select app.decide_return($1,true,'老客户，破例一次')`, [r]);
  assert.deepEqual(await open(), ['reconcile']);
  await t.as(U.hotline, `select app.return_reconciled($1,'x.jpg')`, [r]);
});

test('「超过几天算拖」是参数', async () => {
  const t = await setup(); const c = t.ids.camaraAbobo;
  const has = async () => (await t.as(U.finance, `select * from app.ar_open_items($1)`, [t.ids.org])).some((x) => x.customer_id === c && x.kind === 'unsigned');
  const d = await t.toConfirmed(c, [{ product_id: t.ids.bg6mCover, qty_req: 10 }]); const s = await t.shipAll(d);
  await t.db.query(`update app.shipments set shipped_at = now() - interval '3 days' where id = $1`, [s]);
  assert.equal(await has(), true);
  await t.db.query(`insert into app.org_settings (org_id, key, value) values ($1,'ar_policy','{"unsigned_days":5}')`, [t.ids.org]);
  assert.equal(await has(), false);
});
