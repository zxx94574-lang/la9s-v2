-- 0122（Frank 12-03 23:14）
-- 1) 填到一半自动存（不要草稿箱）：每人每种单子（报价 / 拜访 / 询单 / 回访）只有「一张没填完的」，存在服务器，
--    换手机、断网回来接着填；没填完不能开下一张，要么填完提交，要么作废（写原因，进操作记录）。
-- 2) 拜访 / 热线回访 当场生成询单，询单和拜访 / 回访互相挂上。
-- 3) 谁能看谁的按岗位定：底层只看自己的，主管看手下那一类岗位的，其余看全部；客户、拜访、回访、询单都一样。
-- 4) 回收员 / 回收主管能建询单。

-- ── 1) 没填完的那一张 ──
create table if not exists app.form_wip (
  org_id uuid not null references app.orgs(id),
  user_id uuid not null,
  kind text not null check (kind in ('quote', 'visit', 'inquiry', 'call')),
  data jsonb,                       -- null = 没有进行中的（提交了 / 作废了）
  updated_at timestamptz not null default now(),
  voided_at timestamptz, void_reason text,
  primary key (org_id, user_id, kind)
);
alter table app.form_wip enable row level security;
create policy read_own on app.form_wip for select using (user_id = app.uid());

create or replace function app.wip_save(p_org uuid, p_kind text, p_data jsonb)
returns timestamptz language plpgsql security definer set search_path = app, public as $$
declare v_at timestamptz := now();
begin
  if not app.is_member(p_org) then raise exception 'PERMISSION_DENIED'; end if;
  insert into app.form_wip (org_id, user_id, kind, data, updated_at) values (p_org, app.uid(), p_kind, p_data, v_at)
  on conflict (org_id, user_id, kind) do update set data = excluded.data, updated_at = v_at, voided_at = null, void_reason = null;
  return v_at;
end $$;

-- 提交成功后清掉（不记原因）；作废要原因，进操作记录
create or replace function app.wip_clear(p_org uuid, p_kind text, p_reason text default null)
returns void language plpgsql security definer set search_path = app, public as $$
declare v_old jsonb;
begin
  if not app.is_member(p_org) then raise exception 'PERMISSION_DENIED'; end if;
  select data into v_old from app.form_wip where org_id = p_org and user_id = app.uid() and kind = p_kind;
  update app.form_wip set data = null, updated_at = now(),
    voided_at = case when p_reason is not null then now() end, void_reason = nullif(trim(coalesce(p_reason, '')), '')
  where org_id = p_org and user_id = app.uid() and kind = p_kind;
  if p_reason is not null and v_old is not null then
    perform app.audit(p_org, 'wip_void', 'form_wip', null, jsonb_build_object('kind', p_kind, 'reason', p_reason, 'data', v_old));
  end if;
end $$;

-- ── 2) 询单挂拜访 / 回访 ──
alter table app.inquiries add column if not exists visit_id uuid references app.visits(id);
alter table app.inquiries add column if not exists hotline_call_id uuid references app.hotline_calls(id);
alter table app.visits add column if not exists inquiry_id uuid references app.inquiries(id);
alter table app.hotline_calls add column if not exists inquiry_id uuid references app.inquiries(id);

-- 建询单（员工）：回收员也能建；只看自己客户的人只能给自己的客户建
create or replace function app.submit_inquiry(p_org uuid, p_customer uuid, p_lines jsonb, p_note text default null)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare c app.customers; me uuid := app.current_employee(p_org); v_id uuid;
begin
  perform app.require_role(p_org, 'sales', 'sales_manager', 'hotline', 'manager', 'recycler', 'recycle_manager');
  select * into c from app.customers where id = p_customer and org_id = p_org;
  if not found then raise exception 'NOT_FOUND: 先选客户'; end if;
  if not app.sees_emp(p_org, c.owner_employee_id) and not (c.status = 'prospect' and c.owner_employee_id is null) then
    raise exception 'PERMISSION_DENIED: 这个客户不在你名下，只能看不能接单；要接请中方把客户划给你';
  end if;
  insert into app.inquiries (org_id, iq_no, source, customer_id, lines, note, owner_employee_id, created_by)
  values (p_org, app.next_iq_no(p_org), 'staff', p_customer, app.clean_inq_lines(p_lines), nullif(trim(coalesce(p_note, '')), ''), coalesce(c.owner_employee_id, me), app.uid())
  returning id into v_id;
  return v_id;
end $$;

-- 把询单和「我刚记的」拜访 / 回访挂上（同一个客户、30 分钟内、我记的最新一条）
create or replace function app.inquiry_link(p_inq uuid, p_from text)
returns void language plpgsql security definer set search_path = app, public as $$
declare i app.inquiries; v uuid;
begin
  select * into i from app.inquiries where id = p_inq;
  if not found or i.created_by is distinct from app.uid() or not app.is_member(i.org_id) then raise exception 'NOT_FOUND'; end if;
  if p_from = 'visit' then
    select id into v from app.visits where customer_id = i.customer_id and by_user = app.uid() and at > now() - interval '30 minutes' order by at desc limit 1;
    if v is not null then update app.inquiries set visit_id = v where id = p_inq; update app.visits set inquiry_id = p_inq where id = v; end if;
  elsif p_from = 'call' then
    select id into v from app.hotline_calls where customer_id = i.customer_id and by_user = app.uid() and at > now() - interval '30 minutes' order by at desc limit 1;
    if v is not null then update app.inquiries set hotline_call_id = v where id = p_inq; update app.hotline_calls set inquiry_id = p_inq where id = v; end if;
  end if;
end $$;

-- ── 3) 谁能看谁的（按岗位定，不按人定：换岗 / 升降职只改员工档案的「系统岗位」，权限跟着变）──
-- 底层（销售员、回收员）：只看自己的；
-- 主管：自己的 + 手下那一类岗位的人的 + 还没归属的（销售主管管销售员，回收主管管回收员）；
-- 其余（中方、国家经理、经理、热线、财务…）：看全部。
-- 「手下」= 员工档案的系统岗位或额外岗位是那一类的人。
create or replace function app.cust_scoped(p_org uuid) returns boolean
language sql stable security definer set search_path = app, public as $$
  select exists (select 1 from app.members m
    where m.user_id = app.uid() and m.org_id = p_org and m.active
      and cardinality(m.roles) > 0 and m.roles::text[] <@ array['sales', 'recycler', 'sales_manager', 'recycle_manager']::text[])
$$;

create or replace function app.emp_roles(p_org uuid, p_emp uuid) returns text[]
language sql stable security definer set search_path = app, public as $$
  select coalesce(array_agg(distinct r), '{}') from (
    select unnest(m.roles)::text r from app.members m where m.org_id = p_org and m.employee_id = p_emp
    union select e.sys_role::text from app.employees e where e.id = p_emp and e.sys_role is not null) x
$$;

create or replace function app.sees_emp(p_org uuid, p_emp uuid) returns boolean
language plpgsql stable security definer set search_path = app, public as $$
declare me uuid; mine text[]; theirs text[];
begin
  if not app.cust_scoped(p_org) then return true; end if;
  me := app.current_employee(p_org);
  if p_emp is not null and p_emp = me then return true; end if;
  select m.roles::text[] into mine from app.members m where m.user_id = app.uid() and m.org_id = p_org and m.active;
  if not (mine && array['sales_manager', 'recycle_manager']) then return false; end if;
  if p_emp is null then return true; end if;
  theirs := app.emp_roles(p_org, p_emp);
  return ('sales_manager' = any(mine) and theirs && array['sales', 'sales_manager'])
      or ('recycle_manager' = any(mine) and theirs && array['recycler', 'recycle_manager']);
end $$;

create or replace function app.my_cust(p_org uuid, p_cust uuid) returns boolean
language sql stable security definer set search_path = app, public as $$
  select not app.cust_scoped(p_org)
    or exists (select 1 from app.customers c where c.id = p_cust and app.sees_emp(p_org, c.owner_employee_id))
$$;

alter policy read_own on app.customers using (app.is_member(org_id) and app.sees_emp(org_id, owner_employee_id));
alter policy read_own on app.visits using (app.is_member(org_id) and (app.my_cust(org_id, customer_id) or app.sees_emp(org_id, employee_id)));
alter policy read_own on app.hotline_calls using (app.is_member(org_id) and (app.my_cust(org_id, customer_id) or app.sees_emp(org_id, staff_employee_id)));
alter policy read_own on app.inquiries using ((app.is_member(org_id) and (not app.cust_scoped(org_id) or app.my_cust(org_id, customer_id) or created_by = app.uid() or app.sees_emp(org_id, owner_employee_id)))
  or customer_id = (select customer_id from app.portal_me()));

-- 记拜访：只能给自己看得见的客户记（主管能给手下的客户记）
create or replace function app.log_visit(p_customer uuid, p_result text, p_data jsonb)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare c app.customers; v_id uuid; v_emp uuid;
begin
  select * into c from app.customers where id = p_customer;
  if not found then raise exception 'NOT_FOUND: customer'; end if;
  perform app.require_role(c.org_id, 'hotline', 'sales', 'manager', 'sales_manager', 'recycler', 'recycle_manager');
  select employee_id into v_emp from app.members where user_id = app.uid() and org_id = c.org_id;
  if not app.sees_emp(c.org_id, c.owner_employee_id) then
    raise exception 'FORBIDDEN: 只能给自己名下的客户记拜访';
  end if;
  if coalesce(p_data->>'photo','') = '' then raise exception 'VALIDATION: 拜访要拍门店照片'; end if;
  insert into app.visits (org_id, customer_id, by_user, employee_id, photo, location, activity, products_wanted, monthly_qty, buys_from,
    transport, nearby_suppliers, result, note, next_follow_on)
  values (c.org_id, p_customer, app.uid(), v_emp, p_data->>'photo', p_data->>'location', p_data->>'activity', p_data->>'products_wanted',
    nullif(p_data->>'monthly_qty','')::int, p_data->>'buys_from', p_data->>'transport', p_data->>'nearby_suppliers',
    p_result, nullif(trim(p_data->>'note'),''), nullif(p_data->>'next_follow_on','')::date)
  returning id into v_id;
  update app.customers set shop_photo = coalesce(shop_photo, p_data->>'photo'), monthly_qty = coalesce(nullif(p_data->>'monthly_qty','')::int, monthly_qty),
    buys_from = coalesce(p_data->>'buys_from', buys_from), transport = coalesce(p_data->>'transport', transport),
    city = coalesce(nullif(p_data->>'city',''), city), zone = coalesce(nullif(p_data->>'zone',''), zone), market = coalesce(nullif(p_data->>'market',''), market)
  where id = p_customer;
  return v_id;
end $$;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on app.form_wip to authenticated;
    revoke all on function app.wip_save(uuid, text, jsonb), app.wip_clear(uuid, text, text), app.inquiry_link(uuid, text), app.my_cust(uuid, uuid), app.sees_emp(uuid, uuid), app.emp_roles(uuid, uuid) from public;
    grant execute on function app.wip_save(uuid, text, jsonb), app.wip_clear(uuid, text, text), app.inquiry_link(uuid, text), app.my_cust(uuid, uuid), app.sees_emp(uuid, uuid), app.emp_roles(uuid, uuid) to authenticated;
  end if;
end $$;
