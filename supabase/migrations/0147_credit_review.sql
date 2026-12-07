-- 0147 (Frank 12-07，待改 590)：客户账期评估 —— 从客户在系统里的第一张出库单起算，看提货量 / 付款快慢 / 稳定性
-- 只读已有的出库和收款，不新增录入。结论在前端按规则参数算（lib/creditReview.js），这里只给每张出过货的单：哪天出、净额、哪天收清、还欠多少。
-- 期初欠款（没有真实出库单的）不算。
create or replace function app.credit_deals(p_org uuid, p_customer uuid default null)
returns table (customer_id uuid, deal_id uuid, biz_no text, shipped_on date, amount numeric, paid_on date, due numeric)
language plpgsql stable security definer set search_path = app, public as $$
#variable_conflict use_column
begin
  perform app.require_role(p_org, 'admin', 'finance', 'country_manager');
  return query
  select t.customer_id, t.deal_id, d.biz_no, (t.first_shipped_at at time zone 'UTC')::date,
    (t.shipped_amount - t.returned_amount)::numeric,
    case when t.due <= 0 then coalesce((select max(r.received_on) from app.receipt_allocations a join app.receipts r on r.id = a.receipt_id where a.deal_id = t.deal_id and r.voided_at is null),
                                        (t.first_shipped_at at time zone 'UTC')::date) end,
    greatest(t.due, 0)::numeric
  from app.v_deal_due t join app.deals d on d.id = t.deal_id
  where t.org_id = p_org and t.currency = 'XOF' and (p_customer is null or t.customer_id = p_customer)
    and exists (select 1 from app.shipments sh where sh.deal_id = t.deal_id and sh.voided_at is null)
    and d.status <> 'cancelled'
  order by t.customer_id, t.first_shipped_at;
end $$;

-- 提醒点过「知道了」的记录：mark = m1 / m3 / m6（观察满几个月）或 late:<单号>（有账期的客户连着超期）
create table if not exists app.credit_marks (
  id bigint generated always as identity primary key,
  org_id uuid not null references app.orgs(id),
  customer_id uuid not null references app.customers(id),
  mark text not null,
  note text,
  seen_by uuid, seen_at timestamptz not null default now(),
  unique (customer_id, mark));
alter table app.credit_marks enable row level security;
drop policy if exists read_own on app.credit_marks;
create policy read_own on app.credit_marks for select using (app.is_member(org_id));

create or replace function app.credit_mark_seen(p_customer uuid, p_mark text, p_note text default null) returns void
language plpgsql security definer set search_path = app, public as $$
declare v_org uuid;
begin
  select org_id into v_org from app.customers where id = p_customer;
  if v_org is null then raise exception 'NOT_FOUND: 客户不存在'; end if;
  perform app.require_role(v_org, 'admin');
  insert into app.credit_marks (org_id, customer_id, mark, note, seen_by) values (v_org, p_customer, p_mark, nullif(trim(coalesce(p_note, '')), ''), app.uid())
  on conflict (customer_id, mark) do update set note = excluded.note, seen_by = excluded.seen_by, seen_at = now();
  perform app.audit(v_org, 'credit_mark_seen', 'customers', p_customer, jsonb_build_object('mark', p_mark, 'note', p_note));
end $$;

revoke execute on function app.credit_deals(uuid, uuid), app.credit_mark_seen(uuid, text, text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function app.credit_deals(uuid, uuid), app.credit_mark_seen(uuid, text, text) to authenticated;
    grant select on app.credit_marks to authenticated;
  end if;
end $$;
