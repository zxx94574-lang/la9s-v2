// 0153（594）：金蝶切换 —— 原始单据存进来、没有的编码建物料、库存按金蝶覆盖、批次锁汇率 + 运费、期初估价、未收 → 期初欠款；能重复跑；入库单确认成本
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
const J = JSON.stringify;

async function load(t) {
  const org = t.ids.org;
  const code = (await t.one(`select code from app.products where id = $1`, [t.ids.bg6mScreen])).code;
  const po = [
    { doc_no: 'PO-T1', d: '2026-03-05', party_name: '工厂', code, qty: 100, amount: 250, currency: 'USD', biz: '备件业务', extra: { model: 'BG6M', price: 2.5, received: 100, freight: 30 } },
    { doc_no: 'PO-T1', d: '2026-03-05', party_name: '工厂', code: 'NEW001', qty: 200, amount: 200, currency: 'USD', biz: '备件业务', extra: { model: 'ZZ9', name: '174_组合件_ZZ9', cat: '屏幕', price: 1, received: 200, freight: 30 } }];
  const grn = [
    { doc_no: 'GRN-T1', src_no: 'PO-T1', d: '2026-03-20', code, wh: 'CI LA Material WH', qty: 100, amount: 250, currency: 'USD', extra: { price: 2.5 } },
    { doc_no: 'GRN-T1', src_no: 'PO-T1', d: '2026-03-20', code: 'NEW001', wh: 'CI LA Material WH', qty: 200, amount: 200, currency: 'USD', extra: { price: 1 } }];
  const so = [
    { doc_no: 'CISO260401001', d: '2026-04-01', party_code: 'CI0001', party_name: 'CAMARA', code, qty: 10, amount: 50000, currency: 'XOF', extra: { shipped: 10, unpaid: 30000 } },
    { doc_no: 'CISO260401001', d: '2026-04-01', party_code: 'CI0001', party_name: 'CAMARA', code: 'NEW001', qty: 5, amount: 10000, currency: 'XOF', extra: { shipped: 5, unpaid: 30000 } },
    { doc_no: 'CISO260402001', d: '2026-04-02', party_code: 'CI0001', party_name: 'CAMARA', code, qty: 1, amount: 5000, currency: 'XOF', extra: { shipped: 1, unpaid: 0 } },
    { doc_no: 'CISO260403001', d: '2026-04-03', party_code: 'NOPE', party_name: '没有这个客户', code, qty: 1, amount: 5000, currency: 'XOF', extra: { shipped: 1, unpaid: 5000 } }];
  await t.db.query(`update app.customers set code = 'CI0001' where id = $1`, [t.ids.camaraAbobo]);
  for (const [k, rows] of [['po', po], ['grn', grn], ['so', so]]) await t.val(U.admin, `select app.kd_lines_load($1,$2,$3)`, [org, k, J(rows)]);
  const stock = [
    { code, name: 'x', model: 'BG6M', cat: '屏幕', wh: 'CI LA Material WH', qty: 150 },   // 比今年入库的 100 多 50 → 期初估价 50
    { code, wh: 'CI 9S Material WH', qty: 7 },
    { code: 'NEW001', name: '174_组合件_ZZ9', model: 'ZZ9', cat: '屏幕', wh: 'CI LA Material WH', qty: 120 },
    { code: 'NEW002', name: '没进过货的', model: 'YY1', cat: '电池', wh: 'CI LA  FOB Material WH', qty: 9 }];
  await t.val(U.admin, `select app.kd_stock_load($1,$2,$3)`, [org, '2026-12-09', J(stock)]);
  return { org, code };
}

test('金蝶切换：建物料 → 采购单带进价 → 批次 → 对齐库存 / 汇率 / 运费 / 期初估价 / 期初欠款；再跑一次不变', async () => {
  const t = await setup(); const { org, code } = await load(t);
  assert.equal(await t.val(U.admin, `select app.kd_new_products($1)`, [org]), 2);
  const np = await t.one(`select p.model, p.kingdee_name, c.name cat from app.products p join app.categories c on c.id = p.category_id where p.code = 'NEW001'`);
  assert.equal(np.model, 'ZZ9'); assert.equal(np.kingdee_name, '174_组合件_ZZ9');
  await t.val(U.admin, `select app.import_purchase_orders($1,$2)`, [org, J([
    { po_no: 'PO-T1', supplier: '工厂', ordered_on: '2026-03-05', code, model: 'BG6M', qty: 100, qty_received: 100, unit_price: 2.5, currency: 'USD' },
    { po_no: 'PO-T1', supplier: '工厂', ordered_on: '2026-03-05', code: 'NEW001', model: 'ZZ9', qty: 200, qty_received: 200, unit_price: 1, currency: 'USD' }])]);
  assert.equal(Number((await t.one(`select l.unit_price from app.po_lines l join app.products p on p.id = l.product_id where p.code = 'NEW001'`)).unit_price), 1);
  await t.val(U.admin, `select app.import_product_batches($1,$2)`, [org, J([
    { code, po_no: 'PO-T1', ordered_on: '2026-03-20', qty: 100, unit_price: 2.5, currency: 'USD', source: 'kingdee' },
    { code: 'NEW001', po_no: 'PO-T1', ordered_on: '2026-03-20', qty: 200, unit_price: 1, currency: 'USD', source: 'kingdee' }])]);
  const before = Number((await t.one(`select sum(qty_on_hand) q from app.stock_items`)).q);
  const r = await t.val(U.admin, `select app.kd_apply($1)`, [org]);
  assert.equal(Number(r.stock_total), 286, '库存 = 金蝶文件合计（别的编码归零）'); assert.equal(Number(r.file_total), 286);
  assert.equal(Number(r.stock_by_wh.LA), 270); assert.equal(Number(r.stock_by_wh['9S']), 7); assert.equal(Number(r.stock_by_wh.FOB), 9);
  const mv = Number((await t.one(`select coalesce(sum(qty), 0) q from app.stock_moves where reason = 'opening' and ref_type = 'kingdee'`)).q);
  assert.equal(mv, 286 - before, '改了多少都记在库存流水里');
  const b = await t.one(`select pay_rate, freight_xof from app.product_batches where po_no = 'PO-T1' and product_id = $1`, [t.ids.bg6mScreen]);
  assert.equal(Number(b.pay_rate), 575, '3 月入库 → 锁 3 月汇率'); assert.equal(Number(b.freight_xof), Math.round((30 / 300) * 575), '预估物流费 ÷ 整单片数 × 汇率');
  const est = await t.one(`select qty, unit_price, pay_rate, ordered_on::text d from app.product_batches where po_no = '期初估价' and product_id = $1`, [t.ids.bg6mScreen]);
  assert.equal(est.qty, 57, '在库 157 − 今年入库 100'); assert.equal(Number(est.unit_price), 2.5); assert.equal(est.d, '2025-12-31');
  assert.equal(r.no_cost_codes, 1, 'NEW002 今年没进过货 → 没有成本'); assert.equal(Number(r.no_cost_qty), 9);
  assert.equal(r.opening_n, 1); assert.equal(Number(r.opening_total), 30000); assert.equal(r.no_customer.length, 1);
  assert.equal(await t.balance(t.ids.camaraAbobo), 30000);
  const od = await t.one(`select kind, opened_on::text d from app.deals where biz_no = 'CISO260401001'`);
  assert.equal(od.kind, 'opening'); assert.equal(od.d, '2026-04-01');
  const r2 = await t.val(U.admin, `select app.kd_apply($1)`, [org]);
  assert.equal(r2.stock_rows_changed, 0); assert.equal(r2.rates_locked, 0); assert.equal(r2.new_products, 0); assert.equal(r2.opening_n, 1);
  assert.equal(await t.balance(t.ids.camaraAbobo), 30000, '再跑一次不重复记欠款');
  assert.equal(Number((await t.one(`select count(*) n from app.product_batches where po_no = '期初估价'`)).n), 1);
  // 手改过的汇率 / 运费，再导一次批次不冲掉
  await t.db.query(`update app.product_batches set pay_rate = 600, freight_xof = 99 where po_no = 'PO-T1' and product_id = $1`, [t.ids.bg6mScreen]);
  await t.val(U.admin, `select app.import_product_batches($1,$2)`, [org, J([{ code, po_no: 'PO-T1', ordered_on: '2026-03-20', qty: 100, unit_price: 2.5, currency: 'USD', source: 'kingdee' }])]);
  const b2 = await t.one(`select pay_rate, freight_xof from app.product_batches where po_no = 'PO-T1' and product_id = $1`, [t.ids.bg6mScreen]);
  assert.equal(Number(b2.pay_rate), 600); assert.equal(Number(b2.freight_xof), 99);
  await assert.rejects(t.as(U.manager, `select app.kd_apply($1)`, [org]), /FORBIDDEN|权限|PERMISSION/i);
});

test('清掉模拟单据：订单 / 出库 / 收款 / 总账都没了，金蝶期初欠款留着，物料客户不动；口令不对不执行', async () => {
  const t = await setup(); const { org } = await load(t);
  const d = await t.toConfirmed(t.ids.camaraAbobo, [{ product_id: t.ids.bg6mCover, qty_req: 10 }]); await t.shipAll(d);
  const d2 = await t.val(U.hotline, `select app.create_quote($1,$2,'XOF',$3)`, [org, t.ids.camaraAbobo, J([{ product_id: t.ids.bg6mCover, qty_req: 5 }])]);
  await t.val(U.finance, `select app.record_receipt2($1,$2)`, [org, J({ customer_id: t.ids.camaraAbobo, received_on: new Date().toISOString().slice(0, 10), currency: 'XOF', method: 'cash', mode: 'fifo', amount: 1000, proof: 'proof://x.jpg' })]).catch(() => {});
  await t.val(U.admin, `select app.kd_new_products($1)`, [org]); await t.val(U.admin, `select app.kd_apply($1)`, [org]);
  const prods = Number((await t.one(`select count(*) n from app.products`)).n);
  await assert.rejects(t.as(U.admin, `select app.kd_cutover_wipe($1,'好')`, [org]), /清掉模拟单据/);
  const pv = await t.val(U.admin, `select app.kd_cutover_preview($1)`, [org]);
  assert.equal(pv.wipe.deals, 2);
  const w = await t.val(U.admin, `select app.kd_cutover_wipe($1,'清掉模拟单据')`, [org]);
  assert.equal(w.deals, 2); assert.ok(d2);
  assert.equal(Number((await t.one(`select count(*) n from app.deals where kind <> 'opening'`)).n), 0);
  assert.equal(Number((await t.one(`select count(*) n from app.shipments`)).n), 0);
  assert.equal(Number((await t.one(`select count(*) n from app.receipts`)).n), 0);
  assert.equal(Number((await t.one(`select coalesce(sum(qty_reserved), 0) n from app.stock_items`)).n), 0);
  assert.equal(await t.balance(t.ids.camaraAbobo), 30000, '只剩金蝶期初欠款');
  assert.equal(Number((await t.one(`select count(*) n from app.products`)).n), prods);
  assert.equal((await t.val(U.admin, `select app.kd_cutover_preview($1)`, [org])).wipe.deals, 0);
});

test('入库单确认成本：运费平摊到每片，可逐行改；每个型号记一批；只有中方', async () => {
  const t = await setup(); const org = t.ids.org;
  const code = (await t.one(`select code from app.products where id = $1`, [t.ids.bg6mScreen])).code;
  await t.val(U.admin, `select app.import_purchase_orders($1,$2)`, [org, J([{ po_no: 'PO-C1', supplier: '工厂', ordered_on: '2026-12-01', code, model: 'BG6M', qty: 100, unit_price: 2, currency: 'USD' }])]);
  const po = await t.one(`select p.id, l.id line from app.purchase_orders p join app.po_lines l on l.po_id = p.id where p.po_no = 'PO-C1'`);
  const g = await t.val(U.manager, `select app.receive_po_split($1,$2,$3)`, [po.id, J([{ line_id: po.line, local_qty: 40, fob_qty: 0, warehouse: 'LA' }]), 'proof://box.jpg']);
  assert.equal(await t.val(U.admin, `select app.grn_cost_todo($1)`, [org]), 1);
  const lines = await t.as(U.admin, `select * from app.grn_cost_lines($1)`, [g]);
  assert.equal(lines.length, 1); assert.equal(lines[0].qty, 40); assert.equal(Number(lines[0].unit_price), 2);
  assert.equal((await t.as(U.manager, `select * from app.grn_cost_lines($1)`, [g])).length, 0, '主管看不到进价');
  await assert.rejects(t.as(U.manager, `select app.grn_set_cost($1,$2)`, [g, J({ rate: 620, lines: [] })]));
  await assert.rejects(t.as(U.admin, `select app.grn_set_cost($1,$2)`, [g, J({ lines: [] })]), /汇率/);
  const r = await t.val(U.admin, `select app.grn_set_cost($1,$2)`, [g, J({ rate: 620, freight_total: 10, freight_cur: 'USD', lines: [{ line_id: po.line, unit_price: 2, freight_xof: 155 }] })]);
  assert.equal(r.pcs, 40); assert.equal(Number(r.freight_xof), 6200); assert.equal(Number(r.cost_xof), 40 * (2 * 620 + 155));
  const b = await t.one(`select qty, unit_price, pay_rate, freight_xof, po_no from app.product_batches where receipt_id = $1`, [g]);
  assert.equal(b.qty, 40); assert.equal(Number(b.pay_rate), 620); assert.equal(Number(b.freight_xof), 155); assert.equal(b.po_no, 'PO-C1');
  await t.val(U.admin, `select app.grn_set_cost($1,$2)`, [g, J({ rate: 630, lines: [{ line_id: po.line, unit_price: 2.1, freight_xof: 200 }] })]);
  assert.equal(Number((await t.one(`select count(*) n from app.product_batches where receipt_id = $1`, [g])).n), 1, '改成本不多记一批');
  assert.equal(await t.val(U.admin, `select app.grn_cost_todo($1)`, [org]), 0);
});

test('kd_apply2：人民币计价的订单欠款按人民币记；单价里多加的固定数减掉，再跑一次不重复减；进价差异清单', async () => {
  const t = await setup(); const { org, code } = await load(t);
  await t.db.query(`update app.kd_lines set currency = 'CNY' where doc_no = 'CISO260401001'`);
  await t.val(U.admin, `select app.kd_new_products($1)`, [org]);
  await t.val(U.admin, `select app.import_product_batches($1,$2)`, [org, J([
    { code, po_no: 'PO-T1', ordered_on: '2026-03-20', qty: 100, unit_price: 2.5, currency: 'USD', source: 'kingdee' },
    { code, po_no: 'PO-ODD', ordered_on: '2026-01-12', qty: 30, unit_price: 46025.95, currency: 'USD', source: 'kingdee' },
    { code: 'NEW001', po_no: 'PO-ODD', ordered_on: '2026-01-12', qty: 10, unit_price: 46023.05, currency: 'USD', source: 'kingdee' }])]);
  await t.val(U.admin, `select app.set_org_setting($1,'kd_price_fix',$2)`, [org, J([{ po: 'PO-ODD', minus: 46023.05 }])]);
  const r = await t.val(U.admin, `select app.kd_apply2($1)`, [org]);
  assert.equal(r.cny_orders, 1); assert.equal(Number(r.opening_by_cur.CNY), 30000); assert.equal(r.price_fixed, 3, '两批 + 跟着抄了价的期初估价一批');
  assert.equal(await t.balance(t.ids.camaraAbobo, 'CNY'), 30000); assert.equal(await t.balance(t.ids.camaraAbobo, 'XOF'), 0);
  const b = await t.one(`select unit_price, note from app.product_batches where po_no = 'PO-ODD' and product_id = $1`, [t.ids.bg6mScreen]);
  assert.equal(Number(b.unit_price), 2.9); assert.match(b.note, /进价已校正/);
  const r2 = await t.val(U.admin, `select app.kd_apply2($1)`, [org]);
  assert.equal(r2.price_fixed, 0); assert.equal(await t.balance(t.ids.camaraAbobo, 'CNY'), 30000);
  assert.equal(Number((await t.one(`select unit_price from app.product_batches where po_no = 'PO-ODD' and product_id = $1`, [t.ids.bg6mScreen])).unit_price), 2.9);
  await t.val(U.admin, `select app.import_product_batches($1,$2)`, [org, J([{ code, po_no: 'PO-BIG', ordered_on: '2026-08-21', qty: 5, unit_price: 19, currency: 'USD', source: 'kingdee' }])]);
  const o = await t.as(U.admin, `select * from app.kd_price_outliers($1)`, [org]);
  assert.equal(o.length, 1); assert.equal(o[0].code, code); assert.equal(Number(o[0].hi), 19); assert.equal(Number(o[0].lo), 2.5);
  assert.equal((await t.as(U.manager, `select * from app.kd_price_outliers($1)`, [org])).length, 0);
});

test('0157：按进价认人民币订单；历史单据带币种；卖价低于进价；每月汇率能改；备货销量接金蝶出库', async () => {
  const t = await setup(); const { org, code } = await load(t);
  await t.val(U.admin, `select app.kd_new_products($1)`, [org]);
  await t.val(U.admin, `select app.import_product_batches($1,$2)`, [org, J([
    { code, po_no: 'PO-T1', ordered_on: '2026-03-20', qty: 100, unit_price: 2.5, currency: 'USD', source: 'kingdee' }])]);
  // 一张单价 30（人民币）的单：比最低美元进价 2.5 × 100 低 → 认成人民币；1,000 西法的那张比进价（2.5 × 575 = 1,437）低 → 肯定亏
  await t.val(U.admin, `select app.kd_lines_add($1,'so',$2)`, [org, J([
    { doc_no: 'CISO260501001', d: '2026-05-01', party_code: 'CI0001', party_name: 'FOB CAMARA', code, qty: 100, amount: 3000, currency: 'XOF', extra: { price: 30, unpaid: 3000 } },
    { doc_no: 'CISO260502001', d: '2026-05-02', party_code: 'CI0001', party_name: 'CAMARA', code, qty: 10, amount: 10000, currency: 'XOF', extra: { price: 1000, unpaid: 0 } }])]);
  const r = await t.val(U.admin, `select app.kd_apply3($1)`, [org]);
  assert.equal(r.cny_lines_marked, 1); assert.equal(Number(r.opening_by_cur.CNY), 3000);
  const docs = await t.as(U.admin, `select doc_no, currency from app.kd_docs2($1,'so')`, [org]);
  assert.equal(docs.find((x) => x.doc_no === 'CISO260501001').currency, 'CNY'); assert.equal(docs.find((x) => x.doc_no === 'CISO260502001').currency, 'XOF');
  const loss = await t.as(U.admin, `select * from app.kd_loss_lines($1)`, [org]);
  const l2 = loss.find((x) => x.doc_no === 'CISO260502001'); assert.ok(l2?.sure); assert.equal(Number(l2.price_xof), 1000);
  assert.ok(!loss.find((x) => x.doc_no === 'CISO260501001'), '30 人民币 ≈ 2,489 西法，比 FOB 进价 1,437 高，不算亏');
  assert.equal((await t.as(U.manager, `select * from app.kd_loss_lines($1)`, [org])).length, 0);
  // 汇率
  const b0 = await t.one(`select pay_rate, freight_xof from app.product_batches where po_no = 'PO-T1' and product_id = $1`, [t.ids.bg6mScreen]);
  assert.equal(Number(b0.pay_rate), 575);
  await assert.rejects(t.as(U.manager, `select app.usd_rate_set($1,'2026-03',580,false)`, [org]));
  await assert.rejects(t.as(U.admin, `select app.usd_rate_set($1,'2026-03',58,false)`, [org]), /不像/);
  const s1 = await t.val(U.admin, `select app.usd_rate_set($1,'2026-03',580,false)`, [org]); assert.equal(s1.batches, 0);
  assert.equal(Number((await t.one(`select pay_rate from app.product_batches where po_no = 'PO-T1' and product_id = $1`, [t.ids.bg6mScreen])).pay_rate), 575, '只改以后的');
  await t.val(U.admin, `select app.usd_rate_set($1,'2026-03',575,false)`, [org]);
  const s2 = await t.val(U.admin, `select app.usd_rate_set($1,'2026-03',600,true)`, [org]); assert.ok(s2.batches >= 1);
  const b1 = await t.one(`select pay_rate, freight_xof from app.product_batches where po_no = 'PO-T1' and product_id = $1`, [t.ids.bg6mScreen]);
  assert.equal(Number(b1.pay_rate), 600); if (b0.freight_xof != null) assert.equal(Number(b1.freight_xof), Math.round(Number(b0.freight_xof) * 600 / 575));
  assert.equal(Number((await t.as(U.admin, `select rate from app.usd_rate_table($1) where month = '2026-03'`, [org]))[0].rate), 600);
  // 备货销量
  await t.val(U.admin, `select app.kd_lines_add($1,'out',$2)`, [org, J([
    { doc_no: 'OUT-1', d: new Date(Date.now() - 5 * 864e5).toISOString().slice(0, 10), code, wh: 'CI LA Material WH', qty: 12 },
    { doc_no: 'OUT-2', d: new Date(Date.now() - 50 * 864e5).toISOString().slice(0, 10), code, wh: 'CI LA Material WH', qty: 20 },
    { doc_no: 'OUT-3', d: new Date(Date.now() - 5 * 864e5).toISOString().slice(0, 10), code, wh: 'CI LA  FOB Material WH', qty: 999 }])]);
  const rp = await t.one(`select sold_30, sold_90 from app.v_replenish where product_id = $1`, [t.ids.bg6mScreen]);
  assert.equal(Number(rp.sold_30), 12); assert.equal(Number(rp.sold_90), 32);
});
