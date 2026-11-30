-- 0111 没了结的事（Frank 11-30：很久以前的对账，客户没付清、退款没理清，现在回头疯狂核对）
-- 根因：退货没批 / 批了没检 / 批了没跟客户对账、收货差异没处理、货出了没签收、客户多付的钱挂着、有欠款却整月没对账……
-- 这些「半截的事」以前散在各页，没人按客户、按销售员盯，拖久了就对不上。这里一次列全：每条是哪位客户、谁负责、多少钱、挂了几天。
create or replace function app.ar_open_items(p_org uuid)
returns table (kind text, customer_id uuid, code text, name text, owner_id uuid, owner text, deal_id uuid, biz_no text, ref text, amount numeric, since date, days int)
language plpgsql stable security definer set search_path = app, public as $$
#variable_conflict use_column
begin
  perform app.require_role(p_org, 'admin', 'finance', 'manager', 'sales_manager', 'country_manager', 'hotline', 'sales');
  return query
  with x as (
    -- 退货申请了，中方还没批
    select 'return_wait'::text as kind, r.customer_id, r.deal_id, r.rt_no as ref, r.amount, r.requested_at::date as since
      from app.returns r where r.org_id = p_org and r.status = 'requested'
    union all   -- 批了，货还在待检仓没检完
    select 'return_inspect', r.customer_id, r.deal_id, r.rt_no, r.amount, r.decided_at::date
      from app.returns r where r.org_id = p_org and r.status = 'approved'
        and exists (select 1 from app.return_lines rl where rl.return_id = r.id and rl.qty - rl.qty_good - rl.qty_scrap > 0)
    union all   -- 批了，账已经减了，但还没跟客户对过这笔退货
    select 'return_recon', r.customer_id, r.deal_id, r.rt_no, r.amount, r.decided_at::date
      from app.returns r where r.org_id = p_org and r.status = 'approved' and r.reconciled_at is null
    union all   -- 客户说收到的不对，还没处理
    select 'disc_open', d.customer_id, x.deal_id, null, x.amount, x.reported_at::date
      from app.receipt_discrepancies x join app.deals d on d.id = x.deal_id where x.org_id = p_org and x.status = 'open'
    union all   -- 货出了超过 2 天，还没跟客户确认数量（没签收的不能对账）
    select 'unsigned', d.customer_id, s.deal_id, s.out_no, s.amount, s.shipped_at::date
      from app.shipments s join app.deals d on d.id = s.deal_id
      where s.org_id = p_org and s.voided_at is null and s.customer_received_at is null and s.shipped_at < now() - interval '2 days' and d.kind in ('normal', 'fob')
    union all   -- 收了钱超过 2 天还没确认到账
    select 'receipt_unverified', r.customer_id, null::uuid, r.rcv_no, r.converted, r.received_on
      from app.receipts r where r.org_id = p_org and r.voided_at is null and r.verify_status = 'pending' and r.received_on < current_date - 2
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
revoke all on function app.ar_open_items(uuid) from public;
grant execute on function app.ar_open_items(uuid) to authenticated;
