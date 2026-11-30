// 0111 没了结的事：退货没批 / 没检 / 没对账、没签收、多付挂着、有欠款没对账——一次列全
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
const J = JSON.stringify;

test('没了结的事按客户列全，处理完一件少一件', async () => {
  const t = await setup(); const c = t.ids.camaraAbobo;
  const items = async () => (await t.as(U.finance, `select * from app.ar_open_items($1)`, [t.ids.org])).filter((x) => x.customer_id === c);
  const kinds = async () => (await items()).map((x) => x.kind).filter((k) => k !== 'cash_overdue').sort();   // 0114: 现金客户过夜没结清另有一条, 在 v114 测
  assert.deepEqual(await kinds(), []);
  const d = await t.toConfirmed(c, [{ product_id: t.ids.bg6mCover, qty_req: 10 }]); const s = await t.shipAll(d);
  assert.deepEqual(await kinds(), ['no_statement'], '有欠款、这个月没对过账');
  await t.db.query(`update app.shipments set shipped_at = now() - interval '3 days' where id = $1`, [s]);
  assert.deepEqual(await kinds(), ['no_statement', 'unsigned'], '出库 3 天没签收');
  await t.as(U.hotline, `select app.sign_receipt($1,'s.jpg',now(),'Awa','0701020304','boss')`, [s]);
  const [l] = await t.lines(d);
  const r = await t.val(U.hotline, `select app.request_return($1,'quality','坏',$2,null,now(),'r.jpg')`, [d, J([{ line_id: l.id, qty: 4 }])]);
  assert.deepEqual(await kinds(), ['no_statement', 'return_recon'], '收了退货：先跟客户对');
  const w = (await items()).find((x) => x.kind === 'return_recon'); assert.equal(Number(w.amount), 2200); assert.equal(w.biz_no != null, true);
  await t.as(U.admin, `select app.decide_return($1,true,'核实过')`, [r]);
  assert.deepEqual(await kinds(), ['no_statement', 'return_inspect', 'return_recon'], '批了：还要检货、还要跟客户对这笔退货');
  const rl = await t.one(`select id from app.return_lines where return_id=$1`, [r]);
  await t.as(U.manager, `select app.inspect_return_line($1,3,1)`, [rl.id]);
  assert.deepEqual(await kinds(), ['no_statement', 'return_recon']);
  await t.db.query(`update app.returns set reconciled_at = now() where id = $1`, [r]);
  const b = await t.val(U.finance, `select app.ar_statement_batch($1,current_date,$2)`, [t.ids.org, J([{ customer_id: c, total: 3300, paid: 0, due: 3300, message: 'Bonjour Patron' }])]);
  assert.ok(b); assert.deepEqual(await kinds(), [], '发了对账，退货也对过了 → 清空');
  // 多付的钱挂着
  await t.val(U.finance, `select app.record_receipt2($1,$2)`, [t.ids.org, J({ customer_id: c, received_on: new Date().toISOString().slice(0, 10), currency: 'XOF', method: 'cash', mode: 'oldest', proof: 'x.jpg', amount_landed: 5000 })]);
  const p = (await items()).find((x) => x.kind === 'prepaid'); assert.equal(Number(p.amount), 1700, '付 5000 冲掉 3300，多的 1700 挂着');
  await assert.rejects(t.as(U.picker, `select * from app.ar_open_items($1)`, [t.ids.org]), /PERMISSION_DENIED/);
});
