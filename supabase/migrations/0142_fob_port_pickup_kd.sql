-- 0142 (Frank 12-07 13:39): FOB 到港 → 提货 (要附件) → 系统入库 → 金蝶入库 → 互检; 到了预计日期没到 → 待办里改最新预计日期, 到了再提醒
create table if not exists app.fob_port (
  project_id uuid primary key references app.fob_projects(id) on delete cascade,
  eta_first date, eta_changes int not null default 0,
  arrived_on date,                       -- 到港
  pickup_doc text, picked_on date, picked_by uuid,   -- 提货: 附件 = 客户 / 物流给的提货信息
  kd_in_at timestamptz, kd_in_by uuid, kd_in_note text,   -- 金蝶里也做了入库
  kd_check text check (kd_check in ('ok', 'diff')), kd_check_note text, kd_checked_at timestamptz, kd_checked_by uuid   -- 系统和金蝶互检
);
alter table app.fob_port enable row level security;
create policy read_member on app.fob_port for select using (exists (select 1 from app.fob_projects f where f.id = project_id and app.is_member(f.org_id)));

-- 没按预计日期到: 改最新的预计到货日期 (要写原因), 到了新日期再提醒
create or replace function app.fob_set_eta(p_project uuid, p_eta date, p_reason text) returns void language plpgsql security definer set search_path = app, public as $$
declare f app.fob_projects;
begin
  select * into f from app.fob_projects where id = p_project for update;
  if f.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(f.org_id, 'manager');
  if f.status not in ('purchasing', 'in_transit') then raise exception 'BAD_STATE: 只有采购中 / 在途的项目能改预计到货日期'; end if;
  if p_eta is null then raise exception 'VALIDATION: 填新的预计到货日期'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'VALIDATION: 写一下为什么改（晚到的原因）'; end if;
  insert into app.fob_port (project_id, eta_first, eta_changes) values (p_project, f.eta, 1)
  on conflict (project_id) do update set eta_first = coalesce(app.fob_port.eta_first, f.eta), eta_changes = app.fob_port.eta_changes + 1;
  update app.fob_projects set eta = p_eta where id = p_project;
  perform app.fob_event(p_project, 'eta', jsonb_build_object('from', f.eta, 'to', p_eta, 'reason', trim(p_reason)));
end $$;

-- 到港了 (仓库控货): 下一步去提货
create or replace function app.fob_port_arrive(p_project uuid, p_on date) returns void language plpgsql security definer set search_path = app, public as $$
declare f app.fob_projects;
begin
  select * into f from app.fob_projects where id = p_project for update;
  if f.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(f.org_id, 'manager');
  if f.control <> 'warehouse' then raise exception 'BAD_STATE: 物流控货的项目不用提货，直接点「货到目的国」'; end if;
  if f.status <> 'in_transit' then raise exception 'BAD_STATE: 在途的项目才能登记到港'; end if;
  insert into app.fob_port (project_id, arrived_on) values (p_project, coalesce(p_on, current_date))
  on conflict (project_id) do update set arrived_on = coalesce(app.fob_port.arrived_on, excluded.arrived_on);
  perform app.fob_event(p_project, 'port', jsonb_build_object('on', coalesce(p_on, current_date)));
end $$;

-- 提货: 必须有附件 (提货信息 / 提货单)
create or replace function app.fob_pickup(p_project uuid, p_doc text, p_on date) returns void language plpgsql security definer set search_path = app, public as $$
declare f app.fob_projects;
begin
  select * into f from app.fob_projects where id = p_project for update;
  if f.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(f.org_id, 'manager');
  if f.control <> 'warehouse' then raise exception 'BAD_STATE: 物流控货的项目不用提货'; end if;
  if f.status <> 'in_transit' then raise exception 'BAD_STATE: 在途的项目才能登记提货'; end if;
  if coalesce(p_doc, '') = '' then raise exception 'VALIDATION: 提货要传附件（提货信息 / 提货单）'; end if;
  insert into app.fob_port (project_id, arrived_on, pickup_doc, picked_on, picked_by) values (p_project, coalesce(p_on, current_date), p_doc, coalesce(p_on, current_date), app.uid())
  on conflict (project_id) do update set arrived_on = coalesce(app.fob_port.arrived_on, excluded.arrived_on), pickup_doc = excluded.pickup_doc, picked_on = excluded.picked_on, picked_by = excluded.picked_by;
  perform app.fob_event(p_project, 'pickup', jsonb_build_object('on', coalesce(p_on, current_date)));
end $$;

-- 入库 (系统): 仓库控货的要先登记提货. 开关 org_settings fob_flow.pickup_first, 默认开
create or replace function app.fob_receive(p_project uuid, p_rows jsonb)
returns void language plpgsql security definer set search_path = app, public as $$
declare f app.fob_projects; x jsonb; l app.fob_lines; v_s uuid; v_q int;
begin
  select * into f from app.fob_projects where id = p_project for update;
  perform app.require_role(f.org_id, 'manager');
  if f.control <> 'warehouse' then raise exception 'BAD_STATE: 物流控货的项目不进仓'; end if;
  if f.status not in ('in_transit','arrived') then raise exception 'BAD_STATE: 在途或到货后才能入库'; end if;
  if f.status = 'in_transit' and coalesce((select (value->>'pickup_first')::boolean from app.org_settings where org_id = f.org_id and key = 'fob_flow'), true)
     and not exists (select 1 from app.fob_port where project_id = p_project and picked_on is not null) then
    raise exception 'VALIDATION: 先登记提货（传提货单）再入库';
  end if;
  for x in select * from jsonb_array_elements(p_rows) loop
    v_q := (x->>'qty')::int; continue when coalesce(v_q, 0) <= 0;
    select * into l from app.fob_lines where id = (x->>'line_id')::uuid and project_id = p_project for update;
    if l.product_id is null then raise exception 'VALIDATION: % 没有编码，先建编码再入库', l.model; end if;
    if l.qty_received + v_q > l.qty then raise exception 'VALIDATION: 入库数超过订货数'; end if;
    v_s := app.stock_row(f.org_id, 'fob', l.product_id);
    perform app.move_stock(v_s, v_q, 'grn', 'fob', p_project);
    update app.fob_lines set qty_received = qty_received + v_q where id = l.id;
  end loop;
  update app.fob_projects set status = 'arrived' where id = p_project and status = 'in_transit';
  perform app.fob_event(p_project, 'received', p_rows);
end $$;

-- 金蝶里也入库了
create or replace function app.fob_kd_in(p_project uuid, p_note text) returns void language plpgsql security definer set search_path = app, public as $$
declare f app.fob_projects;
begin
  select * into f from app.fob_projects where id = p_project;
  if f.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(f.org_id, 'manager', 'finance');
  if not exists (select 1 from app.fob_lines where project_id = p_project and qty_received > 0) then raise exception 'BAD_STATE: 系统里还没入库，先点数入 FOB 仓'; end if;
  insert into app.fob_port (project_id, kd_in_at, kd_in_by, kd_in_note) values (p_project, now(), app.uid(), nullif(trim(coalesce(p_note, '')), ''))
  on conflict (project_id) do update set kd_in_at = now(), kd_in_by = app.uid(), kd_in_note = excluded.kd_in_note, kd_check = null, kd_check_note = null, kd_checked_at = null;
  perform app.fob_event(p_project, 'kd_in', jsonb_build_object('note', p_note));
end $$;

-- 互检: 系统入库数和金蝶入库数对过了. 一致 = ok; 不一致要写差在哪
create or replace function app.fob_kd_check(p_project uuid, p_ok boolean, p_note text) returns void language plpgsql security definer set search_path = app, public as $$
declare f app.fob_projects;
begin
  select * into f from app.fob_projects where id = p_project;
  if f.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(f.org_id, 'manager', 'finance');
  if not exists (select 1 from app.fob_port where project_id = p_project and kd_in_at is not null) then raise exception 'BAD_STATE: 金蝶还没入库，先做金蝶入库'; end if;
  if not p_ok and coalesce(trim(p_note), '') = '' then raise exception 'VALIDATION: 不一致要写清差在哪'; end if;
  update app.fob_port set kd_check = case when p_ok then 'ok' else 'diff' end, kd_check_note = nullif(trim(coalesce(p_note, '')), ''), kd_checked_at = now(), kd_checked_by = app.uid() where project_id = p_project;
  perform app.fob_event(p_project, 'kd_check', jsonb_build_object('ok', p_ok, 'note', p_note));
end $$;

create or replace function app.fob_port_list(p_org uuid)
returns table (project_id uuid, eta_first date, eta_changes int, arrived_on date, has_doc boolean, picked_on date, kd_in_at timestamptz, kd_check text, kd_check_note text)
language sql stable security definer set search_path = app, public as $$
  select x.project_id, x.eta_first, x.eta_changes, x.arrived_on, x.pickup_doc is not null, x.picked_on, x.kd_in_at, x.kd_check, x.kd_check_note
  from app.fob_port x join app.fob_projects f on f.id = x.project_id where f.org_id = p_org and app.is_member(p_org)
$$;

-- 待办: FOB 现在卡在哪一步要人处理
create or replace function app.fob_todo(p_org uuid)
returns table (project_id uuid, fob_no text, customer_name text, step text, eta date, late_days int)
language sql stable security definer set search_path = app, public as $$
  with t as (select (now() at time zone 'Africa/Abidjan')::date as d),
  f as (select f.*, c.name as cname, x.arrived_on, x.picked_on, x.kd_in_at, x.kd_check, (x.project_id is not null) as has_port,
          (select coalesce(sum(l.qty_received), 0) from app.fob_lines l where l.project_id = f.id) as recv
        from app.fob_projects f join app.customers c on c.id = f.customer_id left join app.fob_port x on x.project_id = f.id
        where f.org_id = p_org and f.status not in ('cancelled') and app.has_role(p_org, array['admin', 'manager', 'finance']::app.role_name[]))
  select f.id, f.fob_no, f.cname,
    case when f.status = 'in_transit' and f.arrived_on is null then 'eta_due'
         when f.status = 'in_transit' and f.picked_on is null then 'pickup'
         when f.status = 'in_transit' then 'receive'
         when f.kd_in_at is null then 'kd_in'
         when f.kd_check is null then 'kd_check' else 'kd_diff' end,
    f.eta, (t.d - f.eta)::int
  from f, t
  where (f.status = 'in_transit' and f.arrived_on is null and f.eta is not null and f.eta <= t.d)
     or (f.status = 'in_transit' and f.control = 'warehouse' and f.arrived_on is not null)
     or (f.control = 'warehouse' and f.has_port and f.picked_on is not null and f.recv > 0 and f.status in ('arrived', 'released', 'shipped', 'closed') and (f.kd_in_at is null or f.kd_check is distinct from 'ok'))
  order by 4, 5
$$;

revoke all on function app.fob_set_eta(uuid, date, text), app.fob_port_arrive(uuid, date), app.fob_pickup(uuid, text, date), app.fob_kd_in(uuid, text), app.fob_kd_check(uuid, boolean, text), app.fob_port_list(uuid), app.fob_todo(uuid) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on app.fob_port to authenticated;
    grant execute on function app.fob_set_eta(uuid, date, text), app.fob_port_arrive(uuid, date), app.fob_pickup(uuid, text, date), app.fob_kd_in(uuid, text), app.fob_kd_check(uuid, boolean, text), app.fob_port_list(uuid), app.fob_todo(uuid) to authenticated;
  end if;
end $$;
