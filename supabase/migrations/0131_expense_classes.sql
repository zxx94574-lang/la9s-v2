-- 0131 记支出时当场选 业务板块 → 收支大类 → 科目；回收的采购支出带 数量 / 回收员 / 卖家（Frank 12-04，待改 564 / 568 第一层）
-- 只加列、加函数；老流水不动。
alter table app.cash_moves
  add column if not exists qty int,
  add column if not exists staff_id uuid references app.employees(id),
  add column if not exists seller_id uuid references app.customers(id);

-- p: { amount, on, biz, flow, category, proof, note, qty, staff_id, seller_id }
create or replace function app.record_expense2(p_account uuid, p jsonb)
returns text language plpgsql security definer set search_path = app, public as $$
declare a app.cash_accounts; s app.cash_settings; v_status text; v_amt numeric := (p->>'amount')::numeric;
  v_biz text := nullif(trim(p->>'biz'), ''); v_flow text := nullif(trim(p->>'flow'), ''); v_cat text := nullif(trim(p->>'category'), '');
  v_qty int := nullif(p->>'qty', '')::int; v_staff uuid := nullif(p->>'staff_id', '')::uuid; v_seller uuid := nullif(p->>'seller_id', '')::uuid;
begin
  select * into a from app.cash_accounts where id = p_account;
  if a.id is null then raise exception 'VALIDATION: 要选从哪个账户支出'; end if;
  perform app.require_role(a.org_id, 'finance');
  if v_amt is null or v_amt <= 0 then raise exception 'VALIDATION: 金额要大于 0'; end if;
  if v_biz is null then raise exception 'VALIDATION: 要选业务板块'; end if;
  if v_flow is null then raise exception 'VALIDATION: 要选收支大类'; end if;
  if v_flow = '运营费用' and v_cat is null then raise exception 'VALIDATION: 运营费用要选科目'; end if;
  if coalesce(p->>'proof', '') = '' then raise exception 'VALIDATION: 没有凭证不能记支出'; end if;
  if v_qty is not null and v_qty <= 0 then raise exception 'VALIDATION: 数量要大于 0'; end if;
  if v_staff is not null and not exists (select 1 from app.employees where id = v_staff and org_id = a.org_id) then raise exception 'VALIDATION: 员工不对'; end if;
  if v_seller is not null and not exists (select 1 from app.customers where id = v_seller and org_id = a.org_id) then raise exception 'VALIDATION: 卖家不对'; end if;
  insert into app.cash_settings (org_id) values (a.org_id) on conflict do nothing;
  select * into s from app.cash_settings where org_id = a.org_id;
  v_status := case when app.has_role(a.org_id, array['admin']::app.role_name[]) or v_amt <= s.expense_approval_over and s.expense_approval_over > 0 then 'approved' else 'pending' end;
  insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status, category, proof, note, created_by, biz_type, flow_class, qty, staff_id, seller_id)
  values (a.org_id, p_account, 'expense', v_amt, coalesce((p->>'on')::date, current_date), v_status, v_cat, p->>'proof', nullif(trim(p->>'note'), ''), app.uid(), v_biz, v_flow, v_qty, v_staff, v_seller);
  return v_status;
end $$;
revoke all on function app.record_expense2(uuid, jsonb) from public;

-- 回收采购的支出生效（直接记账 / 中方批了）→ 卖家的回收单数、件数、第一次 / 最近一次成交跟着加
create or replace function app.trg_expense_seller() returns trigger language plpgsql security definer set search_path = app, public as $$
begin
  if new.kind = 'expense' and new.seller_id is not null and new.status = 'approved' and (tg_op = 'INSERT' or old.status is distinct from 'approved') then
    update app.customers set recycle_orders = recycle_orders + 1, recycle_qty = recycle_qty + coalesce(new.qty, 0),
      recycle_first = least(coalesce(recycle_first, new.on_date), new.on_date), recycle_last = greatest(coalesce(recycle_last, new.on_date), new.on_date)
    where id = new.seller_id;
  end if;
  return new;
end $$;
revoke all on function app.trg_expense_seller() from public;
create or replace trigger trg_expense_seller after insert or update of status on app.cash_moves for each row execute function app.trg_expense_seller();

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function app.record_expense2(uuid, jsonb) to authenticated;
  end if;
end $$;
