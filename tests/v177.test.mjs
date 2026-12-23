// 0177 凡是钱动了就要有流水 + 退货整条走完
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
const J = JSON.stringify; const N = Number;
const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); return true; });
const mk = async (t) => {
  const row = async (s, p = []) => (await t.db.query(s, p)).rows[0];
  await t.as(U.admin, `select app.ensure_cash_accounts($1)`, [t.ids.org]).catch(() => {});
  const cash = (await row(`select id from app.cash_accounts where org_id = $1 and currency = 'XOF' and active order by kind limit 1`, [t.ids.org]))?.id
    || (await row(`insert into app.cash_accounts (org_id, name, kind, currency) values ($1,'Cash-XOF','cash','XOF') returning id`, [t.ids.org])).id;
  const bal = async () => N((await row(`select coalesce(sum(app.move_sign(m) * m.amount), 0) as b from app.cash_moves m where m.account_id = $1`, [cash])).b);
  const clean = async () => assert.equal((await t.as(U.admin, `select * from app.ledger_check($1)`, [t.ids.org])).length, 0, '总账和单据对得上');
  const owe = async (c) => N((await row(`select coalesce(sum(amount), 0) as b from app.ar_entries where customer_id = $1 and currency = 'XOF'`, [c])).b);
  return { row, cash, bal, clean, owe };
};

test('发工资 = 出流水；加起来不对不让确认；撤回一起作废；没流水的列出来', async () => {
  const t = await setup(); const { row, cash, bal } = await mk(t); const org = t.ids.org;
  await t.db.query(`update app.employees set base_salary = 100000 where org_id = $1`, [org]);
  await t.as(U.admin, `select app.payroll_open($1,'2026-06-01')`, [org]);
  await t.db.query(`update app.payroll set net = 50000 where org_id = $1`, [org]);
  const net = N((await row(`select sum(net) s from app.payroll where org_id = $1`, [org])).s); assert.ok(net > 0);
  await rejects(t.as(U.admin, `select app.payroll_confirm2($1,'2026-06-01',null,false,$2)`, [org, J([{ account_id: cash, amount: net - 5 }])]), /加起来/);
  assert.equal((await row(`select status from app.payroll_months where org_id=$1`, [org])).status, 'draft');
  const b0 = await bal();
  await t.as(U.admin, `select app.payroll_confirm2($1,'2026-06-01',null,false,$2)`, [org, J([{ account_id: cash, amount: net - 10000 }, { account_id: cash, amount: 10000, note: 'Wave' }])]);
  assert.equal(await bal(), b0 - net);
  const mv = await row(`select category, flow_class, ref from app.cash_moves where ref = 'payroll:2026-06' limit 1`);
  assert.deepEqual([mv.category, mv.flow_class], ['人工成本', '运营费用']);
  assert.equal((await t.as(U.admin, `select * from app.cash_gaps($1)`, [org])).length, 0);
  await rejects(t.as(U.admin, `select app.payroll_post($1,'2026-06-01','[]')`, [org]), /已经记过/);
  await t.as(U.admin, `select app.payroll_unconfirm($1,'2026-06-01','算错了')`, [org]);
  assert.equal(await bal(), b0);
  // 老办法确认的（没流水）→ 列在 cash_gaps，补一笔就没了；勾已有流水也行，撤回时老流水还在
  await t.as(U.admin, `select app.payroll_confirm($1,'2026-06-01',null,true)`, [org]);
  const g = await t.as(U.admin, `select * from app.cash_gaps($1)`, [org]); assert.equal(g[0].kind, 'payroll'); assert.equal(N(g[0].amount), net);
  assert.equal((await t.as(U.hotline, `select * from app.cash_gaps($1)`, [org])).length, 0);
  const old = (await row(`insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status, category, ref) values ($1,$2,'expense',$3,current_date,'approved','人工成本','TX9') returning id`, [org, cash, net])).id;
  await t.as(U.admin, `select app.payroll_post($1,'2026-06-01',$2)`, [org, J([{ move_id: old }])]);
  assert.equal((await t.as(U.admin, `select * from app.cash_gaps($1)`, [org])).length, 0);
  await t.as(U.admin, `select app.payroll_unconfirm($1,'2026-06-01','再算')`, [org]);
  assert.deepEqual(await row(`select status, ref from app.cash_moves where id=$1`, [old]), { status: 'approved', ref: 'TX9' });
});

test('收款：没账户不能确认到账；补了账户就有流水；认领带分类', async () => {
  const t = await setup(); const { row, cash } = await mk(t); const org = t.ids.org; const c = t.ids.camaraAbobo;
  const rc = (await row(`insert into app.receipts (org_id, rcv_no, customer_id, received_on, amount, currency, method, account_currency, rate, converted, proof_path, created_by) values ($1,'RCV-X1',$2,current_date,5000,'XOF','cash','XOF',1,5000,'p',$3) returning id`, [org, c, U.finance]).catch((e) => { throw e; })).id;
  await rejects(t.as(U.admin, `select app.verify_receipt($1)`, [rc]), /没写收进哪个账户/);
  assert.equal((await t.as(U.finance, `select * from app.cash_gaps($1)`, [org])).length, 1);
  await t.as(U.admin, `select app.receipt_set_account($1,$2)`, [rc, cash]);
  await t.as(U.admin, `select app.verify_receipt($1)`, [rc]);
  assert.equal(N((await row(`select count(*) n from app.cash_moves where receipt_id = $1 and kind='deposit'`, [rc])).n), 1);
  assert.equal((await t.as(U.finance, `select * from app.cash_gaps($1)`, [org])).length, 0);
  await rejects(t.as(U.admin, `select app.receipt_set_account($1,$2)`, [rc, cash]), /已经有流水/);
  const mv = (await row(`insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status, payer) values ($1,$2,'deposit',700,current_date,'unclaimed','X') returning id`, [org, cash])).id;
  await t.as(U.admin, `select app.claim_deposit($1,$2)`, [mv, c]);
  assert.deepEqual(await row(`select biz_type, flow_class from app.cash_moves where id=$1`, [mv]), { biz_type: '备件', flow_class: '收客户货款' });
});

test('FOB 收款作废：已收减回去、流水撤掉；老收款补账户', async () => {
  const t = await setup(); const { row, cash, bal } = await mk(t); const org = t.ids.org;
  const f = (await row(`insert into app.fob_projects (org_id, fob_no, customer_id, country, control, currency, status) values ($1,'FOB-V1',$2,'CI','warehouse','XOF','in_transit') returning id`, [org, t.ids.bigS])).id;
  const b0 = await bal();
  const p = await t.val(U.finance, `select app.record_fob_payment2($1,$2)`, [f, J({ kind: 'deposit', amount: 9000, account_id: cash, proof: 'x' })]);
  assert.equal(await bal(), b0 + 9000);
  await rejects(t.as(U.finance, `select app.fob_payment_void($1,'x')`, [p]), /PERMISSION/);
  await rejects(t.as(U.admin, `select app.fob_payment_void($1,'')`, [p]), /为什么/);
  await t.as(U.admin, `select app.fob_payment_void($1,'记重了')`, [p]);
  assert.equal(await bal(), b0); assert.equal(N((await row(`select paid from app.v_fob where id=$1`, [f])).paid), 0);
  assert.equal(N((await t.as(U.admin, `select goods_paid from app.fob_money($1)`, [org]))[0].goods_paid), 0);
  assert.equal(N((await row(`select count(*) n from app.v_kingdee_all where kind='fob_pay'`)).n), 0);
  await rejects(t.as(U.admin, `select app.fob_payment_void($1,'x')`, [p]), /作废过/);
  const fe = await t.val(U.finance, `select app.fob_fee_pay($1,$2)`, [f, J({ amount: 300, account_id: cash, proof: 'x' })]);
  await t.as(U.admin, `select app.fob_fee_pay_void($1,'记错')`, [fe]); assert.equal(await bal(), b0);
  const old = (await row(`insert into app.fob_payments (project_id, kind, amount, on_date, method) values ($1,'deposit',400,current_date,'cash') returning id`, [f])).id;
  assert.equal((await t.as(U.admin, `select * from app.cash_gaps($1)`, [org]))[0].kind, 'fob');
  await t.as(U.admin, `select app.fob_payment_set_account($1,$2)`, [old, cash]); assert.equal(await bal(), b0 + 400);
  assert.equal((await t.as(U.admin, `select * from app.cash_gaps($1)`, [org])).length, 0);
});

const sold = async (t, c, qty = 10) => { const d = await t.toConfirmed(c, [{ product_id: t.ids.bg6mCover, qty_req: qty }]); await t.shipAll(d); return { d, l: (await t.lines(d))[0] }; };
const ret = async (t, x, q) => { const r = await t.val(U.hotline, `select app.request_return($1,'quality','坏',$2,null,now(),'r.jpg')`, [x.d, J([{ line_id: x.l.id, qty: q }])]); await t.as(U.hotline, `select app.return_reconciled($1,'ok')`, [r]); return r; };
const pend = async (t, r) => (await t.db.query(`select pending from app.v_open_returns where id = $1`, [r])).rows[0]?.pending;

test('付清了再退：钱退给客户 = 出流水、账平；抵下一单 = 自动用掉', async () => {
  const t = await setup(); const { row, cash, bal, clean, owe } = await mk(t); const c = t.ids.camaraAbobo;
  const x = await sold(t, c); const due = await owe(c);
  await t.as(U.admin, `select app.record_receipt($1,$2,current_date,$3,'XOF','cash','XOF',1,'oldest','[]','p','x')`, [t.ids.org, c, due]);
  const r = await ret(t, x, 2); await t.as(U.admin, `select app.decide_return($1,true,null)`, [r]);
  const amt = N((await row(`select amount from app.returns where id=$1`, [r])).amount);
  assert.equal(N((await row(`select credit_amount a from app.returns where id=$1`, [r])).a), amt);
  assert.equal(await pend(t, r), 'inspect');
  await t.as(U.manager, `select app.inspect_return_line(id,qty,0) from app.return_lines where return_id=$1`, [r]);
  assert.equal(await pend(t, r), 'settle'); await clean();
  await rejects(t.as(U.admin, `select app.return_settle($1,'refund',$2)`, [r, J({ account_id: cash })]), /凭证/);
  await rejects(t.as(U.admin, `select app.return_settle($1,'refund',$2)`, [r, J({ account_id: cash, proof: 'p', amount: amt + 1 })]), /最多/);
  await rejects(t.as(U.finance, `select app.return_settle($1,'refund',$2)`, [r, J({ account_id: cash, proof: 'p' })]), /PERMISSION/);
  const b0 = await bal(); await t.as(U.admin, `select app.return_settle($1,'refund',$2)`, [r, J({ account_id: cash, proof: 'p' })]);
  assert.equal(await bal(), b0 - amt); assert.equal(await owe(c), 0); await clean(); assert.equal(await pend(t, r), undefined);
  await rejects(t.as(U.admin, `select app.return_undo($1,'x')`, [r]), /退给客户/);
  // 抵
  const r2 = await ret(t, x, 1); await t.as(U.admin, `select app.decide_return($1,true,null)`, [r2]);
  await t.as(U.finance, `select app.return_settle($1,'offset')`, [r2]);
  await t.as(U.manager, `select app.inspect_return_line(id,0,qty) from app.return_lines where return_id=$1`, [r2]);
  assert.equal(await pend(t, r2), undefined);
  const y = await sold(t, c, 5); await clean();
  assert.equal(N((await row(`select allocated_amount a from app.v_deal_due where deal_id=$1`, [y.d])).a), amt / 2);
});

test('没付的单退货：直接减欠款，不问钱；确认错了撤回：库存、账、数量全倒回；不认的货要还回去', async () => {
  const t = await setup(); const { row, clean, owe } = await mk(t); const c = t.ids.camaraAbobo;
  const x = await sold(t, c); const o0 = await owe(c);
  const st = async () => N((await row(`select coalesce(sum(s.qty_on_hand),0) q from app.stock_items s join app.warehouses w on w.id=s.warehouse_id where w.kind='pending'`)).q);
  const r = await ret(t, x, 3); const s0 = await st();
  await t.as(U.admin, `select app.decide_return($1,true,null)`, [r]); assert.equal(await st(), s0 + 3); assert.ok(await owe(c) < o0);
  await rejects(t.as(U.admin, `select app.return_undo($1,' ')`, [r]), /为什么/);
  await rejects(t.as(U.manager, `select app.return_undo($1,'x')`, [r]), /PERMISSION/);
  await t.as(U.admin, `select app.return_undo($1,'点错了')`, [r]);
  assert.equal(await st(), s0); assert.equal(await owe(c), o0); assert.equal(N((await t.lines(x.d))[0].qty_returned), 0); assert.equal(await pend(t, r), 'decide'); await clean();
  await t.as(U.admin, `select app.decide_return($1,true,null)`, [r]);                     // 再确认一次照样行
  await t.as(U.manager, `select app.inspect_return_line(id,qty,0) from app.return_lines where return_id=$1`, [r]);
  assert.equal(await pend(t, r), undefined);                                                // 没有多付 → 直接结束
  await rejects(t.as(U.admin, `select app.return_undo($1,'x')`, [r]), /检过/); await clean();
  const r2 = await ret(t, x, 1); await t.as(U.admin, `select app.decide_return($1,false,'是客户自己弄坏的')`, [r2]);
  assert.equal(await pend(t, r2), 'giveback');
  await rejects(t.as(U.hotline, `select app.return_given_back($1,'back','')`, [r2]), /照片/);
  await t.as(U.hotline, `select app.return_given_back($1,'back','p.jpg')`, [r2]); assert.equal(await pend(t, r2), undefined);
});

test('上线前（金蝶）卖的货：按金蝶记录退，先抵欠款、剩的退钱或自动抵下一单', async () => {
  const t = await setup(); const { row, cash, bal, clean, owe } = await mk(t); const c = t.ids.camaraAbobo; const org = t.ids.org;
  const cu = await row(`select code from app.customers where id=$1`, [c]); if (!cu.code) await t.db.query(`update app.customers set code='CI9001' where id=$1`, [c]);
  const code = cu.code || 'CI9001';
  for (const [k, no, d, q, a] of [['out', 'XS1', '2026-10-01', 20, 9000], ['out', 'XS2', '2026-11-01', 10, 5000], ['ret', 'TH1', '2026-11-05', 4, 2000]])
    await t.db.query(`insert into app.kd_lines (org_id, kind, doc_no, d, party_code, party_name, code, wh, qty, amount, currency) values ($1,$2,$3,$4,$5,'x','1002','CI LA Material WH',$6,$7,'XOF')`, [org, k, no, d, code, q, a]);
  const o = await t.as(U.hotline, `select * from app.old_sales($1)`, [c]);
  assert.equal(N(o[0].can_return), 26); assert.equal(N(o[0].price), 500); assert.equal(o[0].last_doc, 'XS2');
  const req = (q) => t.val(U.hotline, `select app.request_old_return($1,'quality','坏',$2,now(),'p')`, [c, J([{ code: '1002', qty: q }])]);
  await rejects(req(27), /最多还能退/);
  const x = await sold(t, c, 4); const o0 = await owe(c);                                    // 现在欠着一单
  const r = await req(10); assert.equal(N((await t.as(U.hotline, `select can_return n from app.old_sales($1)`, [c]))[0].n), 16);
  await t.as(U.hotline, `select app.return_reconciled($1,'ok')`, [r]); await t.as(U.admin, `select app.decide_return($1,true,null)`, [r]);
  assert.equal(await owe(c), o0 - 5000); await clean();
  assert.equal(N((await row(`select due from app.v_deal_due where deal_id=$1`, [x.d])).due), Math.max(0, o0 - 5000));   // 先抵了现在的欠款
  const left = N((await row(`select credit_amount a from app.returns where id=$1`, [r])).a); assert.equal(left, 5000 - Math.min(5000, o0));
  // 撤回 → 全倒回；再确认
  await t.as(U.admin, `select app.return_undo($1,'错')`, [r]); assert.equal(await owe(c), o0); assert.equal(N((await row(`select due from app.v_deal_due where deal_id=$1`, [x.d])).due), o0); await clean();
  await t.as(U.admin, `select app.decide_return($1,true,null)`, [r]); await clean();
  await t.as(U.manager, `select app.inspect_return_line(id,qty,0) from app.return_lines where return_id=$1`, [r]);
  assert.ok(left > 0); assert.equal(await pend(t, r), 'settle');
  const b0 = await bal(); await t.as(U.admin, `select app.return_settle($1,'refund',$2)`, [r, J({ account_id: cash, proof: 'p', amount: 100 })]); assert.equal(await bal(), b0 - 100); await clean();
  const y = await sold(t, c, 1); await clean();                                               // 剩的自动抵新出的货
  const dy = await row(`select due, shipped_amount s from app.v_deal_due where deal_id=$1`, [y.d]); assert.equal(N(dy.due), Math.max(0, N(dy.s) - (left - 100)));
});
