-- 12-16 Frank（628 / 629 / 632 / 633 / 634）：FOB 分批发货 + 运费摊到每片 + 两本账（货款按单的币种、运费一律西法）
--   运费 = 代客户垫付（到港物流费 / 感谢费 / 货车到仓运费…）：不算销售额、不算毛利；每片运费 = 运费合计 ÷ 整单片数，客户欠的运费 = 每片运费 × 已发片数。
--   后加的运费项自动重算，前面已发批次的差额直接体现在客户的西法余额里。
-- 只加不改：新表 + 新函数；老表、老函数除 dash_rows（让按批改的售价进销售额）外都不动。

create table if not exists app.logi_contacts (
  id uuid primary key default gen_random_uuid(), org_id uuid not null,
  company text not null, name text, phone text, role text, note text, active boolean not null default true,
  created_by uuid, created_at timestamptz not null default now());
alter table app.logi_contacts enable row level security;
create policy logi_contacts_read on app.logi_contacts for select using (app.is_member(org_id));
grant select on app.logi_contacts to authenticated;

create table if not exists app.fob_logi (
  project_id uuid primary key references app.fob_projects(id), org_id uuid not null,
  contact_id uuid references app.logi_contacts(id), pickup_way text, steps jsonb not null default '{}', note text,
  updated_by uuid, updated_at timestamptz not null default now());
alter table app.fob_logi enable row level security;
create policy fob_logi_read on app.fob_logi for select using (app.is_member(org_id));
grant select on app.fob_logi to authenticated;

create table if not exists app.customer_couriers (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, customer_id uuid not null references app.customers(id),
  name text not null, phone text, is_default boolean not null default false, note text, active boolean not null default true,
  created_by uuid, created_at timestamptz not null default now());
alter table app.customer_couriers enable row level security;
create policy customer_couriers_read on app.customer_couriers for select using (app.is_member(org_id));
grant select on app.customer_couriers to authenticated;

create table if not exists app.fob_fees (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, project_id uuid not null references app.fob_projects(id),
  kind text not null, amount numeric not null check (amount > 0), on_date date not null default current_date,
  payee text, proof text, note text, move_id uuid references app.cash_moves(id),
  status text not null default 'active', void_note text, created_by uuid, created_at timestamptz not null default now());
create index if not exists fob_fees_project on app.fob_fees(project_id);
alter table app.fob_fees enable row level security;
create policy fob_fees_read on app.fob_fees for select using (app.sees_cust_money(org_id, (select f.customer_id from app.fob_projects f where f.id = project_id)));
grant select on app.fob_fees to authenticated;

create table if not exists app.fob_fee_pays (
  id uuid primary key default gen_random_uuid(), org_id uuid not null, project_id uuid not null references app.fob_projects(id),
  amount numeric not null check (amount > 0), on_date date not null default current_date, account_id uuid, move_id uuid,
  proof text, note text, status text not null default 'active', created_by uuid, created_at timestamptz not null default now());
create index if not exists fob_fee_pays_project on app.fob_fee_pays(project_id);
alter table app.fob_fee_pays enable row level security;
create policy fob_fee_pays_read on app.fob_fee_pays for select using (app.sees_cust_money(org_id, (select f.customer_id from app.fob_projects f where f.id = project_id)));
grant select on app.fob_fee_pays to authenticated;

-- 每一批出库的补充：按批改的售价（只中方）、从哪个入仓号出的
create table if not exists app.fob_ship_extra (
  ship_line_id uuid primary key references app.fob_ship_lines(id), org_id uuid not null,
  unit_price numeric, source text, note text, set_by uuid, set_at timestamptz not null default now());
alter table app.fob_ship_extra enable row level security;
create policy fob_ship_extra_read on app.fob_ship_extra for select using (app.is_member(org_id));
grant select on app.fob_ship_extra to authenticated;

-- ── 物流联系人 / 提货方式 ──
create or replace function app.logi_contact_save(p_org uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = app, public as $$
declare v_id uuid := nullif(p->>'id', '')::uuid;
begin
  perform app.require_role(p_org, 'manager');
  if coalesce(trim(p->>'company'), '') = '' then raise exception 'VALIDATION: 要写物流公司'; end if;
  if v_id is null then
    insert into app.logi_contacts (org_id, company, name, phone, role, note, created_by)
    values (p_org, trim(p->>'company'), nullif(trim(p->>'name'), ''), nullif(trim(p->>'phone'), ''), nullif(trim(p->>'role'), ''), nullif(trim(p->>'note'), ''), app.uid()) returning id into v_id;
  else
    update app.logi_contacts set company = trim(p->>'company'), name = nullif(trim(p->>'name'), ''), phone = nullif(trim(p->>'phone'), ''),
      role = nullif(trim(p->>'role'), ''), note = nullif(trim(p->>'note'), ''), active = coalesce((p->>'active')::boolean, active)
    where id = v_id and org_id = p_org;
  end if;
  perform app.audit(p_org, 'logi_contact_save', 'logi_contacts', v_id, p - 'id');
  return v_id;
end $$;

create or replace function app.fob_logi_set(p_project uuid, p jsonb) returns void
language plpgsql security definer set search_path = app, public as $$
declare f app.fob_projects;
begin
  select * into f from app.fob_projects where id = p_project;
  if f.id is null then raise exception 'NOT_FOUND: 没有这个 FOB 项目'; end if;
  perform app.require_role(f.org_id, 'manager');
  insert into app.fob_logi (project_id, org_id, contact_id, pickup_way, steps, note, updated_by)
  values (p_project, f.org_id, nullif(p->>'contact_id', '')::uuid, nullif(trim(p->>'pickup_way'), ''), coalesce(p->'steps', '{}'::jsonb), nullif(trim(p->>'note'), ''), app.uid())
  on conflict (project_id) do update set contact_id = excluded.contact_id, pickup_way = excluded.pickup_way,
    steps = excluded.steps, note = excluded.note, updated_by = app.uid(), updated_at = now();
  perform app.fob_event(p_project, 'logi', p);
end $$;

-- ── 客户的固定送货员 / 备选 ──
create or replace function app.courier_save(p_customer uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = app, public as $$
declare c app.customers; v_id uuid := nullif(p->>'id', '')::uuid; v_def boolean := coalesce((p->>'is_default')::boolean, false);
begin
  select * into c from app.customers where id = p_customer;
  if c.id is null or not app.is_member(c.org_id) then raise exception 'NOT_FOUND: 没有这个客户'; end if;
  if not coalesce(app.my_cust(c.org_id, c.id), false) then raise exception 'FORBIDDEN: 这个客户不在你名下'; end if;
  if coalesce(trim(p->>'name'), '') = '' then raise exception 'VALIDATION: 要写送货员名字'; end if;
  if v_def then update app.customer_couriers set is_default = false where customer_id = p_customer; end if;
  if v_id is null then
    insert into app.customer_couriers (org_id, customer_id, name, phone, is_default, note, created_by)
    values (c.org_id, p_customer, trim(p->>'name'), nullif(trim(p->>'phone'), ''), v_def or not exists (select 1 from app.customer_couriers where customer_id = p_customer and active), nullif(trim(p->>'note'), ''), app.uid()) returning id into v_id;
  else
    update app.customer_couriers set name = trim(p->>'name'), phone = nullif(trim(p->>'phone'), ''), is_default = v_def,
      note = nullif(trim(p->>'note'), ''), active = coalesce((p->>'active')::boolean, active) where id = v_id and customer_id = p_customer;
  end if;
  perform app.audit(c.org_id, 'courier_save', 'customer_couriers', v_id, p - 'id');
  return v_id;
end $$;

-- ── 运费项（代垫）──
create or replace function app.fob_fee_add(p_project uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = app, public as $$
declare f app.fob_projects; v_id uuid; v_amt numeric := nullif(p->>'amount', '')::numeric; v_mv uuid := nullif(p->>'move_id', '')::uuid;
  v_holder uuid := nullif(p->>'holder_id', '')::uuid; v_on date := coalesce(nullif(p->>'on_date', '')::date, current_date);
begin
  select * into f from app.fob_projects where id = p_project;
  if f.id is null then raise exception 'NOT_FOUND: 没有这个 FOB 项目'; end if;
  perform app.require_role(f.org_id, 'finance');
  if coalesce(trim(p->>'kind'), '') = '' then raise exception 'VALIDATION: 要选是哪一种运费'; end if;
  if coalesce(v_amt, 0) <= 0 then raise exception 'VALIDATION: 金额要大于 0'; end if;
  -- 634：持有人（如 Roland）用手里公司的钱代付 → 同时记一笔他的代付流水（要凭证，等中方核对后从他欠公司的钱里减）
  if v_holder is not null and v_mv is null then
    v_mv := app.holder_expense(f.org_id, jsonb_build_object('holder_id', v_holder, 'amount', v_amt, 'on', v_on,
      'note', f.fob_no || ' ' || trim(p->>'kind') || coalesce(' · ' || nullif(trim(p->>'payee'), ''), ''), 'proof', p->>'proof'));
    update app.cash_moves set flow_class = '代垫运费', biz_type = coalesce(biz_type, '备件'), customer_id = f.customer_id where id = v_mv;
  end if;
  insert into app.fob_fees (org_id, project_id, kind, amount, on_date, payee, proof, note, move_id, created_by)
  values (f.org_id, p_project, trim(p->>'kind'), v_amt, v_on, nullif(trim(p->>'payee'), ''), nullif(p->>'proof', ''), nullif(trim(p->>'note'), ''), v_mv, app.uid()) returning id into v_id;
  perform app.fob_event(p_project, 'fee', jsonb_build_object('kind', trim(p->>'kind'), 'amount', v_amt, 'fee_id', v_id, 'move_id', v_mv));
  return v_id;
end $$;

create or replace function app.fob_fee_void(p_id uuid, p_note text) returns void
language plpgsql security definer set search_path = app, public as $$
declare x app.fob_fees;
begin
  select * into x from app.fob_fees where id = p_id;
  if x.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(x.org_id, 'admin');
  if coalesce(trim(p_note), '') = '' then raise exception 'VALIDATION: 要写为什么作废'; end if;
  update app.fob_fees set status = 'void', void_note = trim(p_note) where id = p_id;
  perform app.fob_event(x.project_id, 'fee_void', jsonb_build_object('fee_id', p_id, 'amount', x.amount, 'note', trim(p_note)));
end $$;

-- 客户付运费（西法）：进资金账户，记在这张 FOB 单的运费账上
create or replace function app.fob_fee_pay(p_project uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = app, public as $$
declare f app.fob_projects; a app.cash_accounts; v_id uuid; v_mv uuid; v_amt numeric := nullif(p->>'amount', '')::numeric;
  v_on date := coalesce(nullif(p->>'on_date', '')::date, current_date); v_proof text := nullif(p->>'proof', '');
begin
  select * into f from app.fob_projects where id = p_project;
  if f.id is null then raise exception 'NOT_FOUND: 没有这个 FOB 项目'; end if;
  perform app.require_role(f.org_id, 'finance');
  if coalesce(v_amt, 0) <= 0 then raise exception 'VALIDATION: 金额要大于 0'; end if;
  if v_proof is null then raise exception 'VALIDATION: 收款必须有付款凭证（现金也要拍照）'; end if;
  select * into a from app.cash_accounts where id = nullif(p->>'account_id', '')::uuid and org_id = f.org_id and active;
  if a.id is null then raise exception 'VALIDATION: 要选收进哪个资金账户'; end if;
  if a.currency <> 'XOF' then raise exception 'VALIDATION: 运费只收西法，账户币种是 %', a.currency; end if;
  insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status, customer_id, proof, note, created_by, biz_type, flow_class)
  values (f.org_id, a.id, 'deposit', v_amt, v_on, 'claimed', f.customer_id, v_proof, f.fob_no || ' 运费', app.uid(), '备件', '收回代垫运费') returning id into v_mv;
  insert into app.fob_fee_pays (org_id, project_id, amount, on_date, account_id, move_id, proof, note, created_by)
  values (f.org_id, p_project, v_amt, v_on, a.id, v_mv, v_proof, nullif(trim(p->>'note'), ''), app.uid()) returning id into v_id;
  perform app.fob_event(p_project, 'fee_payment', jsonb_build_object('amount', v_amt, 'account', a.name));
  return v_id;
end $$;

-- 按批改售价 / 记从哪个入仓号出的（售价只有中方能改，留痕）
create or replace function app.fob_ship_set(p_ship uuid, p jsonb) returns void
language plpgsql security definer set search_path = app, public as $$
declare s app.fob_ship_lines; f app.fob_projects; v_price numeric := nullif(p->>'unit_price', '')::numeric;
begin
  select * into s from app.fob_ship_lines where id = p_ship;
  if s.id is null then raise exception 'NOT_FOUND'; end if;
  select * into f from app.fob_projects where id = s.project_id;
  if p ? 'unit_price' then perform app.require_role(f.org_id, 'admin'); else perform app.require_role(f.org_id, 'manager'); end if;
  if v_price is not null and v_price < 0 then raise exception 'VALIDATION: 单价不能是负数'; end if;
  insert into app.fob_ship_extra (ship_line_id, org_id, unit_price, source, note, set_by)
  values (p_ship, f.org_id, v_price, nullif(trim(p->>'source'), ''), nullif(trim(p->>'note'), ''), app.uid())
  on conflict (ship_line_id) do update set
    unit_price = case when p ? 'unit_price' then excluded.unit_price else app.fob_ship_extra.unit_price end,
    source = case when p ? 'source' then excluded.source else app.fob_ship_extra.source end,
    note = coalesce(excluded.note, app.fob_ship_extra.note), set_by = app.uid(), set_at = now();
  perform app.fob_event(s.project_id, 'ship_set', p || jsonb_build_object('ship_line_id', p_ship, 'qty', s.qty));
end $$;

-- ── 两本账：每张 FOB 单的货款（单的币种）和运费（西法）──
create or replace function app.fob_money(p_org uuid)
returns table(project_id uuid, customer_id uuid, qty_total numeric, qty_shipped numeric, goods_total numeric, goods_due numeric, goods_paid numeric,
  fee_total numeric, fee_pc numeric, fee_due numeric, fee_paid numeric)
language plpgsql stable security definer set search_path = app, public as $$
begin
  perform app.require_role(p_org, 'finance');
  return query
  select f.id, f.customer_id, q.qty::numeric, coalesce(sh.qty, 0)::numeric, q.total::numeric, coalesce(sh.val, 0)::numeric,
    coalesce((select sum(fp.amount) from app.fob_payments fp where fp.project_id = f.id), 0)::numeric,
    fe.total::numeric, (case when q.qty > 0 then fe.total / q.qty else 0 end)::numeric,
    round(case when q.qty > 0 then fe.total / q.qty * coalesce(sh.qty, 0) else 0 end)::numeric,
    coalesce((select sum(y.amount) from app.fob_fee_pays y where y.project_id = f.id and y.status = 'active'), 0)::numeric
  from app.fob_projects f
  cross join lateral (select coalesce(sum(l.qty), 0) as qty, coalesce(sum(l.qty * coalesce(l.unit_price, 0)), 0) as total from app.fob_lines l where l.project_id = f.id) q
  cross join lateral (select coalesce(sum(e.amount), 0) as total from app.fob_fees e where e.project_id = f.id and e.status = 'active') fe
  left join lateral (select sum(s.qty) as qty, sum(s.qty * coalesce(x.unit_price, l.unit_price, 0)) as val
    from app.fob_ship_lines s join app.fob_lines l on l.id = s.line_id left join app.fob_ship_extra x on x.ship_line_id = s.id where s.project_id = f.id) sh on true
  where f.org_id = p_org;
end $$;

-- 对账单（照 Frank 12-16 的表）：一行 = 一批出库的一个型号
create or replace function app.fob_statement(p_org uuid, p_customer uuid default null)
returns table(ship_line_id uuid, project_id uuid, fob_no text, customer_id uuid, customer_name text, currency text, shipped_on date, model text, qty numeric,
  tracking text, unit_price numeric, total numeric, fee numeric, source text, price_changed boolean)
language plpgsql stable security definer set search_path = app, public as $$
begin
  perform app.require_role(p_org, 'finance');
  return query
  select s.id, f.id, f.fob_no, f.customer_id, c.name, f.currency::text, s.shipped_on, coalesce(p.model, l.model), s.qty::numeric, f.tracking,
    coalesce(x.unit_price, l.unit_price, 0)::numeric, (s.qty * coalesce(x.unit_price, l.unit_price, 0))::numeric,
    round(case when m.qty_total > 0 then m.fee_total / m.qty_total * s.qty else 0 end)::numeric, x.source,
    (x.unit_price is not null and x.unit_price is distinct from l.unit_price)
  from app.fob_ship_lines s
  join app.fob_projects f on f.id = s.project_id and f.org_id = p_org
  join app.fob_lines l on l.id = s.line_id
  join app.customers c on c.id = f.customer_id
  left join app.products p on p.id = l.product_id
  left join app.fob_ship_extra x on x.ship_line_id = s.id
  join app.fob_money(p_org) m on m.project_id = f.id
  where p_customer is null or f.customer_id = p_customer
  order by s.shipped_on, f.fob_no, s.created_at;
end $$;

-- ── 629：记一笔 FOB 客户的钱，系统自动冲 ──
--   what = goods（货款，按单的币种）/ fee（运费，西法）；targets 空 = 自动冲最老的；也可以指定一张或几张 [{project_id, amount}]
create or replace function app.fob_receipt(p_org uuid, p_customer uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare v_what text := coalesce(nullif(p->>'what', ''), 'goods'); v_left numeric := nullif(p->>'amount', '')::numeric; v_out jsonb := '[]';
  r record; v_use numeric; v_last uuid; a app.cash_accounts; t jsonb; v_base jsonb := p - 'targets' - 'what' - 'amount';
begin
  perform app.require_role(p_org, 'finance');
  if v_what not in ('goods', 'fee') then raise exception 'VALIDATION: 要选冲货款还是冲运费'; end if;
  if coalesce(v_left, 0) <= 0 then raise exception 'VALIDATION: 金额要大于 0'; end if;
  select * into a from app.cash_accounts where id = nullif(p->>'account_id', '')::uuid and org_id = p_org and active;
  if a.id is null then raise exception 'VALIDATION: 要选收进哪个资金账户'; end if;
  if jsonb_typeof(p->'targets') = 'array' and jsonb_array_length(p->'targets') > 0 then
    if (select sum((x->>'amount')::numeric) from jsonb_array_elements(p->'targets') x) <> v_left then raise exception 'VALIDATION: 分到各单的钱加起来要等于这笔收款'; end if;
    for t in select * from jsonb_array_elements(p->'targets') loop
      if not exists (select 1 from app.fob_projects f where f.id = (t->>'project_id')::uuid and f.org_id = p_org and f.customer_id = p_customer) then raise exception 'VALIDATION: 指定的单不是这个客户的'; end if;
      v_use := (t->>'amount')::numeric; continue when coalesce(v_use, 0) <= 0;
      if v_what = 'goods' then perform app.record_fob_payment2((t->>'project_id')::uuid, v_base || jsonb_build_object('amount', v_use, 'kind', 'balance'));
      else perform app.fob_fee_pay((t->>'project_id')::uuid, v_base || jsonb_build_object('amount', v_use)); end if;
      v_out := v_out || jsonb_build_object('project_id', t->>'project_id', 'amount', v_use);
    end loop;
    return v_out;
  end if;
  for r in
    select f.id, f.fob_no, f.currency::text as currency,
      case when v_what = 'goods' then greatest(greatest(m.goods_total, m.goods_due) - m.goods_paid, 0) else greatest(m.fee_due - m.fee_paid, 0) end as due, m.goods_paid
    from app.fob_projects f join app.fob_money(p_org) m on m.project_id = f.id
    where f.org_id = p_org and f.customer_id = p_customer and f.status <> 'cancelled' and (v_what = 'fee' or f.currency::text = a.currency)
    order by f.created_at
  loop
    v_last := r.id; exit when v_left <= 0; continue when r.due <= 0;
    v_use := least(v_left, r.due);
    if v_what = 'goods' then perform app.record_fob_payment2(r.id, v_base || jsonb_build_object('amount', v_use, 'kind', case when r.goods_paid = 0 then 'deposit' else 'balance' end));
    else perform app.fob_fee_pay(r.id, v_base || jsonb_build_object('amount', v_use)); end if;
    v_out := v_out || jsonb_build_object('project_id', r.id, 'fob_no', r.fob_no, 'amount', v_use); v_left := v_left - v_use;
  end loop;
  if v_last is null then raise exception 'VALIDATION: 这个客户没有%的 FOB 单', case when v_what = 'goods' then '这个币种' else '' end; end if;
  if v_left > 0 then   -- 多出来的：记在最新那张单上，当预付
    if v_what = 'goods' then perform app.record_fob_payment2(v_last, v_base || jsonb_build_object('amount', v_left, 'kind', 'other', 'note', '多付 · 预付'));
    else perform app.fob_fee_pay(v_last, v_base || jsonb_build_object('amount', v_left, 'note', '多付 · 预付')); end if;
    v_out := v_out || jsonb_build_object('project_id', v_last, 'amount', v_left, 'extra', true);
  end if;
  return v_out;
end $$;

-- 经营总览的 FOB 销售额：按批改过售价的，用改后的价
do $$ declare d text;
begin
  select pg_get_functiondef('app.dash_rows(uuid)'::regprocedure) into d;
  if position('fob_ship_extra' in d) = 0 then
    d := replace(d, 'coalesce(l.unit_price, 0)', 'coalesce(sx.unit_price, l.unit_price, 0)');
    d := replace(d, 'join app.fob_lines l on l.id = s.line_id', 'join app.fob_lines l on l.id = s.line_id left join app.fob_ship_extra sx on sx.ship_line_id = s.id');
    execute d;
  end if;
end $$;

revoke all on function app.logi_contact_save(uuid, jsonb), app.fob_logi_set(uuid, jsonb), app.courier_save(uuid, jsonb), app.fob_fee_add(uuid, jsonb), app.fob_fee_void(uuid, text),
  app.fob_fee_pay(uuid, jsonb), app.fob_ship_set(uuid, jsonb), app.fob_money(uuid), app.fob_statement(uuid, uuid), app.fob_receipt(uuid, uuid, jsonb) from public;
grant execute on function app.logi_contact_save(uuid, jsonb), app.fob_logi_set(uuid, jsonb), app.courier_save(uuid, jsonb), app.fob_fee_add(uuid, jsonb), app.fob_fee_void(uuid, text),
  app.fob_fee_pay(uuid, jsonb), app.fob_ship_set(uuid, jsonb), app.fob_money(uuid), app.fob_statement(uuid, uuid), app.fob_receipt(uuid, uuid, jsonb) to authenticated;
