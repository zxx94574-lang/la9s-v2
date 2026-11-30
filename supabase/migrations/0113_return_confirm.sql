-- 0113 退货：「批准」改成「确认」，顺序调过来（Frank 11-30 20:29）
-- 以前：登记 → 中方批准（账就减了）→ 再去跟客户对账。问题：账先动、客户认没认后补，拖着没人补就对不上。
-- 现在：员工 ① 登记收到的退货 → ② 当天跟客户对清、放客户确认截图 → ③ 中方「确认」（这一刻账才减、货进待检仓）→ ④ 仓库检货 → 关闭。
--       中方没确认，这张退货单一直不关，挂在待办和「没了结的」里。
-- 例外：签收超过 24 小时才反馈 / 人为损坏（原则上不认）——先由中方定认不认（要写破例原因），认了再跟客户对账，免得先跟客户说了又不认。
-- 开关 org_settings return_flow.proof_first，默认开。

create or replace function app.return_is_exc(r app.returns) returns boolean language sql immutable as $$
  select coalesce(r.late, false) or r.reason_type = 'customer_damage'
$$;

-- ① 对账：没确认的也能对（先对账、后确认）
create or replace function app.return_reconciled(p_return uuid, p_proof text)
returns void language plpgsql security definer set search_path = app, public as $$
declare r app.returns;
begin
  if coalesce(p_proof, '') = '' then raise exception 'VALIDATION: 先放客户确认凭证截图，再点对账完成'; end if;
  select * into r from app.returns where id = p_return for update;
  if r.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(r.org_id, 'hotline', 'manager', 'sales_manager', 'finance');
  if r.status not in ('requested', 'approved') then raise exception 'BAD_STATE: 这张退货单已经驳回，不用对账'; end if;
  if r.reconciled_at is not null then raise exception 'BAD_STATE: 这张退货单已经对过账了'; end if;
  if r.status = 'requested' and app.return_is_exc(r) then
    raise exception 'BAD_STATE: 这张退货原则上不认（%），先等中方定认不认，认了再跟客户对账',
      case when r.reason_type = 'customer_damage' then '人为损坏' else '签收超过 24 小时才反馈' end;
  end if;
  update app.returns set reconciled_at = now(), reconciled_by = app.uid(), reconciled_proof = p_proof where id = p_return;
  perform app.deal_event(r.deal_id, 'return_reconciled', jsonb_build_object('rt_no', r.rt_no, 'before_confirm', r.status = 'requested'));
end $$;

-- ② 中方确认：要先有客户的对账凭证
create or replace function app.return_proof_first() returns trigger language plpgsql security definer set search_path = app, public as $$
begin
  if new.status = 'approved' and old.status = 'requested' and new.reconciled_at is null and not app.return_is_exc(new)
     and coalesce((select (value->>'proof_first')::boolean from app.org_settings where org_id = new.org_id and key = 'return_flow'), true) then
    raise exception 'VALIDATION: 这张退货还没跟客户对账。先让员工把退货对账单发给客户、放客户确认截图，再确认';
  end if;
  return new;
end $$;
drop trigger if exists return_proof_first on app.returns;
create trigger return_proof_first before update of status on app.returns for each row execute function app.return_proof_first();

-- ③ 当天对清：当天 = 登记收到退货那天（例外单 = 中方认的那天）。过了当天没对清，这位客户先不出货。
create or replace function app.trg_ship_return_gate() returns trigger language plpgsql security definer set search_path = app, public as $$
declare d app.deals; r record;
begin
  select * into d from app.deals where id = new.deal_id;
  if d.kind = 'opening' or d.credit_released_at is not null then return new; end if;
  if not coalesce((select (value->>'return_same_day')::boolean from app.org_settings where org_id = d.org_id and key = 'ar_policy'), true) then return new; end if;
  select x.rt_no, c.name, case when app.return_is_exc(x) then x.decided_at else x.requested_at end as base into r
    from app.returns x join app.customers c on c.id = x.customer_id
    where x.customer_id = d.customer_id and x.reconciled_at is null
      and ((x.status = 'approved' and (case when app.return_is_exc(x) then x.decided_at else x.requested_at end)::date < current_date)
        or (x.status = 'requested' and not app.return_is_exc(x) and x.requested_at::date < current_date))
    order by x.requested_at limit 1;
  if r.rt_no is not null then
    raise exception 'CREDIT_BLOCK: % 的退货 % 是 % 收的，到现在还没跟客户对清。退货必须当天对账、留凭证：先去那张退货单放客户确认截图、点「对账完成」，再出这张单（中方可以在订单上放行）',
      r.name, r.rt_no, to_char(r.base, 'MM-DD');
  end if;
  return new;
end $$;

-- ④ 没走完的退货：谁该动手
drop view app.v_open_returns;
create view app.v_open_returns as
select r.*, d.biz_no, c.name as customer_name,
  case when r.status = 'requested' and r.reconciled_at is null and not app.return_is_exc(r) then 'reconcile'
       when r.status = 'requested' then 'decide'
       when r.status = 'approved' and r.reconciled_at is null then 'reconcile'
       when r.status = 'approved' then 'inspect' end as pending,
  app.return_is_exc(r) as exc
from app.returns r join app.deals d on d.id = r.deal_id join app.customers c on c.id = r.customer_id
where r.status = 'requested'
   or (r.status = 'approved' and (r.reconciled_at is null
       or exists (select 1 from app.return_lines rl where rl.return_id = r.id and coalesce(rl.qty_good,0) + coalesce(rl.qty_scrap,0) < rl.qty)));
alter view app.v_open_returns set (security_invoker = true);
grant select on app.v_open_returns to authenticated;

-- ⑤ 没了结的事：跟着新顺序；「超过几天算拖」做成参数 ar_policy.unsigned_days / unverified_days（默认 2）
create or replace function app.ar_open_items(p_org uuid)
returns table (kind text, customer_id uuid, code text, name text, owner_id uuid, owner text, deal_id uuid, biz_no text, ref text, amount numeric, since date, days int)
language plpgsql stable security definer set search_path = app, public as $$
#variable_conflict use_column
declare v_pol jsonb; v_uns int; v_unv int;
begin
  perform app.require_role(p_org, 'admin', 'finance', 'manager', 'sales_manager', 'country_manager', 'hotline', 'sales');
  select value into v_pol from app.org_settings where org_id = p_org and key = 'ar_policy';
  v_uns := greatest(0, coalesce((v_pol->>'unsigned_days')::int, 2));
  v_unv := greatest(0, coalesce((v_pol->>'unverified_days')::int, 2));
  return query
  with x as (
    -- 退货收了，还没跟客户对清（没确认的，或老流程里确认了没对的）
    select 'return_recon'::text as kind, r.customer_id, r.deal_id, r.rt_no as ref, r.amount,
           (case when app.return_is_exc(r) then r.decided_at else r.requested_at end)::date as since
      from app.returns r where r.org_id = p_org and r.reconciled_at is null
        and (r.status = 'approved' or (r.status = 'requested' and not app.return_is_exc(r)))
    union all   -- 跟客户对清了（或原则上不认的），等中方确认；中方没确认，单子不关、账不减
    select 'return_wait', r.customer_id, r.deal_id, r.rt_no, r.amount, coalesce(r.reconciled_at, r.requested_at)::date
      from app.returns r where r.org_id = p_org and r.status = 'requested' and (r.reconciled_at is not null or app.return_is_exc(r))
    union all   -- 确认了，货还在待检仓没检完
    select 'return_inspect', r.customer_id, r.deal_id, r.rt_no, r.amount, r.decided_at::date
      from app.returns r where r.org_id = p_org and r.status = 'approved'
        and exists (select 1 from app.return_lines rl where rl.return_id = r.id and rl.qty - rl.qty_good - rl.qty_scrap > 0)
    union all   -- 客户说收到的不对，还没处理
    select 'disc_open', d.customer_id, x.deal_id, null, x.amount, x.reported_at::date
      from app.receipt_discrepancies x join app.deals d on d.id = x.deal_id where x.org_id = p_org and x.status = 'open'
    union all   -- 货出了超过 N 天，还没跟客户确认数量（没签收的不能对账）
    select 'unsigned', d.customer_id, s.deal_id, s.out_no, s.amount, s.shipped_at::date
      from app.shipments s join app.deals d on d.id = s.deal_id
      where s.org_id = p_org and s.voided_at is null and s.customer_received_at is null and s.shipped_at < now() - make_interval(days => v_uns) and d.kind in ('normal', 'fob')
    union all   -- 收了钱超过 N 天还没确认到账
    select 'receipt_unverified', r.customer_id, null::uuid, r.rcv_no, r.converted, r.received_on
      from app.receipts r where r.org_id = p_org and r.voided_at is null and r.verify_status = 'pending' and r.received_on < current_date - v_unv
    union all   -- 客户多付 / 预付的钱挂着没用掉（要么抵下一单，要么退给客户）
    select 'prepaid', o.customer_id, null::uuid, null, sum(o.unallocated), min(o.received_on)
      from app.v_receipt_open o where o.org_id = p_org and o.unallocated > 0 and o.account_currency = 'XOF' group by o.customer_id
    union all   -- 有欠款，但这个月还没发过对账
    select 'no_statement', b.customer_id, null::uuid, null, b.balance,
      coalesce((select max(st.as_of) from app.ar_statements st where st.customer_id = b.customer_id),
               (select min(t.first_shipped_at)::date from app.v_deal_due t where t.customer_id = b.customer_id and t.due > 0))
      from app.v_customer_balance b where b.org_id = p_org and b.currency = 'XOF' and b.balance > 0
        and not exists (select 1 from app.ar_statements st where st.customer_id = b.customer_id and st.as_of >= date_trunc('month', current_date)::date)
  )
  select x.kind, x.customer_id, c.code, c.name, c.owner_employee_id, coalesce(e.short_name, e.full_name), x.deal_id, d.biz_no, x.ref, x.amount, x.since,
    greatest(0, current_date - coalesce(x.since, current_date))::int
  from x join app.customers c on c.id = x.customer_id left join app.employees e on e.id = c.owner_employee_id left join app.deals d on d.id = x.deal_id
  order by 12 desc, x.amount desc nulls last;
end $$;
