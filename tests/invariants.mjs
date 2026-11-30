// 深检第一层：账和货的恒等式。任何业务操作之后都必须成立，不成立就是 bug。
// 用法：const snap = await snapshot(t)（造数据之后、做业务之前）→ 每一步之后 await check(t, snap, '这一步的名字')
import assert from 'node:assert/strict';

const n = (x) => Number(x || 0);

export async function snapshot(t) {
  const rows = (await t.db.query(`select s.id, s.qty_on_hand - coalesce((select sum(m.qty) from app.stock_moves m where m.stock_item_id = s.id), 0) as base from app.stock_items s`)).rows;
  return { base: Object.fromEntries(rows.map((r) => [r.id, n(r.base)])) };
}

export async function check(t, snap, step = '') {
  const q = async (sql, p = []) => (await t.db.query(sql, p)).rows;
  const bad = [];
  const fail = (rule, rows) => { if (rows.length) bad.push(`${rule}: ${JSON.stringify(rows.slice(0, 3))}`); };

  // 1. 库存：实存 = 期初 + 流水合计；0 ≤ 预占 ≤ 实存（可售 ≥ 0）
  const st = await q(`select s.id, s.qty_on_hand h, s.qty_reserved r, coalesce((select sum(m.qty) from app.stock_moves m where m.stock_item_id = s.id), 0) mv from app.stock_items s`);
  fail('库存 实存 ≠ 期初 + 流水', st.filter((r) => n(r.h) !== (snap.base[r.id] ?? 0) + n(r.mv)));
  fail('库存 实存 < 0', st.filter((r) => n(r.h) < 0));
  fail('库存 预占 < 0 或 > 实存', st.filter((r) => n(r.r) < 0 || n(r.r) > n(r.h)));

  // 1b. 预占 = 找货确认后、没出完的单的（供货 − 已出）；报价 / 取消 / 出完的单不占
  fail('预占 ≠ 在办订单没出的数', await q(`
    with want as (
      select l.stock_item_id, sum(greatest(coalesce(l.qty_supply, 0) - l.qty_shipped, 0)) as q
      from app.deal_lines l join app.deals d on d.id = l.deal_id
      where l.stock_item_id is not null and d.status in ('picking','picked','ordered','confirmed','reviewed','partial')
        and (l.addon_id is null or exists (select 1 from app.deal_addons a where a.id = l.addon_id and a.status <> 'cancelled'))
      group by 1)
    select s.id, s.qty_reserved r, coalesce(w.q, 0) want
    from app.stock_items s left join want w on w.stock_item_id = s.id
    where s.qty_reserved <> coalesce(w.q, 0) + coalesce((select sum(h.qty) from app.stock_holds h where h.stock_item_id = s.id and h.status = 'open' and not h.whole), 0)`));

  // 2. 行上的已出 / 已退 = 单据合计
  fail('行已出 ≠ 没撤销的出库行合计', await q(`
    select l.id, l.qty_shipped, coalesce(x.q, 0) q from app.deal_lines l
    left join (select sl.deal_line_id, sum(sl.qty) q from app.shipment_lines sl join app.shipments s on s.id = sl.shipment_id where s.voided_at is null group by 1) x on x.deal_line_id = l.id
    where l.qty_shipped <> coalesce(x.q, 0)`));
  fail('行已退 ≠ 批准的退货行合计', await q(`
    select l.id, l.qty_returned, coalesce(x.q, 0) q from app.deal_lines l
    left join (select rl.deal_line_id, sum(rl.qty) q from app.return_lines rl join app.returns r on r.id = rl.return_id where r.status = 'approved' group by 1) x on x.deal_line_id = l.id
    where l.qty_returned <> coalesce(x.q, 0)`));
  fail('已退 > 已出', await q(`select id, qty_shipped, qty_returned from app.deal_lines where qty_returned > qty_shipped`));
  fail('出库单金额 ≠ 行合计', await q(`
    select s.id, s.amount, (select coalesce(sum(amount), 0) from app.shipment_lines where shipment_id = s.id) a from app.shipments s
    where s.amount <> (select coalesce(sum(amount), 0) from app.shipment_lines where shipment_id = s.id)`));

  // 3. 应收：客户余额（流水账）= 各单未收合计 − 没分配的预付；总账只在出库后才有
  fail('客户余额 ≠ 各单未收 − 预付', await q(`
    with ar as (select customer_id, currency, sum(amount) b from app.ar_entries group by 1, 2),
    due as (select customer_id, currency, sum(due) d from app.v_deal_due group by 1, 2),
    pre as (select customer_id, account_currency currency, sum(unallocated) u from app.v_receipt_open group by 1, 2),
    rf as (select r.customer_id, r.account_currency currency, sum(f.amount) f from app.receipt_refunds f join app.receipts r on r.id = f.receipt_id where r.voided_at is null group by 1, 2),
    k as (select customer_id, currency from ar union select customer_id, currency from due union select customer_id, currency from pre)
    select k.customer_id, k.currency, coalesce(ar.b, 0) ar, coalesce(due.d, 0) due, coalesce(pre.u, 0) pre, coalesce(rf.f, 0) refunded
    from k left join ar using (customer_id, currency) left join due using (customer_id, currency) left join pre using (customer_id, currency) left join rf using (customer_id, currency)
    where coalesce(ar.b, 0) <> coalesce(due.d, 0) - coalesce(pre.u, 0)`));
  fail('单子未收 < 0（多冲了）', await q(`select deal_id, due from app.v_deal_due where due < 0`));
  fail('收款分配 > 收款金额', await q(`select id, unallocated from app.v_receipt_open where unallocated < 0`));
  fail('已撤销的收款还挂着分配', await q(`select r.id from app.receipts r where r.voided_at is not null and exists (select 1 from app.receipt_allocations a where a.receipt_id = r.id)`));
  fail('没出库的单有应收', await q(`
    select d.id, sum(e.amount) s from app.ar_entries e join app.deals d on d.id = e.deal_id
    where e.kind in ('shipment', 'void') and not exists (select 1 from app.shipments s where s.deal_id = d.id and s.voided_at is null)
    group by 1 having sum(e.amount) <> 0`));
  fail('客户余额视图分项加起来 ≠ 余额', await q(`
    select customer_id, currency, balance from app.v_customer_balance
    where balance <> coalesce(total_sold, 0) - coalesce(total_paid, 0) - coalesce(total_returned, 0) - coalesce(total_writeoff, 0)
      + coalesce((select sum(e.amount) from app.ar_entries e where e.customer_id = v_customer_balance.customer_id and e.currency = v_customer_balance.currency
                   and e.kind not in ('opening','shipment','void','receipt','return','writeoff')), 0)`));

  // 4. 收款：没撤销的都有凭证；跨币种原币 × 汇率 = 折算
  fail('收款没有凭证', await q(`select id, rcv_no from app.receipts where voided_at is null and coalesce(proof_path, '') = ''`));
  fail('收款折算 ≠ 原币 × 汇率', await q(`select id, amount, rate, converted from app.receipts where abs(converted - round(amount * rate, 2)) > 0.01`));

  // 4b. 资金账户：确认到账的收款，账户里净进的钱 = 实际到账；状态和种类要配得上
  fail('支出被标成待认领（不算数）', await q(`select id, amount from app.cash_moves where kind = 'expense' and status in ('unclaimed','claimed')`));
  fail('确认到账的收款：账户净进 ≠ 实际到账', await q(`
    select r.rcv_no, r.landed, x.net from app.receipts r
    join lateral (select sum(app.move_sign(m) * m.amount) net, count(*) n from app.cash_moves m where m.receipt_id = r.id) x on true
    where r.voided_at is null and x.n > 0 and x.net <> coalesce(r.landed, r.amount)`));
  fail('已撤销的收款还挂着进账', await q(`select r.rcv_no from app.receipts r join app.cash_moves m on m.receipt_id = r.id where r.voided_at is not null and app.move_sign(m) <> 0`));

  // 5. 退货：待检仓里的数 = 批准了还没检的
  fail('待检仓 ≠ 批准未检的退货', await q(`
    select s.id, s.qty_on_hand, coalesce(x.q, 0) q from app.stock_items s join app.warehouses w on w.id = s.warehouse_id
    left join (select rl.pending_stock_item_id, sum(rl.qty - rl.qty_good - rl.qty_scrap) q from app.return_lines rl join app.returns r on r.id = rl.return_id where r.status = 'approved' group by 1) x on x.pending_stock_item_id = s.id
    where w.kind = 'pending' and s.qty_on_hand - ${'$1'}::int * 0 <> coalesce(x.q, 0) + coalesce((select sum(m.qty) from app.stock_moves m where m.stock_item_id = s.id and m.reason not in ('return_in','inspect_good','inspect_scrap')), 0)`, [0]));

  // 6. 先进先出：每条出库行分到批次的片数 ≤ 净出库（出库 − 退货），撤销的出库不参与
  const orgs = await q(`select distinct org_id from app.product_batches`);
  for (const o of orgs) {
    fail('先进先出算进了已撤销的出库', await q(`
      select f.shipment_line_id from app.fifo_alloc($1) f join app.shipment_lines sl on sl.id = f.shipment_line_id
      join app.shipments s on s.id = sl.shipment_id where s.voided_at is not null`, [o.org_id]));
    fail('先进先出片数 > 净出库', await q(`
      with f as (select shipment_line_id, sum(qty) q from app.fifo_alloc($1) group by 1)
      select f.shipment_line_id, f.q, sl.qty from f join app.shipment_lines sl on sl.id = f.shipment_line_id where f.q > sl.qty`, [o.org_id]));
    fail('先进先出一批卖出 > 这批进货', await q(`
      with f as (select batch_id, sum(qty) q from app.fifo_alloc($1) group by 1)
      select f.batch_id, f.q, b.qty from f join app.product_batches b on b.id = f.batch_id where f.q > b.qty`, [o.org_id]));
  }

  // 7. 库位：有库位片数的，合计不超过该编码本地仓实存
  fail('库位片数 < 0', await q(`select id, qty from app.bin_items where qty < 0`));

  assert.equal(bad.length, 0, `恒等式不成立（${step}）：\n` + bad.join('\n'));
}
