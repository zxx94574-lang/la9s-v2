-- 0128 按账号 / 岗位收窄能看到的（Frank 12-04 11:17，待改 560）
--   · 执行层（销售员 / 热线 / 库管员 / 回收员）：打卡、请假、迟到说明、申诉只看自己的；指令只看派给自己的；询单只看自己建的 + 自己客户的
--   · 订单：执行层只看自己经手 / 参与的（建单、归属、找货、复核、做过任何一步），外加岗位当前要做的（热线 = 待确认的报价；库管员 = 还没出完货、没指定别人的）；
--     仓库主管 / 销售主管 / 回收主管：当月的 + 所有还没完结的 + 自己参与过的；以前完结的只有中方 / 国家经理 / 财务等看得到
--   · 培训 SOP：只看自己岗位那一类 + 全员（销售主管 / 仓库主管分开）
--   · 身上挂着「不受限」的岗位（中方、国家经理、财务、国内岗位…）就不收窄
create index if not exists audit_log_entity_user on app.audit_log (entity_id, user_id);
create index if not exists deal_events_deal_user on app.deal_events (deal_id, user_id);

create or replace function app.my_roles(p_org uuid) returns text[]
language sql stable security definer set search_path = app, public as $$
  select coalesce((select m.roles::text[] from app.members m where m.user_id = app.uid() and m.org_id = p_org and m.active limit 1), '{}')
$$;

-- 只有执行层岗位（一个不受限的岗位都没有）
create or replace function app.exec_only(p_org uuid) returns boolean
language sql stable security definer set search_path = app, public as $$
  select cardinality(r) > 0 and r <@ array['sales', 'hotline', 'picker', 'recycler']::text[] from (select app.my_roles(p_org) r) x
$$;
-- 订单要收窄的岗位（执行层 + 三个主管）
create or replace function app.deal_scoped(p_org uuid) returns boolean
language sql stable security definer set search_path = app, public as $$
  select cardinality(r) > 0 and r <@ array['sales', 'hotline', 'picker', 'recycler', 'manager', 'sales_manager', 'recycle_manager']::text[] from (select app.my_roles(p_org) r) x
$$;

create or replace function app.sees_deal(p_org uuid, p_deal uuid, p_created_by uuid, p_created_at timestamptz, p_status text,
    p_owner uuid, p_picker uuid, p_assignee uuid, p_customer uuid) returns boolean
language plpgsql stable security definer set search_path = app, public as $$
declare r text[]; me uuid;
begin
  if not app.is_member(p_org) then return false; end if;
  if not app.deal_scoped(p_org) then return true; end if;
  r := app.my_roles(p_org); me := app.current_employee(p_org);
  if p_created_by = app.uid() or (me is not null and me in (p_owner, p_picker, p_assignee)) then return true; end if;
  if r && array['manager', 'sales_manager', 'recycle_manager'] then
    if p_created_at >= date_trunc('month', now()) or p_status not in ('shipped', 'cancelled') then return true; end if;
  end if;
  if 'hotline' = any(r) and p_status = 'quoted' then return true; end if;
  if 'picker' = any(r) and p_status in ('hotline_ok', 'picking', 'picked', 'reviewed', 'ordered', 'confirmed', 'partial')
     and (p_assignee is null or p_assignee = me) and (p_picker is null or p_picker = me) then return true; end if;
  if 'sales' = any(r) and p_customer is not null and app.my_cust(p_org, p_customer) and app.cust_scoped(p_org) then return true; end if;
  return exists (select 1 from app.deal_events ev where ev.deal_id = p_deal and ev.user_id = app.uid())
      or exists (select 1 from app.audit_log a where a.entity_id = p_deal and a.user_id = app.uid());
end $$;

create or replace function app.sees_deal_id(p_deal uuid) returns boolean
language sql stable security definer set search_path = app, public as $$
  select coalesce((select app.sees_deal(d.org_id, d.id, d.created_by, d.created_at, d.status::text, d.owner_employee_id, d.picker_employee_id, d.pick_assignee_employee_id, d.customer_id)
    from app.deals d where d.id = p_deal), false)
$$;

alter policy read_own on app.deals using (app.sees_deal(org_id, id, created_by, created_at, status::text, owner_employee_id, picker_employee_id, pick_assignee_employee_id, customer_id));
alter policy read_own on app.deal_lines using (app.sees_deal_id(deal_id));
alter policy read_own on app.deal_events using (app.sees_deal_id(deal_id));
alter policy read_own on app.shipments using (app.is_member(org_id) and (not app.deal_scoped(org_id) or deal_id is null or app.sees_deal_id(deal_id)));

-- 打卡 / 请假 / 迟到说明 / 申诉：执行层只看自己的
alter policy read_own on app.attendance using (app.is_member(org_id) and (not app.exec_only(org_id) or user_id = app.uid() or employee_id = app.current_employee(org_id)));
alter policy read_own on app.leaves using (app.is_member(org_id) and (not app.exec_only(org_id) or user_id = app.uid() or employee_id = app.current_employee(org_id)));
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'app' and table_name = 'late_reports' and column_name = 'employee_id') then
    execute 'alter policy read_own on app.late_reports using (app.is_member(org_id) and (not app.exec_only(org_id) or employee_id = app.current_employee(org_id)))';
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'app' and table_name = 'attendance_appeals' and column_name = 'employee_id') then
    execute 'alter policy read_own on app.attendance_appeals using (app.is_member(org_id) and (not app.exec_only(org_id) or employee_id = app.current_employee(org_id)))';
  end if;
end $$;

-- 指令：执行层只看派给自己的
alter policy dir_read on app.directives using (app.is_member(org_id) and (not app.exec_only(org_id) or assignee_employee_id = app.current_employee(org_id) or created_by = app.uid()));
alter policy read_own on app.directive_items using (exists (select 1 from app.directives d where d.id = directive_id and app.is_member(d.org_id)
  and (not app.exec_only(d.org_id) or d.assignee_employee_id = app.current_employee(d.org_id) or d.created_by = app.uid())));

-- 询单：执行层只看自己建的 + 自己跟的 + 自己客户的；主管照 0122
alter policy read_own on app.inquiries using ((app.is_member(org_id) and (
      (app.exec_only(org_id) and (created_by = app.uid() or owner_employee_id = app.current_employee(org_id) or (app.cust_scoped(org_id) and app.my_cust(org_id, customer_id))))
   or (not app.exec_only(org_id) and (not app.cust_scoped(org_id) or app.my_cust(org_id, customer_id) or created_by = app.uid() or app.sees_emp(org_id, owner_employee_id)))))
  or customer_id = (select customer_id from app.portal_me()));

-- 培训 SOP：自己岗位那一类 + 全员
create or replace function app.my_sop_depts(p_org uuid) returns text[]
language sql stable security definer set search_path = app, public as $$
  select coalesce(array_agg(distinct d), '{}') || array['全员'] from (select app.my_roles(p_org) r) x,
    lateral unnest(case
      when x.r && array['admin', 'country_manager'] then null
      else array(select unnest(case k
        when 'hotline' then array['热线'] when 'picker' then array['仓库'] when 'manager' then array['仓库', '仓库主管', '主管']
        when 'sales' then array['销售'] when 'sales_manager' then array['销售', '销售主管', '主管'] when 'finance' then array['财务']
        when 'recycler' then array['回收'] when 'recycle_manager' then array['回收', '回收主管', '主管']
        when 'cn_support' then array['国内采购'] when 'cn_business' then array['国内商务'] when 'cn_finance' then array['国内财务']
        else array[]::text[] end) from unnest(x.r) k) end) d
$$;
create or replace function app.sop_all(p_org uuid) returns boolean
language sql stable security definer set search_path = app, public as $$
  select app.my_roles(p_org) && array['admin', 'country_manager']
$$;
alter policy read_own on app.sop_docs using (app.is_member(org_id) and (app.sop_all(org_id) or dept = any(app.my_sop_depts(org_id))));

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function app.my_roles(uuid), app.exec_only(uuid), app.deal_scoped(uuid), app.my_sop_depts(uuid), app.sop_all(uuid),
      app.sees_deal(uuid, uuid, uuid, timestamptz, text, uuid, uuid, uuid, uuid), app.sees_deal_id(uuid) to authenticated;
  end if;
end $$;
