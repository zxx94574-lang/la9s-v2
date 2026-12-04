-- 0133（Frank 12-04，待改 564 / 565 / 566）
-- a) 持有人自己看：我手里公司的钱 / 我的借款（「我的」面板 + 手机记代付用）
create or replace function app.my_holding(p_org uuid) returns jsonb language plpgsql stable security definer set search_path = app, public as $$
declare me uuid := app.current_employee(p_org); v_held numeric; v_n int;
begin
  if me is null or not app.is_member(p_org) then return jsonb_build_object('is_holder', false, 'held', 0, 'loan', 0); end if;
  select count(*), coalesce(sum(app.account_balance(a.id)), 0) into v_n, v_held from app.cash_accounts a where a.org_id = p_org and a.active and a.is_public and a.holder_employee_id = me;
  return jsonb_build_object('is_holder', v_n > 0, 'held', v_held, 'loan', app.loan_balance(me),
    'pending', (select coalesce(sum(m.amount), 0) from app.cash_moves m join app.cash_accounts a on a.id = m.account_id where a.org_id = p_org and a.is_public and a.holder_employee_id = me and m.kind = 'expense' and m.status = 'pending'));
end $$;

-- b) 回款：回款公司怎么报汇率就怎么记（方向 + 原话的数）；国内财务确认到账
create table if not exists app.remit_extra (
  remittance_id uuid primary key references app.remittances(id),
  org_id uuid not null references app.orgs(id),
  rate_quoted numeric, rate_inverse boolean not null default false,       -- inverse = 报的是「1 交出币 = 多少 到账币」
  cn_amount numeric, cn_on date, cn_proof text, cn_note text, cn_by uuid, cn_at timestamptz
);
alter table app.remit_extra enable row level security;
create policy read_fin on app.remit_extra for select using (app.has_role(org_id, array['admin', 'finance', 'cn_finance']::app.role_name[]));

create or replace function app.remit_set_quote(p_id uuid, p_quoted numeric, p_inverse boolean) returns void language plpgsql security definer set search_path = app, public as $$
declare r app.remittances;
begin
  select * into r from app.remittances where id = p_id;
  perform app.require_role(r.org_id, 'admin', 'finance');
  insert into app.remit_extra (remittance_id, org_id, rate_quoted, rate_inverse) values (p_id, r.org_id, p_quoted, coalesce(p_inverse, false))
  on conflict (remittance_id) do update set rate_quoted = excluded.rate_quoted, rate_inverse = excluded.rate_inverse;
end $$;

-- 国内财务看得到的回款清单（不带本地账户余额等别的东西）
create or replace function app.remit_list_cn(p_org uuid) returns jsonb language plpgsql stable security definer set search_path = app, public as $$
begin
  perform app.require_role(p_org, 'admin', 'finance', 'cn_finance');
  return coalesce((select jsonb_agg(x order by x.on_date desc, x.created_at desc) from (
    select r.id, r.remit_no, r.on_date, r.company, r.amount_out, r.out_currency, r.currency, r.rate, r.expected, r.fee_declared, r.status, r.note, r.created_at,
      t.name as to_account, coalesce((select sum(a.amount) from app.remit_arrivals a where a.remittance_id = r.id), 0) as arrived,
      e.rate_quoted, e.rate_inverse, e.cn_amount, e.cn_on, e.cn_proof, e.cn_note, e.cn_at
    from app.remittances r join app.remit_accounts t on t.id = r.to_account_id left join app.remit_extra e on e.remittance_id = r.id
    where r.org_id = p_org and r.status <> 'void') x), '[]'::jsonb);
end $$;

create or replace function app.remit_cn_confirm(p_id uuid, p_amount numeric, p_on date, p_proof text, p_note text default null) returns void language plpgsql security definer set search_path = app, public as $$
declare r app.remittances;
begin
  select * into r from app.remittances where id = p_id;
  perform app.require_role(r.org_id, 'admin', 'cn_finance');
  if r.status = 'void' then raise exception 'BAD_STATE: 这笔回款已作废'; end if;
  if coalesce(p_amount, 0) <= 0 then raise exception 'VALIDATION: 到账金额要大于 0'; end if;
  if coalesce(p_proof, '') = '' then raise exception 'VALIDATION: 要传国内账户的到账截图'; end if;
  insert into app.remit_extra (remittance_id, org_id, cn_amount, cn_on, cn_proof, cn_note, cn_by, cn_at) values (p_id, r.org_id, p_amount, coalesce(p_on, current_date), p_proof, p_note, app.uid(), now())
  on conflict (remittance_id) do update set cn_amount = excluded.cn_amount, cn_on = excluded.cn_on, cn_proof = excluded.cn_proof, cn_note = excluded.cn_note, cn_by = excluded.cn_by, cn_at = excluded.cn_at;
  perform app.audit(r.org_id, 'remit_cn_confirm', 'remittances', p_id, jsonb_build_object('amount', p_amount));
end $$;

-- c) FOB 客户在国内直接付人民币：登记 → 国内确认到账才冲这张 FOB 单；不进本地任何账户
create table if not exists app.fob_direct_pays (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.orgs(id),
  project_id uuid not null references app.fob_projects(id),
  kind text not null default 'deposit' check (kind in ('deposit', 'balance', 'other')),
  payer text not null, on_date date not null, region text, amount_cny numeric(18,2) not null check (amount_cny > 0),
  contact text, receiver text, receiver_phone text, pay_code text, proof text, note text,
  status text not null default 'pending' check (status in ('pending', 'arrived', 'void')),
  amount_applied numeric(18,2), payment_id uuid references app.fob_payments(id),
  created_by uuid, created_at timestamptz not null default now(), arrived_by uuid, arrived_at timestamptz, arrived_note text
);
alter table app.fob_direct_pays enable row level security;
create policy read_fin on app.fob_direct_pays for select using (app.has_role(org_id, array['admin', 'finance', 'cn_finance']::app.role_name[]));

create or replace function app.fob_direct_register(p_project uuid, p jsonb) returns uuid language plpgsql security definer set search_path = app, public as $$
declare f app.fob_projects; v_id uuid; v_amt numeric := nullif(p->>'amount_cny', '')::numeric;
begin
  select * into f from app.fob_projects where id = p_project;
  if f.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(f.org_id, 'admin', 'finance');
  if coalesce(v_amt, 0) <= 0 then raise exception 'VALIDATION: 金额要大于 0'; end if;
  if coalesce(trim(p->>'payer'), '') = '' then raise exception 'VALIDATION: 要写付款人'; end if;
  if coalesce(p->>'proof', '') = '' then raise exception 'VALIDATION: 要传付款截图'; end if;
  insert into app.fob_direct_pays (org_id, project_id, kind, payer, on_date, region, amount_cny, contact, receiver, receiver_phone, pay_code, proof, note, created_by)
  values (f.org_id, p_project, coalesce(nullif(p->>'kind', ''), 'deposit'), trim(p->>'payer'), coalesce(nullif(p->>'on_date', '')::date, current_date), nullif(trim(p->>'region'), ''), v_amt,
    nullif(trim(p->>'contact'), ''), nullif(trim(p->>'receiver'), ''), nullif(trim(p->>'receiver_phone'), ''), nullif(trim(p->>'pay_code'), ''), p->>'proof', nullif(trim(p->>'note'), ''), app.uid())
  returning id into v_id;
  insert into app.fob_events (project_id, by_user, action, detail) values (p_project, app.uid(), 'direct_registered', jsonb_build_object('amount_cny', v_amt, 'payer', p->>'payer'));
  return v_id;
end $$;

-- p_applied：按这张 FOB 单的币种冲多少（单子是人民币就等于到账金额；不是人民币要填折算后的数）
create or replace function app.fob_direct_arrive(p_id uuid, p_applied numeric, p_note text default null) returns void language plpgsql security definer set search_path = app, public as $$
declare d app.fob_direct_pays; f app.fob_projects; v_pay uuid; v_app numeric;
begin
  select * into d from app.fob_direct_pays where id = p_id for update;
  if d.id is null then raise exception 'NOT_FOUND'; end if;
  select * into f from app.fob_projects where id = d.project_id;
  perform app.require_role(d.org_id, 'admin', 'cn_finance');
  if d.status <> 'pending' then raise exception 'BAD_STATE: 这笔已经处理过了'; end if;
  v_app := case when f.currency = 'CNY' then d.amount_cny else p_applied end;
  if coalesce(v_app, 0) <= 0 then raise exception 'VALIDATION: 这张单不是人民币，要填折成 % 是多少', f.currency; end if;
  insert into app.fob_payments (project_id, kind, amount, on_date, method, proof, note, created_by)
  values (d.project_id, d.kind, v_app, d.on_date, 'other', d.proof, concat_ws(' · ', '国内直付 ' || d.amount_cny || ' CNY', d.payer, d.receiver), app.uid()) returning id into v_pay;
  update app.fob_direct_pays set status = 'arrived', amount_applied = v_app, payment_id = v_pay, arrived_by = app.uid(), arrived_at = now(), arrived_note = p_note where id = p_id;
  insert into app.fob_events (project_id, by_user, action, detail) values (d.project_id, app.uid(), 'direct_arrived', jsonb_build_object('amount_cny', d.amount_cny, 'applied', v_app));
end $$;

create or replace function app.fob_direct_void(p_id uuid, p_note text) returns void language plpgsql security definer set search_path = app, public as $$
declare d app.fob_direct_pays;
begin
  select * into d from app.fob_direct_pays where id = p_id for update;
  perform app.require_role(d.org_id, 'admin', 'finance');
  if d.status <> 'pending' then raise exception 'BAD_STATE: 已经到账的不能作废'; end if;
  if coalesce(trim(p_note), '') = '' then raise exception 'VALIDATION: 作废要写原因'; end if;
  update app.fob_direct_pays set status = 'void', arrived_note = p_note, arrived_by = app.uid(), arrived_at = now() where id = p_id;
end $$;

-- 国内财务看得到的 FOB 直付清单
create or replace function app.fob_direct_list(p_org uuid) returns jsonb language plpgsql stable security definer set search_path = app, public as $$
begin
  perform app.require_role(p_org, 'admin', 'finance', 'cn_finance');
  return coalesce((select jsonb_agg(x order by x.on_date desc, x.created_at desc) from (
    select d.*, f.fob_no, f.currency as fob_currency, c.name as customer from app.fob_direct_pays d join app.fob_projects f on f.id = d.project_id left join app.customers c on c.id = f.customer_id
    where d.org_id = p_org) x), '[]'::jsonb);
end $$;

revoke all on function app.my_holding(uuid), app.remit_set_quote(uuid, numeric, boolean), app.remit_list_cn(uuid), app.remit_cn_confirm(uuid, numeric, date, text, text),
  app.fob_direct_register(uuid, jsonb), app.fob_direct_arrive(uuid, numeric, text), app.fob_direct_void(uuid, text), app.fob_direct_list(uuid) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on app.remit_extra, app.fob_direct_pays to authenticated;
    grant execute on function app.my_holding(uuid), app.remit_set_quote(uuid, numeric, boolean), app.remit_list_cn(uuid), app.remit_cn_confirm(uuid, numeric, date, text, text),
      app.fob_direct_register(uuid, jsonb), app.fob_direct_arrive(uuid, numeric, text), app.fob_direct_void(uuid, text), app.fob_direct_list(uuid) to authenticated;
  end if;
end $$;
