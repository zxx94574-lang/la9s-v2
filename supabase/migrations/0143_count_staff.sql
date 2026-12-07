-- 0143 (Frank 12-07，待改 586)：盘点只派给仓库的人 —— 系统岗位是 库管员 / 仓库主管 的在职员工；别的部门不让动货
-- 1) app.count_staff(org)：「谁盘」下拉用的名单
-- 2) count_tasks 插入前检查：派给 / 自己领 都过这一道（set2、claim 两条路都拦）
create or replace function app.count_staff(p_org uuid) returns table (id uuid, short_name text, emp_no text)
language sql stable security definer set search_path = app, public as $$
  select e.id, e.short_name, e.emp_no from app.employees e
  where e.org_id = p_org and app.is_member(p_org) and e.active and e.deleted_at is null
    and app.emp_roles(p_org, e.id) && array['picker', 'manager']
  order by e.emp_no nulls last, e.short_name;
$$;

create or replace function app.trg_count_task_staff() returns trigger language plpgsql security definer set search_path = app, public as $$
declare v_org uuid;
begin
  select org_id into v_org from app.counts where id = new.count_id;
  if not coalesce(app.emp_roles(v_org, new.employee_id) && array['picker', 'manager'], false) then
    raise exception 'VALIDATION: 盘点只能派给仓库管理员 / 仓库主管';
  end if;
  return new;
end $$;
create or replace trigger trg_count_task_staff before insert on app.count_tasks for each row execute function app.trg_count_task_staff();

revoke execute on function app.count_staff(uuid), app.trg_count_task_staff() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function app.count_staff(uuid) to authenticated;
  end if;
end $$;
