-- 0176（624 ③，Frank 12-15「FOB 单字段 + 附件 + 回款计划 + 转本地金蝶单号 + 采购订单本地 / FOB 互跳」）
-- 不往 fob_projects 加列（v_fob 是 select p.*，加列要重建视图）——另放三张表：资料 / 附件 / 回款计划。

-- ① 资料：合同 / PI 号、入仓号、柜号、提单号、目的港、客户联系人在那边的收货人…（jsonb，字段由前端定，以后加字段不用改库）
create table if not exists app.fob_info (
  project_id uuid primary key references app.fob_projects(id),
  org_id uuid not null, info jsonb not null default '{}',
  updated_by uuid, updated_at timestamptz not null default now());
alter table app.fob_info enable row level security;
create policy fob_info_read on app.fob_info for select using (app.is_member(org_id));
grant select on app.fob_info to authenticated;

create or replace function app.fob_info_set(p_project uuid, p_info jsonb)
returns void language plpgsql security definer set search_path = app, public as $$
declare f app.fob_projects; v_old jsonb;
begin
  select * into f from app.fob_projects where id = p_project;
  if f.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(f.org_id, 'admin', 'manager', 'finance', 'cn_support');
  select info into v_old from app.fob_info where project_id = p_project;
  insert into app.fob_info (project_id, org_id, info, updated_by) values (p_project, f.org_id, coalesce(p_info, '{}'), app.uid())
  on conflict (project_id) do update set info = coalesce(app.fob_info.info, '{}') || coalesce(p_info, '{}'), updated_by = app.uid(), updated_at = now();
  perform app.fob_event(p_project, 'info', jsonb_build_object('old', v_old, 'set', p_info));
end $$;

-- ② 附件：合同 / PI / 箱单 / 提单 / 报关 / 付款截图 / 其他
create table if not exists app.fob_docs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references app.fob_projects(id), org_id uuid not null,
  kind text not null, name text, file text not null, note text,
  created_by uuid, created_at timestamptz not null default now(), removed_at timestamptz, removed_by uuid);
create index if not exists fob_docs_project on app.fob_docs(project_id);
alter table app.fob_docs enable row level security;
create policy fob_docs_read on app.fob_docs for select using (app.is_member(org_id));
grant select on app.fob_docs to authenticated;

create or replace function app.fob_doc_add(p_project uuid, p_kind text, p_name text, p_file text, p_note text default null)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare f app.fob_projects; v_id uuid;
begin
  select * into f from app.fob_projects where id = p_project;
  if f.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(f.org_id, 'admin', 'manager', 'finance', 'cn_support', 'sales_manager');
  if coalesce(trim(p_kind), '') = '' then raise exception 'VALIDATION: 要选是什么文件'; end if;
  if coalesce(p_file, '') = '' then raise exception 'VALIDATION: 没有文件'; end if;
  insert into app.fob_docs (project_id, org_id, kind, name, file, note, created_by)
  values (p_project, f.org_id, trim(p_kind), nullif(trim(p_name), ''), p_file, nullif(trim(p_note), ''), app.uid()) returning id into v_id;
  perform app.fob_event(p_project, 'doc', jsonb_build_object('kind', p_kind, 'name', p_name));
  return v_id;
end $$;

-- 拿掉 = 收起来（留痕，不真删）
create or replace function app.fob_doc_remove(p_doc uuid, p_reason text)
returns void language plpgsql security definer set search_path = app, public as $$
declare d app.fob_docs;
begin
  select * into d from app.fob_docs where id = p_doc;
  if d.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(d.org_id, 'admin');
  if coalesce(trim(p_reason), '') = '' then raise exception 'VALIDATION: 写一句为什么拿掉'; end if;
  update app.fob_docs set removed_at = now(), removed_by = app.uid(), note = concat_ws(' · ', note, '拿掉：' || trim(p_reason)) where id = p_doc;
  perform app.fob_event(d.project_id, 'doc_removed', jsonb_build_object('kind', d.kind, 'name', d.name, 'reason', p_reason));
end $$;

-- ③ 回款计划：哪天收多少（货款 / 运费）；到期没收够 → 待办
create table if not exists app.fob_pay_plan (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references app.fob_projects(id), org_id uuid not null,
  what text not null default 'goods' check (what in ('goods', 'fee')),
  due_on date not null, amount numeric not null check (amount > 0), note text,
  status text not null default 'active', created_by uuid, created_at timestamptz not null default now());
create index if not exists fob_pay_plan_project on app.fob_pay_plan(project_id);
alter table app.fob_pay_plan enable row level security;
create policy fob_pay_plan_read on app.fob_pay_plan for select using (app.sees_cust_money(org_id, (select f.customer_id from app.fob_projects f where f.id = project_id)));
grant select on app.fob_pay_plan to authenticated;

create or replace function app.fob_plan_add(p_project uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare f app.fob_projects; v_id uuid;
begin
  select * into f from app.fob_projects where id = p_project;
  if f.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(f.org_id, 'admin', 'finance');
  if nullif(p->>'due_on', '') is null then raise exception 'VALIDATION: 哪天收'; end if;
  if coalesce((p->>'amount')::numeric, 0) <= 0 then raise exception 'VALIDATION: 收多少'; end if;
  insert into app.fob_pay_plan (project_id, org_id, what, due_on, amount, note, created_by)
  values (p_project, f.org_id, coalesce(nullif(p->>'what', ''), 'goods'), (p->>'due_on')::date, (p->>'amount')::numeric, nullif(trim(p->>'note'), ''), app.uid()) returning id into v_id;
  perform app.fob_event(p_project, 'plan', p);
  return v_id;
end $$;

create or replace function app.fob_plan_void(p_plan uuid, p_reason text)
returns void language plpgsql security definer set search_path = app, public as $$
declare x app.fob_pay_plan;
begin
  select * into x from app.fob_pay_plan where id = p_plan;
  if x.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(x.org_id, 'admin', 'finance');
  if coalesce(trim(p_reason), '') = '' then raise exception 'VALIDATION: 写一句为什么不要这条计划'; end if;
  update app.fob_pay_plan set status = 'void', note = concat_ws(' · ', note, '作废：' || trim(p_reason)) where id = p_plan;
  perform app.fob_event(x.project_id, 'plan_void', jsonb_build_object('due_on', x.due_on, 'amount', x.amount, 'reason', p_reason));
end $$;

-- 到期没收够：按计划日期累计，和这单已收的（货款 = fob_payments，运费 = fob_fee_pays）比
create or replace function app.fob_plan_due(p_org uuid)
returns table (project_id uuid, fob_no text, customer text, what text, due_on date, planned numeric, paid numeric, short numeric, currency text)
language sql stable security definer set search_path = app, public as $$
  with pl as (
    select x.project_id, x.what, x.due_on, sum(x.amount) over (partition by x.project_id, x.what order by x.due_on, x.created_at) as cum
    from app.fob_pay_plan x where x.org_id = p_org and x.status = 'active'),
  pd as (
    select f.id, coalesce((select sum(amount) from app.fob_payments where project_id = f.id), 0) as goods,
           coalesce((select sum(amount) from app.fob_fee_pays where project_id = f.id and status = 'active'), 0) as fee
    from app.fob_projects f where f.org_id = p_org and f.status <> 'cancelled')
  select distinct on (pl.project_id, pl.what) pl.project_id, f.fob_no, c.name, pl.what, pl.due_on, pl.cum,
    case when pl.what = 'fee' then pd.fee else pd.goods end,
    pl.cum - case when pl.what = 'fee' then pd.fee else pd.goods end,
    case when pl.what = 'fee' then 'XOF' else f.currency end
  from pl join pd on pd.id = pl.project_id join app.fob_projects f on f.id = pl.project_id join app.customers c on c.id = f.customer_id
  where pl.due_on <= current_date and pl.cum > case when pl.what = 'fee' then pd.fee else pd.goods end + 0.5
    and app.sees_cust_money(p_org, f.customer_id) and app.has_role(p_org, array['admin', 'finance', 'country_manager']::app.role_name[])
  order by pl.project_id, pl.what, pl.due_on desc;
$$;

-- ④ 转本地：金蝶那边录的调拨单号（录了才算对上）
create or replace function app.fob_event_kd(p_event bigint, p_kd text)
returns void language plpgsql security definer set search_path = app, public as $$
declare e app.fob_events; v_org uuid;
begin
  select * into e from app.fob_events where id = p_event;
  if e.id is null then raise exception 'NOT_FOUND'; end if;
  select org_id into v_org from app.fob_projects where id = e.project_id;
  perform app.require_role(v_org, 'admin', 'finance');
  if e.action <> 'to_local' then raise exception 'VALIDATION: 只有「转本地」那一条要填金蝶单号'; end if;
  if coalesce(trim(p_kd), '') = '' then raise exception 'VALIDATION: 金蝶单号'; end if;
  update app.fob_events set detail = coalesce(detail, '{}') || jsonb_build_object('kd_no', upper(trim(p_kd)), 'kd_at', now(), 'kd_by', app.uid()) where id = p_event;
end $$;

revoke all on function app.fob_info_set(uuid, jsonb), app.fob_doc_add(uuid, text, text, text, text), app.fob_doc_remove(uuid, text), app.fob_plan_add(uuid, jsonb), app.fob_plan_void(uuid, text), app.fob_plan_due(uuid), app.fob_event_kd(bigint, text) from public;
grant execute on function app.fob_info_set(uuid, jsonb), app.fob_doc_add(uuid, text, text, text, text), app.fob_doc_remove(uuid, text), app.fob_plan_add(uuid, jsonb), app.fob_plan_void(uuid, text), app.fob_plan_due(uuid), app.fob_event_kd(bigint, text) to authenticated;
