-- 0121 回收客户并入客户档案 + 销售员 / 回收员只看自己名下的客户（Frank 12-03）
-- 1) 回收那边的成交情况记在客户上：原回收编码（CIRC…，只作备注）、回收单数 / 件数 / 第一次和最近一次成交
--    「是否成交」= 正式客户（买过备件）或 回收单数 > 0；来源 source = 'recycle' 就是「回收来源」
-- 2) 离职的人名下的客户进「待认领」：owner 空、former_owner 记原来是谁
alter table app.customers
  add column if not exists recycle_code text,
  add column if not exists recycle_orders int not null default 0,
  add column if not exists recycle_qty int not null default 0,
  add column if not exists recycle_first date,
  add column if not exists recycle_last date,
  add column if not exists former_owner text;

-- 3) 只挂「销售员 / 回收员」岗位的人：只看得到归属自己的客户（主管、热线、中方、财务、仓库照旧看全部）
create or replace function app.cust_scoped(p_org uuid) returns boolean
language sql stable security definer set search_path = app, public as $$
  select exists (select 1 from app.members m
    where m.user_id = app.uid() and m.org_id = p_org and m.active
      and cardinality(m.roles) > 0 and m.roles::text[] <@ array['sales', 'recycler']::text[])
$$;
revoke all on function app.cust_scoped(uuid) from public;
grant execute on function app.cust_scoped(uuid) to authenticated;

drop policy if exists read_own on app.customers;
create policy read_own on app.customers for select
  using (app.is_member(org_id) and (not app.cust_scoped(org_id) or owner_employee_id = app.current_employee(org_id)));

-- 4) 回收员 / 回收主管也能建潜客（建的人就是归属人），也能记拜访；只看自己客户的人只能给自己的客户记
create or replace function app.create_prospect(p_org uuid, p_name text, p_phone text, p_city text, p_extra jsonb default '{}')
returns uuid language plpgsql security definer set search_path = app, public as $$
declare v_id uuid; v_owner uuid; v_tier app.customer_tier; v_shop text;
begin
  perform app.require_role(p_org, 'hotline', 'sales', 'manager', 'sales_manager', 'recycler', 'recycle_manager');
  if coalesce(trim(p_name),'') = '' then raise exception 'VALIDATION: 客户名必填'; end if;
  if coalesce(trim(p_phone),'') <> '' and exists (select 1 from app.customers where org_id = p_org and regexp_replace(phone, '\D', '', 'g') = regexp_replace(p_phone, '\D', '', 'g')) then
    raise exception 'CONFLICT: 这个电话已经有客户档案了';
  end if;
  v_shop := upper(coalesce(p_extra->>'shop_type',''));
  v_tier := case
    when (p_extra->>'tier') in ('S','WHOLESALE','RETAIL','REPAIR') then (p_extra->>'tier')::app.customer_tier
    when v_shop like 'WHOLESALE%' then 'WHOLESALE'::app.customer_tier
    when v_shop like 'RETAIL%' then 'RETAIL'::app.customer_tier
    when v_shop like 'REPAIR%' then 'REPAIR'::app.customer_tier
    else null end;
  select employee_id into v_owner from app.members where user_id = app.uid() and org_id = p_org;
  insert into app.customers (org_id, temp_code, name, city, status, phone, source, owner_employee_id, kind, tier,
    shop_name, market, zone, shop_type, monthly_qty, buys_from, transport, nearby_suppliers, location, shop_photo, note)
  values (p_org, app.next_doc_no(p_org, 'T'), upper(trim(p_name)), nullif(trim(p_city),''), 'prospect', nullif(trim(p_phone),''), coalesce(p_extra->>'source', 'visit'), v_owner,
    coalesce(p_extra->>'kind', case when app.has_role_txt(p_org, array['recycler','recycle_manager']) and not app.has_role_txt(p_org, array['sales','hotline','manager','sales_manager']) then 'recycle' else 'spare' end),
    v_tier, p_extra->>'shop_name', p_extra->>'market', p_extra->>'zone', nullif(p_extra->>'shop_type',''),
    nullif(p_extra->>'monthly_qty','')::int, p_extra->>'buys_from', p_extra->>'transport', p_extra->>'nearby_suppliers',
    p_extra->>'location', p_extra->>'shop_photo', p_extra->>'note')
  returning id into v_id;
  perform app.audit(p_org, 'create_prospect', 'customers', v_id, p_extra);
  return v_id;
end $$;

create or replace function app.log_visit(p_customer uuid, p_result text, p_data jsonb)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare c app.customers; v_id uuid; v_emp uuid;
begin
  select * into c from app.customers where id = p_customer;
  if not found then raise exception 'NOT_FOUND: customer'; end if;
  perform app.require_role(c.org_id, 'hotline', 'sales', 'manager', 'sales_manager', 'recycler', 'recycle_manager');
  select employee_id into v_emp from app.members where user_id = app.uid() and org_id = c.org_id;
  if app.cust_scoped(c.org_id) and c.owner_employee_id is distinct from v_emp then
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
