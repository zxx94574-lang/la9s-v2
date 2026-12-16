// 0171（Frank 12-16）：FOB 分批发货 + 运费摊到每片 + 两本账 + 记一笔自动冲
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

test('FOB：分两批出、运费按片摊、货款和运费各冲各的、后加运费自动重算、按批改价', async () => {
  const t = await setup(); const org = t.ids.org;
  await t.db.query(`select app.ensure_cash_accounts($1)`, [org]);
  const wave = await t.val(U.admin, `select id from app.cash_accounts where org_id = $1 and name = 'Wave-XOF'`, [org]);
  const f = await t.val(U.hotline, `select app.create_fob($1,$2,'CI','warehouse','XOF',$3)`, [org, t.ids.bigS, JSON.stringify([{ product_id: t.ids.x6516, qty: 100 }])]);
  const [l] = await t.as(U.admin, `select id from app.fob_lines where project_id=$1`, [f]);
  await t.as(U.admin, `select app.set_fob_price($1,1000)`, [l.id]);
  await t.as(U.manager, `select app.fob_advance($1,'purchasing','{"po_no":"PO1"}')`, [f]);
  await t.as(U.manager, `select app.fob_advance($1,'in_transit','{"eta":"2026-12-01"}')`, [f]);
  await t.as(U.manager, `select app.fob_receive($1,$2)`, [f, JSON.stringify([{ line_id: l.id, qty: 100 }])]);
  // 运费项：物流费 30,000 + 感谢费 10,000 = 40,000 → 每片 400
  await assert.rejects(t.as(U.manager, `select app.fob_fee_add($1,$2)`, [f, JSON.stringify({ kind: '到港物流费', amount: 30000 })]), /PERMISSION_DENIED/);
  await t.as(U.finance, `select app.fob_fee_add($1,$2)`, [f, JSON.stringify({ kind: '到港物流费', amount: 30000 })]);
  await t.as(U.finance, `select app.fob_fee_add($1,$2)`, [f, JSON.stringify({ kind: '感谢费', amount: 10000 })]);
  await t.as(U.admin, `select app.fob_release($1,'分批发，先放')`, [f]);
  await t.as(U.manager, `select app.fob_ship2($1,$2,'o1.jpg')`, [f, JSON.stringify([{ line_id: l.id, qty: 40 }])]);
  let m = (await t.as(U.finance, `select * from app.fob_money($1) where project_id = $2`, [org, f]))[0];
  assert.equal(Number(m.fee_pc), 400); assert.equal(Number(m.fee_due), 16000); assert.equal(Number(m.goods_due), 40000);
  // 记一笔货款 30,000（自动冲最老的）+ 一笔运费 16,000
  await t.as(U.finance, `select app.fob_receipt($1,$2,$3)`, [org, t.ids.bigS, JSON.stringify({ what: 'goods', amount: 30000, account_id: wave, proof: 'p.jpg' })]);
  await assert.rejects(t.as(U.finance, `select app.fob_receipt($1,$2,$3)`, [org, t.ids.bigS, JSON.stringify({ what: 'fee', amount: 16000, account_id: wave })]), /凭证/);
  await t.as(U.finance, `select app.fob_receipt($1,$2,$3)`, [org, t.ids.bigS, JSON.stringify({ what: 'fee', amount: 16000, account_id: wave, proof: 'p2.jpg' })]);
  m = (await t.as(U.finance, `select * from app.fob_money($1) where project_id = $2`, [org, f]))[0];
  assert.equal(Number(m.goods_paid), 30000); assert.equal(Number(m.fee_paid), 16000);
  // 货款没进运费账，运费没进货款账
  assert.equal(Number((await t.one(`select coalesce(sum(amount),0) s from app.fob_payments where project_id=$1`, [f])).s), 30000);
  // 后来才知道货车费 10,000 → 每片 500，已发的 40 片运费变 20,000，客户还差 4,000
  await t.as(U.finance, `select app.fob_fee_add($1,$2)`, [f, JSON.stringify({ kind: '货车到仓运费', amount: 10000 })]);
  m = (await t.as(U.finance, `select * from app.fob_money($1) where project_id = $2`, [org, f]))[0];
  assert.equal(Number(m.fee_pc), 500); assert.equal(Number(m.fee_due) - Number(m.fee_paid), 4000);
  // 第二批 60 片，中方把这批的价改成 900
  await t.as(U.manager, `select app.fob_ship2($1,$2,'o2.jpg')`, [f, JSON.stringify([{ line_id: l.id, qty: 60 }])]);
  const s2 = (await t.as(U.admin, `select id from app.fob_ship_lines where project_id=$1 and qty=60`, [f]))[0].id;
  await assert.rejects(t.as(U.manager, `select app.fob_ship_set($1,$2)`, [s2, JSON.stringify({ unit_price: 900 })]), /PERMISSION_DENIED/);
  await t.as(U.manager, `select app.fob_ship_set($1,$2)`, [s2, JSON.stringify({ source: 'CG2601440A' })]);
  await t.as(U.admin, `select app.fob_ship_set($1,$2)`, [s2, JSON.stringify({ unit_price: 900 })]);
  const st = await t.as(U.finance, `select * from app.fob_statement($1,$2)`, [org, t.ids.bigS]);
  assert.equal(st.length, 2);
  const b2 = st.find((r) => Number(r.qty) === 60);
  assert.equal(Number(b2.total), 54000); assert.equal(Number(b2.fee), 30000); assert.equal(b2.source, 'CG2601440A'); assert.equal(b2.price_changed, true);
  m = (await t.as(U.finance, `select * from app.fob_money($1) where project_id = $2`, [org, f]))[0];
  assert.equal(Number(m.goods_due), 94000); assert.equal(Number(m.fee_due), 50000);
  // 经营总览的 FOB 销售额跟着改后的价
  const rev = (await t.as(U.admin, `select sum(revenue) r from app.dash_rows($1) where fob_project_id = $2`, [org, f]))[0].r;
  assert.equal(Number(rev), 94000);
  // 指定冲这一张；分的钱要等于收的钱
  await assert.rejects(t.as(U.finance, `select app.fob_receipt($1,$2,$3)`, [org, t.ids.bigS, JSON.stringify({ what: 'fee', amount: 5000, account_id: wave, proof: 'p3.jpg', targets: [{ project_id: f, amount: 4000 }] })]), /加起来/);
  await t.as(U.finance, `select app.fob_receipt($1,$2,$3)`, [org, t.ids.bigS, JSON.stringify({ what: 'fee', amount: 4000, account_id: wave, proof: 'p3.jpg', targets: [{ project_id: f, amount: 4000 }] })]);
  // 销售看不到运费账
  await assert.rejects(t.as(U.hotline, `select * from app.fob_money($1)`, [org]), /PERMISSION_DENIED/);
  // 作废一项运费：只有中方，要写原因
  const fee = (await t.as(U.admin, `select id from app.fob_fees where project_id=$1 and kind='感谢费'`, [f]))[0].id;
  await assert.rejects(t.as(U.finance, `select app.fob_fee_void($1,'x')`, [fee]), /PERMISSION_DENIED/);
  await t.as(U.admin, `select app.fob_fee_void($1,'记重了')`, [fee]);
  m = (await t.as(U.finance, `select * from app.fob_money($1) where project_id = $2`, [org, f]))[0];
  assert.equal(Number(m.fee_total), 40000);
});

test('物流联系人 / 提货方式 / 客户送货员', async () => {
  const t = await setup(); const org = t.ids.org;
  const c = await t.val(U.manager, `select app.logi_contact_save($1,$2)`, [org, JSON.stringify({ company: '杰道', name: 'Kone', phone: '0709641077' })]);
  const f = await t.val(U.hotline, `select app.create_fob($1,$2,'CI','warehouse','XOF',$3)`, [org, t.ids.bigS, JSON.stringify([{ product_id: t.ids.x6516, qty: 10 }])]);
  await t.as(U.manager, `select app.fob_logi_set($1,$2)`, [f, JSON.stringify({ contact_id: c, pickup_way: '叫货车到港口提', steps: { called: true } })]);
  assert.equal((await t.one(`select pickup_way from app.fob_logi where project_id=$1`, [f])).pickup_way, '叫货车到港口提');
  const a = await t.val(U.admin, `select app.courier_save($1,$2)`, [t.ids.bigS, JSON.stringify({ name: 'Moussa', phone: '0101' })]);
  await t.as(U.admin, `select app.courier_save($1,$2)`, [t.ids.bigS, JSON.stringify({ name: 'Ali', phone: '0202', is_default: true })]);
  const cs = await t.as(U.admin, `select id, is_default from app.customer_couriers where customer_id=$1`, [t.ids.bigS]);
  assert.equal(cs.find((x) => x.id === a).is_default, false); assert.equal(cs.filter((x) => x.is_default).length, 1);
});
