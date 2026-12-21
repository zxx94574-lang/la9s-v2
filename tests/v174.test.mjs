// 0174（Frank 12-21，待改 647）：到货一条链 —— 派单 → 提货 / 垫付 → 送货单 → 收货 → 付运费（自动流水 + 规则）→ 箱单 → 入库 → 手填每片物流成本；FOB 借本地 / 到货先还
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

const ROL = '00000000-0000-0000-0000-0000000000a1';

test('到货：派单 → 提货 → 送货单 → 收货 → 运费 → 箱单 → 入库 → 成本', async () => {
  const t = await setup(); const org = t.ids.org;
  const one = async (sql, p) => (await t.db.query(sql, p)).rows[0];
  const rol = (await one(`insert into app.employees (org_id, short_name, emp_no, sys_role) values ($1,'ROLAND','S902','sales_manager') returning id`, [org])).id;
  await t.db.query(`insert into app.members (user_id, org_id, roles, employee_id) values ($1,$2,'{sales_manager}',$3)`, [ROL, org, rol]);
  await t.db.query(`update app.members set employee_id = $1 where user_id = $2`, [t.ids.picker, U.picker]);
  const rcash = (await one(`insert into app.cash_accounts (org_id, name, kind, currency, is_public, holder_employee_id) values ($1,'R·现金','cash','XOF',true,$2) returning id`, [org, rol])).id;
  const cash = (await one(`insert into app.cash_accounts (org_id, name, kind, currency) values ($1,'Cash-XOF-t','cash','XOF') returning id`, [org])).id;
  // 两张采购单：本地 1500 片；FOB 300 片
  const po1 = (await one(`insert into app.purchase_orders (org_id, po_no, purpose, status, source) values ($1,'PO-L1','local','open','system') returning id`, [org])).id;
  const l1 = (await one(`insert into app.po_lines (po_id, product_id, model, qty, unit_price, currency) values ($1,$2,'BG6M',1000,2,'USD') returning id`, [po1, t.ids.bg6mScreen])).id;
  const l2 = (await one(`insert into app.po_lines (po_id, product_id, model, qty, unit_price, currency) values ($1,$2,'BG6M盖',500,0.5,'USD') returning id`, [po1, t.ids.bg6mCover])).id;
  const fob = (await one(`insert into app.fob_projects (org_id, fob_no, customer_id, country, control, currency, status) values ($1,'FOB-T1',$2,'CI','warehouse','XOF','in_transit') returning id`, [org, t.ids.bigS])).id;
  const po2 = (await one(`insert into app.purchase_orders (org_id, po_no, purpose, status, source, fob_project_id) values ($1,'PO-F1','fob','open','system',$2) returning id`, [org, fob])).id;
  const l3 = (await one(`insert into app.po_lines (po_id, product_id, model, qty, fob_qty, unit_price, currency) values ($1,$2,'X6516',300,300,3,'USD') returning id`, [po2, t.ids.x6516])).id;

  // FOB 货没到，先借 9S 仓 100 片 X6516
  await assert.rejects(t.as(U.manager, `select app.fob_borrow($1,$2)`, [fob, JSON.stringify({ product_id: t.ids.x6516, qty: 100, warehouse: '9S', note: '急' })]), /PERMISSION_DENIED/);
  await assert.rejects(t.as(U.admin, `select app.fob_borrow($1,$2)`, [fob, JSON.stringify({ product_id: t.ids.x6516, qty: 999, warehouse: '9S', note: '急' })]), /只有/);
  await t.as(U.admin, `select app.fob_borrow($1,$2)`, [fob, JSON.stringify({ product_id: t.ids.x6516, qty: 100, warehouse: '9S', note: '客户急要' })]);
  assert.equal((await t.stockOf(t.ids.st9S_x6516)).qty_on_hand, 100);
  assert.equal((await t.stockOf(t.ids.stFOB_x6516)).qty_on_hand, 1100);

  // 1 派单：要选人、要给提货信息
  await assert.rejects(t.as(U.admin, `select app.arrival_create($1,$2)`, [org, JSON.stringify({ picker_emp: rol, pos: [{ po_id: po1 }] })]), /提货信息/);
  await assert.rejects(t.as(U.hotline, `select app.arrival_create($1,$2)`, [org, JSON.stringify({ picker_emp: rol, info: 'x', pos: [{ po_id: po1 }] })]), /PERMISSION_DENIED/);
  const arr = await t.val(U.admin, `select app.arrival_create($1,$2)`, [org, JSON.stringify({ picker_emp: rol, receiver_emp: t.ids.picker, info: 'Bolloré 仓 3 号门，报入仓号 LA9S-1221', pos: [{ po_id: po1, boxes: 6 }, { po_id: po2, boxes: 2 }] })]);
  await assert.rejects(t.as(U.admin, `select app.arrival_create($1,$2)`, [org, JSON.stringify({ picker_emp: rol, info: 'x', pos: [{ po_id: po1 }] })]), /另一张到货单/);
  const lots = await t.as(U.admin, `select l.id, po.po_no, l.boxes_expected, l.pcs_expected from app.arrival_lots l join app.purchase_orders po on po.id = l.po_id where arrival_id=$1 order by sort`, [arr]);
  assert.deepEqual(lots.map((x) => [x.po_no, x.boxes_expected, x.pcs_expected]), [['PO-L1', 6, 1500], ['PO-F1', 2, 300]]);
  assert.deepEqual((await t.as(ROL, `select kind from app.arrival_todo($1)`, [org])).map((x) => x.kind), ['pick']);

  // 2 提货：Roland 填对接人，垫付搬运费 5000（记在他公户上，等核对）
  await assert.rejects(t.as(U.picker, `select app.arrival_pickup($1,$2)`, [arr, JSON.stringify({ contact: 'Ali' })]), /提货人/);
  await t.as(ROL, `select app.arrival_pickup($1,$2)`, [arr, JSON.stringify({ contact: 'Ali', contact_phone: '0700' })]);
  await assert.rejects(t.as(ROL, `select app.arrival_fee_add($1,$2)`, [arr, JSON.stringify({ kind: 'handling', amount: 5000, payer: 'holder' })]), /凭证/);
  const h = (await t.as(ROL, `select app.arrival_fee_add($1,$2) r`, [arr, JSON.stringify({ kind: 'handling', amount: 5000, payer: 'holder', proof: 'p://h', payee: '搬运工' })]))[0].r;
  const hm = await one(`select status, flow_class, category, biz_type, ref, note, account_id from app.cash_moves where id=$1`, [h.move_id]);
  assert.equal(hm.status, 'pending'); assert.equal(hm.flow_class, '采购支出'); assert.equal(hm.category, '本地物流费'); assert.equal(hm.account_id, rcash);
  assert.match(hm.ref, /^arrival:/); assert.match(hm.note, /到货 ARV-CI-\d{4}-0001 · PO-L1 \/ PO-F1 · 到货 · 搬运/);

  // 3 送货单：Yango 货车 15000，到了公司付（应付没付）
  await assert.rejects(t.as(ROL, `select app.arrival_dispatch($1,$2)`, [arr, JSON.stringify({ vehicle: 'Yango 货车', driver_phone: '0701', amount: 15000, shot: 's://y', lots: [{ lot_id: lots[0].id, boxes: 6 }] })]), /每一批/);
  await t.as(ROL, `select app.arrival_dispatch($1,$2)`, [arr, JSON.stringify({ vehicle: 'Yango 货车', driver_phone: '0701', amount: 15000, shot: 's://y', payer: 'company', lots: [{ lot_id: lots[0].id, boxes: 6 }, { lot_id: lots[1].id, boxes: 2 }] })]);
  const yf = await one(`select id, status, move_id from app.arrival_fees where arrival_id=$1 and kind='local'`, [arr]);
  assert.equal(yf.status, 'to_pay'); assert.equal(yf.move_id, null);
  assert.deepEqual((await t.as(U.picker, `select kind from app.arrival_todo($1)`, [org])).map((x) => x.kind), ['recv']);

  // 4 收货：Joseph 每批箱数 + 照片 + 放哪；第二批少一箱 → 箱数对不上进中方待办
  await assert.rejects(t.as(U.picker, `select app.arrival_receive_lot($1,$2)`, [lots[0].id, JSON.stringify({ boxes: 6, bin: 'LR-A' })]), /照片/);
  await t.as(U.picker, `select app.arrival_receive_lot($1,$2)`, [lots[0].id, JSON.stringify({ boxes: 6, photo: 'p://1', bin: 'LR-A' })]);
  assert.equal(await t.val(U.admin, `select status from app.arrivals where id=$1`, [arr]), 'dispatched');
  await t.as(U.picker, `select app.arrival_receive_lot($1,$2)`, [lots[1].id, JSON.stringify({ boxes: 2, photo: 'p://2', bin: 'FOB 区' })]);
  assert.equal(await t.val(U.admin, `select status from app.arrivals where id=$1`, [arr]), 'received');
  assert.ok((await t.as(U.admin, `select kind from app.arrival_todo($1)`, [org])).some((x) => x.kind === 'pay'));

  // 5 付运费：还有应付没付的不能确认；付掉 → 流水按规则带分类
  await assert.rejects(t.as(U.admin, `select app.arrival_fees_done($1,null)`, [arr]), /应付没付/);
  const ym = await t.val(U.admin, `select app.arrival_fee_pay($1,$2)`, [yf.id, JSON.stringify({ account_id: cash, proof: 'p://pay' })]);
  const ymr = await one(`select status, flow_class, category from app.cash_moves where id=$1`, [ym]);
  assert.equal(ymr.status, 'approved'); assert.equal(ymr.category, '本地物流费');
  // 国际物流费：只算第一批的 500,000
  const ir = (await t.as(U.admin, `select app.arrival_fee_add($1,$2) r`, [arr, JSON.stringify({ kind: 'intl', amount: 500000, payer: 'company', account_id: cash, proof: 'p://i', lot_id: lots[0].id })]))[0].r;
  assert.equal((await one(`select category from app.cash_moves where id=$1`, [ir.move_id])).category, '国际物流费');
  await t.as(U.admin, `select app.arrival_fees_done($1,null)`, [arr]);

  // 6 入库：没箱单不行 → 录箱单（只能挑这张单的型号；超了不行）→ 入库
  await assert.rejects(t.as(U.admin, `select app.arrival_stock_in($1,'{}')`, [lots[0].id]), /箱单/);
  const rows = (n0, n1, line, q) => Array.from({ length: n1 - n0 + 1 }, (_, i) => ({ box_no: n0 + i, line_id: line, qty: q }));
  await assert.rejects(t.as(U.admin, `select app.po_boxes_save($1,$2)`, [po1, JSON.stringify({ rows: rows(1, 6, l1, 300) })]), /比采购单多/);
  await assert.rejects(t.as(U.admin, `select app.po_boxes_save($1,$2)`, [po1, JSON.stringify({ rows: rows(1, 2, l3, 100) })]), /不是这张采购单/);
  await t.as(U.admin, `select app.po_boxes_save($1,$2)`, [po1, JSON.stringify({ rows: [...rows(1, 4, l1, 250), ...rows(5, 6, l2, 250)] })]);
  await t.as(U.admin, `select app.po_boxes_save($1,$2)`, [po2, JSON.stringify({ rows: rows(1, 2, l3, 150) })]);
  const la0 = (await t.stockOf(t.ids.stLA_bg6m)).qty_on_hand;
  const rc1 = await t.val(U.admin, `select app.arrival_stock_in($1,$2)`, [lots[0].id, JSON.stringify({ warehouse: 'LA' })]);
  assert.equal((await t.stockOf(t.ids.stLA_bg6m)).qty_on_hand, la0 + 1000);
  assert.equal(await t.val(U.admin, `select greatest(on_hand - binned, 0) from app.v_unbinned where product_id=$1`, [t.ids.bg6mScreen]), 1110);   // 60 + 50 老的 + 1000 新到，都没上架
  const ni = await t.as(U.picker, `select * from app.prod_new_in($1,$2)`, [org, t.ids.bg6mScreen]);
  assert.equal(ni[0].pcs, 1000); assert.equal(ni[0].bin_hint, 'LR-A'); assert.equal(ni[0].boxes.length, 4);

  // FOB 批：入 FOB 仓；借的 100 片先还回 9S；这批分到的运费记到 FOB 项目上（代垫）
  await t.as(U.admin, `select app.arrival_stock_in($1,'{}')`, [lots[1].id]);
  assert.equal((await t.stockOf(t.ids.st9S_x6516)).qty_on_hand, 200);
  assert.equal((await t.stockOf(t.ids.stFOB_x6516)).qty_on_hand, 1100 + 300 - 100);
  const ff = await t.as(U.admin, `select kind, amount from app.fob_fees where project_id=$1 order by kind`, [fob]);
  // 整车 20,000 按片数分：FOB 300 / 1800 → 3,333；国际物流费只算第一批，FOB 没有
  assert.equal(ff.reduce((a, x) => a + Number(x.amount), 0), Math.round(15000 * 300 / 1800) + Math.round(5000 * 300 / 1800));
  assert.equal(await t.val(U.admin, `select status from app.arrivals where id=$1`, [arr]), 'stocked');

  // 7 确认成本：每片总物流成本必填；参考 = (500,000 + 20,000 × 1500/1800) / 1500
  const c = (await t.as(U.admin, `select app.arrival_cost($1) c`, [rc1]))[0].c;
  assert.equal(Number(c.intl), 500000); assert.equal(Number(c.local) + Number(c.handling), Math.round(20000 * 1500 / 1800));
  await assert.rejects(t.as(U.admin, `select app.grn_set_cost2($1,$2)`, [rc1, JSON.stringify({ rate: 600 })]), /每片总物流成本/);
  await t.as(U.admin, `select app.grn_set_cost2($1,$2)`, [rc1, JSON.stringify({ rate: 600, per_piece: 360 })]);
  const fx = await t.as(U.admin, `select product_id, freight_xof from app.product_batches where receipt_id=$1`, [rc1]);
  assert.ok(fx.length === 2 && fx.every((x) => Number(x.freight_xof) === 360));
  const cd = await t.val(U.admin, `select detail from app.po_receipt_costs where receipt_id=$1`, [rc1]);
  assert.equal(Number(cd.per_piece), 360); assert.ok(Number(cd.per_piece_ref) > 340 && Number(cd.per_piece_ref) < 345);

  // 8 规则：改要中方 + 写原因；改了以后新流水用新的，老的不动
  await assert.rejects(t.as(U.finance, `select app.post_rule_set($1,'arr_local',$2,'x')`, [org, JSON.stringify({ biz: '备件', flow: '运营费用', category: '本地物流费' })]), /PERMISSION_DENIED/);
  await assert.rejects(t.as(U.admin, `select app.post_rule_set($1,'arr_local',$2,'')`, [org, JSON.stringify({ biz: '备件', flow: '运营费用', category: '本地物流费' })]), /为什么/);
  await assert.rejects(t.as(U.admin, `select app.post_rule_set($1,'arr_local',$2,'x')`, [org, JSON.stringify({ biz: '备件', flow: '运营费用' })]), /科目/);
  await t.as(U.admin, `select app.post_rule_set($1,'arr_local',$2,'试一下')`, [org, JSON.stringify({ biz: '商企', flow: '运营费用', category: '本地物流费' })]);
  assert.equal((await t.val(U.admin, `select app.post_rule($1,'arr_local')`, [org])).biz, '商企');
  assert.equal((await one(`select biz_type from app.cash_moves where id=$1`, [ym])).biz_type, '备件');
  // 看流水：中方能看；热线看不了；改单笔分类要原因
  const pk = await t.val(U.admin, `select app.move_peek($1)`, [ym]);
  assert.equal(pk.arrival.no.startsWith('ARV-'), true);
  await assert.rejects(t.as(U.hotline, `select app.move_peek($1)`, [ym]), /PERMISSION_DENIED/);
  await assert.rejects(t.as(U.admin, `select app.move_reclass($1,$2)`, [ym, JSON.stringify({ biz: '备件', flow: '采购支出' })]), /为什么/);
  await t.as(U.admin, `select app.move_reclass($1,$2)`, [ym, JSON.stringify({ biz: '回收', flow: '采购支出', reason: '这车拉的是回收的货' })]);
  assert.equal((await one(`select biz_type from app.cash_moves where id=$1`, [ym])).biz_type, '回收');
  // Roland 的垫付核对后才从他欠的钱里减
  await t.as(U.admin, `select app.verify_holder_expense($1,true,$2)`, [h.move_id, JSON.stringify({ biz: '备件', flow: '采购支出', category: '本地物流费' })]);
  assert.equal(Number(await t.val(U.admin, `select app.account_balance($1)`, [rcash])), -5000);
});

test('到货：作废 / 箱数对不上 / 订单分本地 FOB', async () => {
  const t = await setup(); const org = t.ids.org;
  const one = async (sql, p) => (await t.db.query(sql, p)).rows[0];
  const po = (await one(`insert into app.purchase_orders (org_id, po_no, purpose, status, source, boxes) values ($1,'PO-X','local','open','system',3) returning id`, [org])).id;
  const ln = (await one(`insert into app.po_lines (po_id, product_id, model, qty, unit_price, currency) values ($1,$2,'BG6M',300,2,'USD') returning id`, [po, t.ids.bg6mScreen])).id;
  const arr = await t.val(U.admin, `select app.arrival_create($1,$2)`, [org, JSON.stringify({ picker_emp: t.ids.picker, by_phone: true, pos: [{ po_id: po }] })]);
  const lot = await t.val(U.admin, `select id from app.arrival_lots where arrival_id=$1`, [arr]);
  await t.db.query(`update app.members set employee_id = $1 where user_id = $2`, [t.ids.picker, U.picker]);
  await t.as(U.picker, `select app.arrival_pickup($1,'{"contact":"x"}')`, [arr]);
  await t.as(U.picker, `select app.arrival_dispatch($1,$2)`, [arr, JSON.stringify({ vehicle: '自己带回', lots: [{ lot_id: lot, boxes: 3 }] })]);
  await t.as(U.picker, `select app.arrival_receive_lot($1,$2)`, [lot, JSON.stringify({ boxes: 2, photo: 'p', bin: 'X' })]);
  assert.ok((await t.as(U.admin, `select kind from app.arrival_todo($1)`, [org])).some((x) => x.kind === 'diff'));
  await assert.rejects(t.as(U.admin, `select app.arrival_fees_done($1,null)`, [arr]), /原因/);
  await t.as(U.admin, `select app.arrival_fees_done($1,'自己带回，没有车费')`, [arr]);
  await t.as(U.admin, `select app.po_boxes_save($1,$2)`, [po, JSON.stringify({ rows: [1, 2, 3].map((b) => ({ box_no: b, line_id: ln, qty: 100 })) })]);
  await assert.rejects(t.as(U.admin, `select app.arrival_stock_in($1,'{}')`, [lot]), /勾一下/);
  await t.as(U.admin, `select app.arrival_stock_in($1,$2)`, [lot, JSON.stringify({ box_nos: [1, 3] })]);
  assert.equal(await t.val(U.admin, `select qty_received from app.po_lines where id=$1`, [ln]), 200);
  assert.equal(await t.val(U.admin, `select count(*)::int from app.po_boxes where po_id=$1 and status='transit'`, [po]), 1);
  // 作废：有入库的不能作废
  await assert.rejects(t.as(U.admin, `select app.arrival_cancel($1,'x')`, [arr]), /入库/);
  // 订单分本地 / FOB：新列默认 local
  assert.equal(await t.val(U.admin, `select count(*)::int from app.deals where biz_line <> 'local'`), 0);
});
