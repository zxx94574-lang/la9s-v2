-- 0140 (Frank 12-07 13:17): 长假要有通知 —— 中方看到「等批」, 本人看到「批了 / 没批」, 点「知道了」才消
alter table app.long_leaves add column if not exists seen_at timestamptz;

-- 要我处理 / 要我知道的长假: 中方 = 等批的申请 (approve); 本人 = 中方批了 / 没批 / 替我登记了、我还没点「知道了」的 (result)
create or replace function app.long_leave_notes(p_org uuid)
returns table (id uuid, what text, employee_id uuid, short_name text, kind text, paid boolean, from_day date, to_day date, status text)
language sql stable security definer set search_path = app, public as $$
  select l.id, 'approve', l.employee_id, coalesce(e.short_name, e.full_name), l.kind, l.paid, l.from_day, l.to_day, l.status
  from app.long_leaves l join app.employees e on e.id = l.employee_id
  where l.org_id = p_org and l.status = 'pending' and app.has_role(p_org, array['admin']::app.role_name[])
  union all
  select l.id, 'result', l.employee_id, coalesce(e.short_name, e.full_name), l.kind, l.paid, l.from_day, l.to_day, l.status
  from app.long_leaves l join app.employees e on e.id = l.employee_id
  where l.org_id = p_org and app.is_member(p_org) and l.status in ('approved', 'rejected') and l.seen_at is null
    and coalesce(l.employee_id = app.current_employee(p_org), false) and l.decided_by is distinct from app.uid()
$$;

create or replace function app.long_leave_seen(p_id uuid) returns void language plpgsql security definer set search_path = app, public as $$
declare l app.long_leaves;
begin
  select * into l from app.long_leaves where id = p_id;
  if l.id is null then raise exception 'NOT_FOUND'; end if;
  if not app.is_member(l.org_id) or coalesce(l.employee_id <> app.current_employee(l.org_id), true) then raise exception 'PERMISSION_DENIED: 只能点自己的'; end if;
  update app.long_leaves set seen_at = now() where id = p_id and seen_at is null;
end $$;
revoke all on function app.long_leave_notes(uuid), app.long_leave_seen(uuid) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function app.long_leave_notes(uuid), app.long_leave_seen(uuid) to authenticated;
  end if;
end $$;
