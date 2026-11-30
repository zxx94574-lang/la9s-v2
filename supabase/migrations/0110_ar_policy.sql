-- 0110 应收与催账（公司《应收账款管理制度》2026-12-01 生效；Frank 11-30「直接改」）
-- 已经有的不重做：应收 = 出库 − 收款（ar_entries / v_deal_due，收款默认冲最老的单）、额度 credit_limit、账期 credit_days、
-- 协议客户 has_agreement、WhatsApp 群名 whatsapp_group、负责销售 owner_employee_id、出库拦截 trg_ship_credit_gate、
-- 例外放行 release_ship_gate（谁、何时、原因都记在订单上）、和金蝶对应收 recon_ar / kd_opening_diff、移交客户 transfer_customers。
-- 这里只加：HQ 备案、对账（催账）记录、催收记录、应收交接、月度扣款测算快照，和「没备案 = 现结」这道闸（开关，默认关）。

-- ① 客户：HQ 备案状态 + 资料 + 审批记录；协议依据
alter table app.customers
  add column if not exists hq_filing text not null default 'none' check (hq_filing in ('none','pending','approved','rejected')),
  add column if not exists hq_filed_on date,
  add column if not exists hq_filing_docs jsonb not null default '[]',
  add column if not exists hq_filing_log jsonb not null default '[]',
  add column if not exists agreement_basis text;

-- p_status: pending = 提交备案（主管 / 国家经理）；approved / rejected / none = 记 HQ 的结果（中方）。HQ 的审批在系统外走，这里只记状态和结果。
create or replace function app.set_customer_filing(p_customer uuid, p_status text, p_note text default null, p_docs jsonb default null, p_on date default null)
returns void language plpgsql security definer set search_path = app, public as $$
declare c app.customers; v_who text;
begin
  select * into c from app.customers where id = p_customer;
  if c.id is null then raise exception 'NOT_FOUND: 客户不存在'; end if;
  if coalesce(p_status, '') not in ('none','pending','approved','rejected') then raise exception 'VALIDATION: 选备案状态'; end if;
  if p_status = 'pending' then perform app.require_role(c.org_id, 'admin', 'manager', 'sales_manager', 'country_manager');
  else perform app.require_role(c.org_id, 'admin'); end if;
  if p_status = 'pending' and jsonb_array_length(coalesce(p_docs, c.hq_filing_docs, '[]'::jsonb)) = 0 then
    raise exception 'VALIDATION: 提交备案要传资料（营业执照、资产证明等）'; end if;
  if p_status = 'approved' and c.credit_limit is null and c.credit_days is null then
    raise exception 'VALIDATION: 备案通过前先填 HQ 批的额度或账期（客户档案「欠款上限 / 账期」）'; end if;
  if p_status = 'rejected' and coalesce(trim(p_note), '') = '' then raise exception 'VALIDATION: 驳回要写原因'; end if;
  select coalesce(e.short_name, e.full_name) into v_who from app.members m left join app.employees e on e.id = m.employee_id where m.user_id = app.uid() and m.org_id = c.org_id limit 1;
  update app.customers set hq_filing = p_status,
    hq_filed_on = case when p_status = 'approved' then coalesce(p_on, current_date) when p_status = 'none' then null else hq_filed_on end,
    hq_filing_docs = coalesce(p_docs, hq_filing_docs),
    hq_filing_log = hq_filing_log || jsonb_build_array(jsonb_build_object('at', now(), 'by', app.uid(), 'who', v_who, 'from', c.hq_filing, 'to', p_status, 'note', nullif(trim(coalesce(p_note, '')), ''))),
    updated_at = now() where id = p_customer;
  perform app.audit(c.org_id, 'set_customer_filing', 'customers', p_customer, jsonb_build_object('from', c.hq_filing, 'to', p_status, 'note', p_note));
end $$;

create or replace function app.set_customer_agreement(p_customer uuid, p_on boolean, p_basis text)
returns void language plpgsql security definer set search_path = app, public as $$
declare c app.customers;
begin
  select * into c from app.customers where id = p_customer;
  perform app.require_role(c.org_id, 'admin');
  if p_on and coalesce(trim(p_basis), '') = '' then raise exception 'VALIDATION: 协议客户要写依据（哪份协议 / 谁批的）'; end if;
  update app.customers set has_agreement = coalesce(p_on, false), agreement_basis = case when p_on then trim(p_basis) else null end, updated_at = now() where id = p_customer;
  perform app.audit(c.org_id, 'set_customer_agreement', 'customers', p_customer, jsonb_build_object('on', p_on, 'basis', p_basis));
end $$;

create or replace function app.set_customer_group(p_customer uuid, p_group text)
returns void language plpgsql security definer set search_path = app, public as $$
declare c app.customers;
begin
  select * into c from app.customers where id = p_customer;
  perform app.require_role(c.org_id, 'admin', 'finance', 'manager', 'sales_manager', 'hotline', 'sales');
  update app.customers set whatsapp_group = nullif(trim(coalesce(p_group, '')), ''), updated_at = now() where id = p_customer;
end $$;

-- ② 出库这道闸：协议客户只提醒不拦（以前定过，闸里漏了）；没备案 = 现结（开关 ar_policy.cash_first，默认关）
create or replace function app.trg_ship_credit_gate() returns trigger language plpgsql security definer set search_path = app, public as $$
declare d app.deals; c app.customers; cr app.v_customer_credit; v_rest numeric; v_cash boolean;
begin
  select * into d from app.deals where id = new.deal_id;
  if d.kind <> 'normal' or d.credit_released_at is not null then return new; end if;
  if not coalesce((select (value->>'on')::boolean from app.org_settings where org_id = d.org_id and key = 'credit_gate'), true) then return new; end if;
  select * into c from app.customers where id = d.customer_id;
  if c.has_agreement then return new; end if;   -- 协议客户：界面上照样提醒，不拦
  select * into cr from app.v_customer_credit where customer_id = d.customer_id;
  select coalesce(sum((l.qty_supply - l.qty_shipped) * coalesce(l.unit_price, 0)), 0) into v_rest from app.deal_lines l where l.deal_id = d.id and l.qty_supply > l.qty_shipped;
  if d.currency <> 'XOF' then v_rest := v_rest * coalesce(d.fx_rate, 0); end if;
  v_cash := coalesce((select (value->>'cash_first')::boolean from app.org_settings where org_id = d.org_id and key = 'ar_policy'), false);
  if v_cash and c.hq_filing <> 'approved' and coalesce(cr.balance, 0) + v_rest > 0 then
    raise exception 'CREDIT_BLOCK: % 没有 HQ 备案，按现结：先收全款再发货（现在欠 %，这张单 %）。要先发，请中方在订单上放行并写原因', c.name,
      to_char(greatest(coalesce(cr.balance, 0), 0), 'FM999,999,999,990'), to_char(v_rest, 'FM999,999,999,990');
  end if;
  if c.credit_limit is not null and coalesce(cr.balance, 0) + v_rest > c.credit_limit and not (d.approval = 'approved' and '超欠款上限' = any(d.approval_reasons)) then
    raise exception 'CREDIT_BLOCK: % 出了这张单就超欠款上限（现在欠 %，这张单 %，上限 %）：先收款，或请中方在订单上放行', c.name,
      to_char(coalesce(cr.balance, 0), 'FM999,999,999,990'), to_char(v_rest, 'FM999,999,999,990'), to_char(c.credit_limit, 'FM999,999,999,990');
  end if;
  if coalesce(cr.over_days, false) and not (d.approval = 'approved' and '超账期' = any(d.approval_reasons)) then
    raise exception 'CREDIT_BLOCK: % 最老的欠款已经 % 天，超过账期 % 天：先收款，或请中方在订单上放行', c.name, cr.oldest_days, c.credit_days;
  end if;
  return new;
end $$;

-- ③ 对账 / 催账记录：每发一次留一条——截止日、金额、消息原文、发没发、客户认没认、证据
create table if not exists app.ar_statements (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.orgs(id),
  customer_id uuid not null references app.customers(id),
  batch text not null,
  as_of date not null,
  total numeric(18,2) not null default 0, paid numeric(18,2) not null default 0, due numeric(18,2) not null default 0,
  lang text not null default 'fr', group_name text, message text not null, channel text not null default 'WhatsApp 群',
  status text not null default 'todo' check (status in ('todo','sent','confirmed')),
  sent_at timestamptz, sent_by uuid, confirmed_at timestamptz, confirmed_by uuid, confirm_proof text, confirm_note text,
  created_by uuid, created_at timestamptz not null default now());
create index if not exists ar_statements_cust on app.ar_statements (org_id, customer_id, as_of desc);
alter table app.ar_statements enable row level security;
create policy read_own on app.ar_statements for select using (app.is_member(org_id));

-- p_rows: [{customer_id, total, paid, due, lang, group_name, message}]
create or replace function app.ar_statement_batch(p_org uuid, p_as_of date, p_rows jsonb)
returns text language plpgsql security definer set search_path = app, public as $$
declare r jsonb; v_batch text := 'DZ-' || to_char(now() at time zone 'Africa/Abidjan', 'YYMMDD-HH24MI'); n int := 0;
begin
  perform app.require_role(p_org, 'admin', 'finance', 'manager', 'sales_manager', 'country_manager');
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]')) loop
    if coalesce((r->>'due')::numeric, 0) <= 0 then raise exception 'VALIDATION: 未付是 0 或负数的客户不发催账消息'; end if;
    if coalesce(r->>'message', '') = '' then raise exception 'VALIDATION: 消息是空的'; end if;
    insert into app.ar_statements (org_id, customer_id, batch, as_of, total, paid, due, lang, group_name, message, created_by)
    select p_org, c.id, v_batch, p_as_of, (r->>'total')::numeric, (r->>'paid')::numeric, (r->>'due')::numeric, coalesce(r->>'lang', 'fr'), nullif(r->>'group_name', ''), r->>'message', app.uid()
    from app.customers c where c.id = (r->>'customer_id')::uuid and c.org_id = p_org;
    n := n + 1;
  end loop;
  if n = 0 then raise exception 'VALIDATION: 先勾选客户'; end if;
  perform app.audit(p_org, 'ar_statement_batch', 'ar_statements', null, jsonb_build_object('batch', v_batch, 'n', n));
  return v_batch;
end $$;

-- p_status: sent（已发）/ confirmed（客户已确认，必须有证据：截图或备注）/ todo（退回没发）
create or replace function app.ar_statement_mark(p_id uuid, p_status text, p_proof text default null, p_note text default null)
returns void language plpgsql security definer set search_path = app, public as $$
declare s app.ar_statements;
begin
  select * into s from app.ar_statements where id = p_id for update;
  if s.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(s.org_id, 'admin', 'finance', 'manager', 'sales_manager', 'country_manager', 'hotline', 'sales');
  if p_status = 'sent' then
    update app.ar_statements set status = 'sent', sent_at = coalesce(sent_at, now()), sent_by = coalesce(sent_by, app.uid()) where id = p_id and status <> 'confirmed';
  elsif p_status = 'confirmed' then
    if coalesce(p_proof, '') = '' and coalesce(trim(p_note), '') = '' then raise exception 'VALIDATION: 客户确认要留证据：传截图，或写清楚客户怎么确认的'; end if;
    update app.ar_statements set status = 'confirmed', sent_at = coalesce(sent_at, now()), sent_by = coalesce(sent_by, app.uid()),
      confirmed_at = now(), confirmed_by = app.uid(), confirm_proof = nullif(p_proof, ''), confirm_note = nullif(trim(coalesce(p_note, '')), '') where id = p_id;
  elsif p_status = 'todo' then
    if s.status = 'confirmed' then raise exception 'BAD_STATE: 客户已经确认过的不能退回'; end if;
    update app.ar_statements set status = 'todo', sent_at = null, sent_by = null where id = p_id;
  else raise exception 'VALIDATION: 不认识的状态'; end if;
end $$;

-- ④ 催收记录
create table if not exists app.ar_collections (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.orgs(id),
  customer_id uuid not null references app.customers(id),
  on_date date not null default current_date,
  employee_id uuid references app.employees(id),
  method text, promise_on date, promise_amount numeric(18,2), result text, note text,
  created_by uuid, created_at timestamptz not null default now());
create index if not exists ar_collections_cust on app.ar_collections (org_id, customer_id, on_date desc);
alter table app.ar_collections enable row level security;
create policy read_own on app.ar_collections for select using (app.is_member(org_id));

create or replace function app.ar_collection_add(p_customer uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare c app.customers; v_id uuid;
begin
  select * into c from app.customers where id = p_customer;
  if c.id is null then raise exception 'NOT_FOUND: 客户不存在'; end if;
  perform app.require_role(c.org_id, 'admin', 'finance', 'manager', 'sales_manager', 'country_manager', 'hotline', 'sales');
  if coalesce(trim(p->>'result'), '') = '' and nullif(p->>'promise_on', '') is null then raise exception 'VALIDATION: 写结果，或填客户答应哪天付'; end if;
  insert into app.ar_collections (org_id, customer_id, on_date, employee_id, method, promise_on, promise_amount, result, note, created_by)
  values (c.org_id, p_customer, coalesce(nullif(p->>'on_date', '')::date, current_date), nullif(p->>'employee_id', '')::uuid, nullif(p->>'method', ''),
    nullif(p->>'promise_on', '')::date, nullif(p->>'promise_amount', '')::numeric, nullif(trim(p->>'result'), ''), nullif(trim(p->>'note'), ''), app.uid()) returning id into v_id;
  return v_id;
end $$;

-- ⑤ 应收交接：销售离职 / 调岗——主管提交（当时名下客户的应收清单存一份），国家经理 / 中方审核，通过才把客户移给接任人
create table if not exists app.ar_handovers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.orgs(id),
  from_employee_id uuid not null references app.employees(id),
  to_employee_id uuid not null references app.employees(id),
  supervisor_employee_id uuid references app.employees(id),
  note text, snapshot jsonb not null default '[]',
  status text not null default 'submitted' check (status in ('submitted','approved','rejected')),
  created_by uuid, created_at timestamptz not null default now(), decided_by uuid, decided_at timestamptz, decide_note text);
alter table app.ar_handovers enable row level security;
create policy read_own on app.ar_handovers for select using (app.is_member(org_id));

create or replace function app.ar_handover_submit(p_org uuid, p_from uuid, p_to uuid, p_supervisor uuid, p_note text)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare v_id uuid; v_snap jsonb;
begin
  perform app.require_role(p_org, 'admin', 'manager', 'sales_manager', 'country_manager');
  if p_from is null or p_to is null then raise exception 'VALIDATION: 选交出的人和接任的人'; end if;
  if p_from = p_to then raise exception 'VALIDATION: 不能交给自己'; end if;
  if not exists (select 1 from app.employees where id = p_to and org_id = p_org and active) then raise exception 'VALIDATION: 接任的人要是在职员工'; end if;
  if exists (select 1 from app.ar_handovers where org_id = p_org and from_employee_id = p_from and status = 'submitted') then raise exception 'BAD_STATE: 这个人已经有一张交接在等审核'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('customer_id', c.id, 'code', c.code, 'name', c.name, 'due', coalesce(b.balance, 0),
      'oldest_days', (select max(current_date - t.first_shipped_at::date) from app.v_deal_due t where t.customer_id = c.id and t.currency = 'XOF' and t.due > 0),
      'last_statement', (select max(s.as_of) from app.ar_statements s where s.customer_id = c.id),
      'statement_confirmed', (select max(s.as_of) from app.ar_statements s where s.customer_id = c.id and s.status = 'confirmed'),
      'collections', (select count(*) from app.ar_collections k where k.customer_id = c.id)) order by coalesce(b.balance, 0) desc), '[]')
    into v_snap from app.customers c left join app.v_customer_balance b on b.customer_id = c.id and b.currency = 'XOF'
    where c.org_id = p_org and c.owner_employee_id = p_from;
  insert into app.ar_handovers (org_id, from_employee_id, to_employee_id, supervisor_employee_id, note, snapshot, created_by)
  values (p_org, p_from, p_to, p_supervisor, nullif(trim(coalesce(p_note, '')), ''), v_snap, app.uid()) returning id into v_id;
  perform app.audit(p_org, 'ar_handover_submit', 'ar_handovers', v_id, jsonb_build_object('from', p_from, 'to', p_to, 'customers', jsonb_array_length(v_snap)));
  return v_id;
end $$;

create or replace function app.ar_handover_decide(p_id uuid, p_ok boolean, p_note text)
returns void language plpgsql security definer set search_path = app, public as $$
declare h app.ar_handovers;
begin
  select * into h from app.ar_handovers where id = p_id for update;
  if h.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(h.org_id, 'admin', 'country_manager');
  if h.status <> 'submitted' then raise exception 'BAD_STATE: 这张交接已经审过了'; end if;
  if not p_ok and coalesce(trim(p_note), '') = '' then raise exception 'VALIDATION: 不通过要写哪里没交清'; end if;
  if p_ok then
    perform set_config('app.owner_note', '应收交接', true);
    update app.customers set owner_employee_id = h.to_employee_id, updated_at = now() where org_id = h.org_id and owner_employee_id = h.from_employee_id;
    update app.inquiries set owner_employee_id = h.to_employee_id where org_id = h.org_id and owner_employee_id = h.from_employee_id and status in ('new', 'contacted', 'quoted');
  end if;
  update app.ar_handovers set status = case when p_ok then 'approved' else 'rejected' end, decided_by = app.uid(), decided_at = now(), decide_note = nullif(trim(coalesce(p_note, '')), '') where id = p_id;
  perform app.audit(h.org_id, 'ar_handover_decide', 'ar_handovers', p_id, jsonb_build_object('ok', p_ok, 'note', p_note));
end $$;

-- ⑥ 月度扣款测算快照（只中方看）：每月存一份，下个月和上个月比，多扣的退、少扣的补
create table if not exists app.ar_penalty_snaps (
  org_id uuid not null references app.orgs(id), month date not null, data jsonb not null,
  created_by uuid, created_at timestamptz not null default now(), primary key (org_id, month));
alter table app.ar_penalty_snaps enable row level security;
create policy read_admin on app.ar_penalty_snaps for select using (app.has_role(org_id, array['admin']::app.role_name[]));

create or replace function app.ar_penalty_save(p_org uuid, p_month date, p_data jsonb)
returns void language plpgsql security definer set search_path = app, public as $$
begin
  perform app.require_role(p_org, 'admin');
  insert into app.ar_penalty_snaps (org_id, month, data, created_by) values (p_org, date_trunc('month', p_month)::date, p_data, app.uid())
  on conflict (org_id, month) do update set data = excluded.data, created_by = excluded.created_by, created_at = now();
  perform app.audit(p_org, 'ar_penalty_save', 'ar_penalty_snaps', null, jsonb_build_object('month', p_month, 'total', p_data->'total'));
end $$;

-- 应收看板一次取齐：每位客户的备案 / 额度 / 账期 / 累计 / 没收清的每张单（账龄从这来）/ 最近一次对账和催收
create or replace function app.ar_board(p_org uuid)
returns table (id uuid, code text, name text, city text, country text, tier app.customer_tier, owner_id uuid, owner text, whatsapp_group text,
  hq_filing text, hq_filed_on date, credit_limit numeric, credit_days int, has_agreement boolean, agreement_basis text,
  total numeric, paid numeric, returned numeric, due numeric, deals jsonb,
  last_statement date, last_statement_status text, last_confirmed date, last_collect date, promise_on date, promise_amount numeric)
language plpgsql stable security definer set search_path = app, public as $$
#variable_conflict use_column
begin
  perform app.require_role(p_org, 'admin', 'finance', 'manager', 'sales_manager', 'country_manager', 'hotline', 'sales');
  return query
  select c.id, c.code, c.name, c.city, c.country, c.tier, c.owner_employee_id, coalesce(e.short_name, e.full_name), c.whatsapp_group,
    c.hq_filing, c.hq_filed_on, c.credit_limit, c.credit_days, c.has_agreement, c.agreement_basis,
    coalesce(b.total_sold, 0), coalesce(b.total_paid, 0), coalesce(b.total_returned, 0), coalesce(b.balance, 0),
    coalesce((select jsonb_agg(jsonb_build_object('deal_id', t.deal_id, 'biz_no', d.biz_no, 'due', t.due, 'first_shipped_at', t.first_shipped_at) order by t.first_shipped_at)
              from app.v_deal_due t join app.deals d on d.id = t.deal_id where t.customer_id = c.id and t.currency = 'XOF' and t.due > 0), '[]'::jsonb),
    st.as_of, st.status, (select max(s.as_of) from app.ar_statements s where s.customer_id = c.id and s.status = 'confirmed'),
    k.on_date, k.promise_on, k.promise_amount
  from app.customers c
  left join app.v_customer_balance b on b.customer_id = c.id and b.currency = 'XOF'
  left join app.employees e on e.id = c.owner_employee_id
  left join lateral (select s.as_of, s.status from app.ar_statements s where s.customer_id = c.id order by s.as_of desc, s.created_at desc limit 1) st on true
  left join lateral (select x.on_date, x.promise_on, x.promise_amount from app.ar_collections x where x.customer_id = c.id order by x.on_date desc, x.created_at desc limit 1) k on true
  where c.org_id = p_org and c.status = 'active';
end $$;

revoke all on function app.set_customer_filing(uuid, text, text, jsonb, date), app.set_customer_agreement(uuid, boolean, text), app.set_customer_group(uuid, text),
  app.ar_statement_batch(uuid, date, jsonb), app.ar_statement_mark(uuid, text, text, text), app.ar_collection_add(uuid, jsonb),
  app.ar_handover_submit(uuid, uuid, uuid, uuid, text), app.ar_handover_decide(uuid, boolean, text), app.ar_penalty_save(uuid, date, jsonb), app.ar_board(uuid) from public;
grant execute on function app.set_customer_filing(uuid, text, text, jsonb, date), app.set_customer_agreement(uuid, boolean, text), app.set_customer_group(uuid, text),
  app.ar_statement_batch(uuid, date, jsonb), app.ar_statement_mark(uuid, text, text, text), app.ar_collection_add(uuid, jsonb),
  app.ar_handover_submit(uuid, uuid, uuid, uuid, text), app.ar_handover_decide(uuid, boolean, text), app.ar_penalty_save(uuid, date, jsonb), app.ar_board(uuid) to authenticated;
grant select on app.ar_statements, app.ar_collections, app.ar_handovers, app.ar_penalty_snaps to authenticated;
