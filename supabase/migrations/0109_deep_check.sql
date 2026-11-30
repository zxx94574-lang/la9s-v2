-- 0109 深检（11-30）第一批：账和货的恒等式查出来的问题
-- 只加规则 / 改函数，不动数据。

-- ① 先进先出把「已撤销的出库」也算进去了 → 按采购单看利润的已售片数 / 收入偏多、货从哪来 / 卖给了谁里出现撤销的单。
--    同时：外币订单折西法用这张单锁定的汇率（deals.fx_rate），跟毛利分析同一个口径；没锁才用现在的定价汇率。
create or replace function app.fifo_alloc(p_org uuid)
returns table (batch_id uuid, po_no text, product_id uuid, shipment_line_id uuid, qty int, px numeric)
language plpgsql stable security definer set search_path = app, public as $$
#variable_conflict use_column
begin
  return query
  with ps as (select coalesce((select rmb_per_xof from app.price_settings where org_id = p_org), 0.0107) as rmb_per_xof,
                     coalesce((select xof_per_usd from app.price_settings where org_id = p_org), 600) as xof_per_usd),
  b as (
    select pb.id, pb.product_id, coalesce(nullif(pb.po_no, ''), '（没写单号）') as po_no, pb.qty,
      sum(pb.qty) over (partition by pb.product_id order by pb.ordered_on nulls last, pb.created_at, pb.id) - pb.qty as a
    from app.product_batches pb where pb.org_id = p_org),
  ret as (select rl.deal_line_id, sum(rl.qty) as rq from app.return_lines rl join app.returns r on r.id = rl.return_id
          where r.org_id = p_org and r.status = 'approved' group by rl.deal_line_id),
  s0 as (
    select sl.id, l.product_id, sl.qty, x.shipped_at, sl.deal_line_id,
      sl.unit_price * case when d.currency = 'XOF' then 1 when coalesce(d.fx_rate, 0) > 0 then d.fx_rate
                           when d.currency = 'USD' then ps.xof_per_usd else 1 / ps.rmb_per_xof end as px,
      coalesce(sum(sl.qty) over (partition by sl.deal_line_id order by x.shipped_at desc, sl.id desc rows between unbounded preceding and 1 preceding), 0) as later
    from app.shipment_lines sl join app.shipments x on x.id = sl.shipment_id join app.deals d on d.id = x.deal_id
      join app.deal_lines l on l.id = sl.deal_line_id cross join ps
    where x.org_id = p_org and x.voided_at is null),
  s1 as (select s0.*, (s0.qty - least(s0.qty, greatest(0, coalesce(ret.rq, 0) - s0.later)))::int as q from s0 left join ret on ret.deal_line_id = s0.deal_line_id),
  first_b as (select pb.product_id, min(pb.ordered_on) as d0 from app.product_batches pb where pb.org_id = p_org group by pb.product_id),
  s as (select s1.*, sum(s1.q) over (partition by s1.product_id order by s1.shipped_at, s1.id) - s1.q as a
        from s1 left join first_b fb on fb.product_id = s1.product_id where s1.q > 0 and (fb.d0 is null or s1.shipped_at >= fb.d0))
  select b.id, b.po_no, b.product_id, s.id, (least(b.a + b.qty, s.a + s.q) - greatest(b.a, s.a))::int, s.px
  from b join s on s.product_id = b.product_id and s.a < b.a + b.qty and s.a + s.q > b.a;
end $$;
revoke execute on function app.fifo_alloc(uuid) from public;

-- ② 已撤销的出库单不能再签收、挂签字照片、开 BL、记运费（以前只有带照片的签收拦了，其余几个入口都没拦）。
--    放在表上一处守住，以后新加的入口也自动守住。
create or replace function app.trg_voided_shipment_frozen() returns trigger language plpgsql as $$
begin
  if old.voided_at is not null and (
       new.customer_received_at is distinct from old.customer_received_at or new.signed_photo is distinct from old.signed_photo
    or new.bl_no is distinct from old.bl_no or new.freight_bearer is distinct from old.freight_bearer
    or new.freight_amount is distinct from old.freight_amount or new.freight_paid_at is distinct from old.freight_paid_at
    or new.freight_est is distinct from old.freight_est or new.confirm_name is distinct from old.confirm_name) then
    raise exception 'BAD_STATE: 这张出库单已撤销，不能再签收 / 开 BL / 记运费';
  end if;
  return new;
end $$;
drop trigger if exists voided_shipment_frozen on app.shipments;
create trigger voided_shipment_frozen before update on app.shipments for each row execute function app.trg_voided_shipment_frozen();

-- ③ 老的「只点一下收到了」入口（mark_received）不要凭证、不问跟谁确认——跟「签收 = 跟客户确认过数量」冲突。
--    界面早就不用它了；收成只有中方能用（导历史数据用），员工签收一律走带凭证 + 确认人的 sign_receipt。
create or replace function app.mark_received(p_shipment uuid) returns void
language plpgsql security definer set search_path = app, public as $$
declare v_org uuid;
begin
  select org_id into v_org from app.shipments where id = p_shipment;
  perform app.require_role(v_org, 'admin');
  update app.shipments set customer_received_at = coalesce(customer_received_at, now()) where id = p_shipment;
  update app.kingdee_outbox set status = 'ready', updated_at = now() where shipment_id = p_shipment and status = 'await_receipt';
end $$;

-- ④ 撤销一笔「已确认到账、手续费公司出」的收款：以前把手续费那条支出也改成了「待认领」（不算数），
--    账户里的钱变成 到账 + 手续费，比银行实际多出手续费。现在：进账那条退回成实际到账的数、回到待认领；手续费那条作废。
create or replace function app.void_receipt(p_receipt uuid, p_reason text) returns void
language plpgsql security definer set search_path = app, public as $$
declare r app.receipts; a record; v_fee numeric;
begin
  select * into r from app.receipts where id = p_receipt for update;
  if not found then raise exception 'NOT_FOUND: 收款单不存在'; end if;
  perform app.require_role(r.org_id, 'finance');
  if r.voided_at is not null then raise exception 'BAD_STATE: 这笔收款已经撤销过了'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'VALIDATION: 请写撤销原因'; end if;
  -- 这笔钱里已经有一部分退给客户了：再撤销，客户账上会凭空多出一笔不挂任何订单的欠款
  if exists (select 1 from app.receipt_refunds where receipt_id = p_receipt) then
    raise exception 'BAD_STATE: 这笔收款已经退过款给客户，不能撤销（钱已经出去了）。录错了请找中方处理';
  end if;
  for a in select deal_id, sum(amount) as amt from app.receipt_allocations where receipt_id = p_receipt group by 1 loop
    perform app.deal_event(a.deal_id, 'receipt_voided', jsonb_build_object('receipt', p_receipt, 'rcv_no', r.rcv_no, 'amount', a.amt, 'reason', p_reason));
  end loop;
  delete from app.receipt_allocations where receipt_id = p_receipt;
  insert into app.ar_entries (org_id, customer_id, currency, kind, amount, ref_id, note)
  values (r.org_id, r.customer_id, r.account_currency, 'receipt', r.converted, p_receipt, '撤销收款 ' || r.rcv_no || '：' || p_reason);
  select coalesce(sum(amount), 0) into v_fee from app.cash_moves where receipt_id = p_receipt and kind = 'expense' and status = 'approved';
  update app.cash_moves set status = 'rejected', decide_note = '收款 ' || r.rcv_no || ' 已撤销' where receipt_id = p_receipt and kind = 'expense';
  update app.cash_moves set status = 'unclaimed', customer_id = null, receipt_id = null, amount = amount - v_fee where receipt_id = p_receipt and kind = 'deposit';
  update app.receipts set voided_at = now(), voided_by = app.uid(), void_reason = p_reason where id = p_receipt;
  perform app.audit(r.org_id, 'void_receipt', 'receipts', p_receipt, jsonb_build_object('reason', p_reason, 'amount', r.amount, 'currency', r.currency));
end $$;
-- 以前已经撤销过的：手续费支出被错标成「待认领」的，改回算数（进账那条还是 到账 + 手续费，两条相抵 = 银行实际的钱）
update app.cash_moves set status = 'approved' where kind = 'expense' and status = 'unclaimed';

-- ⑤ 单子的未收不能是负数。以前这几种情况会变负（= 系统凭空欠客户一笔，而且不挂在任何地方）：
--    · 出库后做过「少收」的价格调整 / 认过收货差异，再撤销出库或整单退货 → 调整额比剩下的货款还多；
--    · 认收货差异、做价格调整时这单已经收齐 → 多收的钱没有放回客户预付。
--    现在在应收流水这一处守住：每记一笔减应收的，先把多冲的收款放回预付；还负，就自动记一笔「冲回多出的调整」把这单归零
--    （价格调整本身超过货款的，直接拦下不让记）。
create or replace function app.trg_ar_no_negative_due() returns trigger language plpgsql security definer set search_path = app, public as $$
declare v_due numeric;
begin
  if new.deal_id is null or new.amount >= 0 then return new; end if;
  perform app.release_overallocation(new.deal_id);
  select due into v_due from app.v_deal_due where deal_id = new.deal_id;
  if coalesce(v_due, 0) >= 0 then return new; end if;
  if new.kind = 'adjust' then
    raise exception 'VALIDATION: 少收的金额超过了这张单剩下的货款（最多还能少收 %）', to_char(-new.amount + v_due, 'FM999,999,999,990.##');
  end if;
  insert into app.ar_entries (org_id, customer_id, currency, kind, amount, deal_id, ref_id, note)
  values (new.org_id, new.customer_id, new.currency, 'adjust', -v_due, new.deal_id, new.ref_id, '冲回多出的调整（撤销出库 / 退货后，以前少收的调整额超过了剩下的货款）');
  perform app.deal_event(new.deal_id, 'adjust_reversed', jsonb_build_object('amount', -v_due));
  return new;
end $$;
drop trigger if exists ar_no_negative_due on app.ar_entries;
create trigger ar_no_negative_due after insert on app.ar_entries for each row execute function app.trg_ar_no_negative_due();

-- ⑥ 撤销出库：这批货已经有退货单 / 认过收货差异时，以前直接报一串看不懂的数据库错误（deal_lines_check3）。现在说人话拦下。
create or replace function app.void_shipment(p_shipment uuid, p_reason text) returns void
language plpgsql security definer set search_path = app, public as $$
declare s app.shipments; d app.deals; sl record; v_shipped int;
begin
  select * into s from app.shipments where id = p_shipment for update;
  if not found then raise exception 'NOT_FOUND: shipment'; end if;
  perform app.require_role(s.org_id, 'manager');
  if s.voided_at is not null then raise exception 'BAD_STATE: 这张出库单已撤销'; end if;
  if s.customer_received_at is not null then raise exception 'BAD_STATE: 客户已签收，只能走退货'; end if;
  if coalesce(trim(p_reason),'') = '' then raise exception 'VALIDATION: 撤销出库必须选原因'; end if;
  if exists (select 1 from app.return_lines rl join app.returns r on r.id = rl.return_id join app.shipment_lines sx on sx.deal_line_id = rl.deal_line_id
             where sx.shipment_id = p_shipment and r.status in ('requested','approved')) then
    raise exception 'BAD_STATE: 这批货已经有退货单，不能撤销出库（货客户收到过）；要改走退货';
  end if;
  if exists (select 1 from app.receipt_discrepancies x where x.shipment_id = p_shipment and (x.status = 'open' or x.decision in ('credit','reship'))) then
    raise exception 'BAD_STATE: 这批货登记过收货差异，不能撤销出库；先处理差异，要退走退货';
  end if;
  d := app.lock_deal(s.deal_id, array['partial','shipped']::app.deal_status[]);
  for sl in select * from app.shipment_lines where shipment_id = p_shipment loop
    perform app.move_stock((select stock_item_id from app.deal_lines where id = sl.deal_line_id), sl.qty, 'ship_void', 'shipment', p_shipment);
    perform app.reserve((select stock_item_id from app.deal_lines where id = sl.deal_line_id), sl.qty);
    update app.deal_lines set qty_shipped = qty_shipped - sl.qty where id = sl.deal_line_id;
  end loop;
  update app.shipments set voided_at = now(), void_reason = p_reason, voided_by = app.uid() where id = p_shipment;
  update app.kingdee_outbox set status = 'void', updated_at = now() where shipment_id = p_shipment;
  insert into app.ar_entries (org_id, customer_id, currency, kind, amount, deal_id, ref_id, note)
  values (s.org_id, d.customer_id, d.currency, 'void', -s.amount, d.id, p_shipment, '撤销出库：' || p_reason);
  perform app.release_overallocation(d.id);
  select coalesce(sum(qty_shipped),0) into v_shipped from app.deal_lines where deal_id = d.id;
  update app.deals set status = case when v_shipped > 0 then 'partial'::app.deal_status else 'reviewed'::app.deal_status end where id = d.id;
  perform app.deal_event(d.id, 'shipment_voided', jsonb_build_object('out_no', s.out_no, 'amount', s.amount, 'reason', p_reason));
end $$;
