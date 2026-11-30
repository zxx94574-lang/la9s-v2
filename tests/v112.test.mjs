// 0112 退货必须当天对清、有凭证
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); return true; });
const J = JSON.stringify;

test('退货对账必须有凭证；过了批准当天没对清，这位客户出不了货，对清就放开', async () => {
  const t = await setup(); const c = t.ids.camaraAbobo;
  const mk = () => t.toConfirmed(c, [{ product_id: t.ids.bg6mCover, qty_req: 10 }]);
  const d = await mk(); await t.shipAll(d);
  const [l] = await t.lines(d);
  const r = await t.val(U.hotline, `select app.request_return($1,'quality','坏',$2,null,now(),'r.jpg')`, [d, J([{ line_id: l.id, qty: 2 }])]);
  await t.as(U.admin, `select app.decide_return($1,true,'核实过')`, [r]);
  await rejects(t.as(U.hotline, `select app.return_reconciled($1)`, [r]), /要有凭证/);
  await rejects(t.as(U.hotline, `select app.return_reconciled($1,'')`, [r]), /凭证/);
  const d2 = await mk(); await t.shipAll(d2);                       // 批准当天：还能出
  await t.db.query(`update app.returns set requested_at = now() - interval '1 day' where id = $1`, [r]);
  const d3 = await mk();
  await rejects(t.shipAll(d3), /还没跟客户对清/);
  await t.shipAll(await t.toConfirmed(t.ids.camaraOme, [{ product_id: t.ids.bg6mCover, qty_req: 5 }]));   // 别的客户不受影响
  await t.as(U.hotline, `select app.return_reconciled($1,'ok.jpg')`, [r]);
  assert.equal((await t.one(`select reconciled_proof p from app.returns where id=$1`, [r])).p, 'ok.jpg');
  await t.shipAll(d3);                                               // 对清了 → 放开
  // 中方放行、关掉开关 两条路
  const r2 = await t.val(U.hotline, `select app.request_return($1,'quality','坏',$2,null,now(),'r.jpg')`, [d, J([{ line_id: l.id, qty: 1 }])]);
  await t.as(U.admin, `select app.decide_return($1,true,'核实过')`, [r2]);
  await t.db.query(`update app.returns set requested_at = now() - interval '2 days' where id = $1`, [r2]);
  const d4 = await mk(); await rejects(t.shipAll(d4), /对清/);
  await t.as(U.admin, `select app.release_ship_gate($1,'credit','客户在外地，明天补截图')`, [d4]); await t.shipAll(d4);
  const d5 = await mk(); await rejects(t.shipAll(d5), /对清/);
  await t.db.query(`insert into app.org_settings (org_id, key, value) values ($1,'ar_policy','{"return_same_day":false}')`, [t.ids.org]);
  await t.shipAll(d5);
});
