-- 0125（Frank 12-04 10:19）员工档案能删行：上系统以前离职的人不追究，删了就不在员工档案里出现。
-- 做法是「收起来」不是真删：打卡、工资、单据里的老记录照样显示他的名字；名下客户进待认领（记原归属）；账号锁住。
-- 删错了能撤销（同一批一起回来，客户归属也还回去）。
alter table app.employees add column if not exists deleted_at timestamptz;
alter table app.employees add column if not exists deleted_by uuid;
alter table app.employees add column if not exists delete_reason text;
alter table app.employees add column if not exists del_prev jsonb;

create or replace function app.delete_employees(p_org uuid, p_ids uuid[], p_reason text default null) returns int
language plpgsql security definer set search_path = app, public as $$
declare e app.employees; n int := 0;
begin
  perform app.require_role(p_org, 'admin');
  for e in select * from app.employees where org_id = p_org and id = any(p_ids) and deleted_at is null loop
    if exists (select 1 from app.members m where m.employee_id = e.id and m.user_id = app.uid()) then raise exception 'VALIDATION: 不能删自己'; end if;
    update app.employees set deleted_at = now(), deleted_by = app.uid(), delete_reason = nullif(trim(coalesce(p_reason, '')), ''),
      del_prev = jsonb_build_object('active', e.active, 'customers', (select coalesce(jsonb_agg(c.id), '[]') from app.customers c where c.owner_employee_id = e.id)),
      active = false where id = e.id;
    update app.customers set former_owner = coalesce(e.short_name, e.full_name), owner_employee_id = null where owner_employee_id = e.id;
    update app.members set active = false where employee_id = e.id;
    update app.staff_accounts set locked = true where employee_id = e.id;
    n := n + 1;
  end loop;
  perform app.audit(p_org, 'delete_employees', 'employees', null, jsonb_build_object('ids', to_jsonb(p_ids), 'reason', p_reason, 'n', n));
  return n;
end $$;

create or replace function app.restore_employees(p_org uuid, p_ids uuid[]) returns int
language plpgsql security definer set search_path = app, public as $$
declare e app.employees; n int := 0;
begin
  perform app.require_role(p_org, 'admin');
  for e in select * from app.employees where org_id = p_org and id = any(p_ids) and deleted_at is not null loop
    update app.employees set deleted_at = null, deleted_by = null, delete_reason = null, active = coalesce((e.del_prev->>'active')::boolean, e.active), del_prev = null where id = e.id;
    update app.customers set owner_employee_id = e.id, former_owner = null
      where owner_employee_id is null and id in (select (jsonb_array_elements_text(coalesce(e.del_prev->'customers', '[]'::jsonb)))::uuid);
    n := n + 1;
  end loop;
  perform app.audit(p_org, 'restore_employees', 'employees', null, jsonb_build_object('ids', to_jsonb(p_ids), 'n', n));
  return n;
end $$;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select (deleted_at, delete_reason) on app.employees to authenticated;
    revoke all on function app.delete_employees(uuid, uuid[], text), app.restore_employees(uuid, uuid[]) from public;
    grant execute on function app.delete_employees(uuid, uuid[], text), app.restore_employees(uuid, uuid[]) to authenticated;
  end if;
end $$;
