-- 0135（Frank 12-06 20:59）设备规则重做：按账号定「可用设备数」，不再按岗位定。
-- · 每个账号一列 device_limit：0 = 不限（不用批准，哪台都能登）；空 = 1 台；N = 最多 N 台。
-- · 不限的人（现在 = Frank、汪波）哪台设备都直接进，不登记、不用批准；只有他们能批准别人的设备、能改这一列。
-- · 其他所有人（主管、国家经理、其他中方、客户老板）：第一台设备自动通过，再换 / 再加设备 → 等批准；批准时超了台数要先停一台旧的。
-- · 客户账号也归这里管（客户档案一列 device_limit，默认 1）。门店现在没有单独的登录账号，以后有了照这套接。
alter table app.staff_accounts add column if not exists device_limit int check (device_limit is null or device_limit between 0 and 9);
alter table app.customers add column if not exists device_limit int check (device_limit is null or device_limit between 0 and 9);

-- 0 = 不限；默认 1
create or replace function app.dev_limit(p_org uuid, p_uid uuid) returns int
language sql stable security definer set search_path = app, public as $$
  select coalesce(
    (select coalesce(a.device_limit, 1) from app.staff_accounts a where a.user_id = p_uid limit 1),
    (select coalesce(c.device_limit, 1) from app.customer_accounts ca join app.customers c on c.id = ca.customer_id where ca.user_id = p_uid limit 1),
    1)
$$;

-- 归设备管控管的账号：员工工号账号 + 客户账号；「不限」的不管
create or replace function app.dev_managed(p_uid uuid) returns boolean
language sql stable security definer set search_path = app, public as $$
  select (exists (select 1 from app.staff_accounts a where a.user_id = p_uid) or exists (select 1 from app.customer_accounts ca where ca.user_id = p_uid))
     and app.dev_limit(null, p_uid) <> 0
$$;

-- 能批准设备 / 改设备数的人：中方，而且自己是「不限」
create or replace function app.dev_boss(p_org uuid) returns boolean
language sql stable security definer set search_path = app, public as $$
  select app.has_role(p_org, array['admin']::app.role_name[])
     and exists (select 1 from app.staff_accounts a where a.user_id = app.uid() and a.device_limit = 0)
$$;

create or replace function app.device_check(p_key text, p_kind text, p_label text) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare v_org uuid; d app.devices; n_ok int; v_staff boolean;
begin
  if app.uid() is null or coalesce(p_key, '') = '' then return jsonb_build_object('status', 'approved'); end if;
  if not app.dev_managed(app.uid()) then return jsonb_build_object('status', 'approved', 'managed', false); end if;
  v_staff := exists (select 1 from app.staff_accounts a where a.user_id = app.uid());
  if v_staff then
    select org_id into v_org from app.members where user_id = app.uid() limit 1;
    if v_org is null or not app.is_member(v_org) then return jsonb_build_object('status', 'approved', 'managed', false); end if;   -- 锁住 / 停用的账号本来就什么都做不了
  else
    select ca.org_id into v_org from app.customer_accounts ca where ca.user_id = app.uid() and ca.status = 'active' limit 1;
    if v_org is null then return jsonb_build_object('status', 'approved', 'managed', false); end if;
  end if;
  select * into d from app.devices where user_id = app.uid() and device_key = p_key;
  if d.id is null then
    select count(*) into n_ok from app.devices where user_id = app.uid() and status = 'approved';
    insert into app.devices (org_id, user_id, device_key, kind, label, status, auto, decided_at)
    values (v_org, app.uid(), p_key, case when p_kind = 'phone' then 'phone' else 'pc' end, left(p_label, 120),
            case when n_ok = 0 then 'approved' else 'pending' end, n_ok = 0, case when n_ok = 0 then now() end)
    returning * into d;
    perform app.audit(v_org, case when d.status = 'approved' then 'device_first' else 'device_new' end, 'devices', d.id, jsonb_build_object('label', d.label, 'kind', d.kind));
  else
    update app.devices set last_seen = now(), label = coalesce(left(p_label, 120), label) where id = d.id;
  end if;
  return jsonb_build_object('status', d.status, 'managed', true, 'id', d.id, 'limit', app.dev_limit(v_org, app.uid()));
end $$;

-- 批准 / 拒绝 / 停用：只有「不限」的中方
create or replace function app.device_decide(p_id uuid, p_action text, p_stop uuid[] default '{}', p_my_key text default null) returns void
language plpgsql security definer set search_path = app, public as $$
declare d app.devices; lim int; n_ok int;
begin
  select * into d from app.devices where id = p_id;
  if d.id is null then raise exception 'NOT_FOUND'; end if;
  if not coalesce(app.dev_boss(d.org_id), false) then raise exception 'PERMISSION_DENIED: 只有设备数「不限」的中方能批准设备'; end if;
  if p_action = 'approve' then
    update app.devices set status = 'revoked', decided_by = app.uid(), decided_at = now(), note = '批准新设备时停掉'
      where user_id = d.user_id and id = any(coalesce(p_stop, '{}')) and status = 'approved';
    lim := app.dev_limit(d.org_id, d.user_id);
    select count(*) into n_ok from app.devices where user_id = d.user_id and status = 'approved' and id <> d.id;
    if lim <> 0 and n_ok >= lim then raise exception 'VALIDATION: 这个账号最多 % 台设备，已经有 % 台，先选一台停掉', lim, n_ok; end if;
    update app.devices set status = 'approved', decided_by = app.uid(), decided_at = now() where id = d.id;
  elsif p_action in ('reject', 'revoke') then
    update app.devices set status = case when p_action = 'reject' then 'rejected' else 'revoked' end, decided_by = app.uid(), decided_at = now() where id = d.id;
  else raise exception 'VALIDATION: 不认识的操作'; end if;
  perform app.audit(d.org_id, 'device_' || p_action, 'devices', d.id, jsonb_build_object('user', d.user_id, 'label', d.label, 'stop', to_jsonb(p_stop)));
end $$;

-- 设备清单：中方看全部（含客户账号），其他人看自己的（列和 0126 一样；能不能批准另问 app.dev_boss）
create or replace function app.device_list(p_org uuid) returns table (id uuid, user_id uuid, name text, emp_no text, kind text, label text, status text, auto boolean,
  first_seen timestamptz, last_seen timestamptz, lim int, n_ok bigint)
language sql stable security definer set search_path = app, public as $$
  select d.id, d.user_id, coalesce(e.short_name, e.full_name, a.login, '客户 ' || cu.name), coalesce(a.login, cu.code, ca.login), d.kind, d.label, d.status, d.auto, d.first_seen, d.last_seen,
         app.dev_limit(d.org_id, d.user_id), (select count(*) from app.devices x where x.user_id = d.user_id and x.status = 'approved')
  from app.devices d left join app.staff_accounts a on a.user_id = d.user_id left join app.employees e on e.id = a.employee_id
    left join app.customer_accounts ca on ca.user_id = d.user_id left join app.customers cu on cu.id = ca.customer_id
  where d.org_id = p_org and (d.user_id = app.uid() or (app.is_member(p_org) and app.has_role(p_org, array['admin']::app.role_name[])))
  order by (d.status = 'pending') desc, d.last_seen desc
$$;

-- 改「可用设备数」：只有「不限」的中方，或者「谁能看密码」名单里的人（第一次要有人能把自己设成不限）
create or replace function app.set_device_limit(p_org uuid, p_kind text, p_id uuid, p_limit int) returns void
language plpgsql security definer set search_path = app, public as $$
begin
  perform app.require_role(p_org, 'admin');
  if not (coalesce(app.dev_boss(p_org), false) or exists (select 1 from app.pw_viewers v where v.org_id = p_org and v.user_id = app.uid() and not v.removed)) then
    raise exception 'PERMISSION_DENIED: 只有设备数「不限」的中方能改这一项';
  end if;
  if p_limit is not null and (p_limit < 0 or p_limit > 9) then raise exception 'VALIDATION: 设备数填 1–9，或者选「不限」'; end if;
  if p_kind = 'staff' then
    update app.staff_accounts a set device_limit = p_limit from app.employees e where e.id = a.employee_id and e.org_id = p_org and a.employee_id = p_id;
    if not found then raise exception 'VALIDATION: 这位员工还没有工号账号，先设工号和密码'; end if;
  elsif p_kind = 'customer' then
    update app.customers set device_limit = p_limit where id = p_id and org_id = p_org;
    if not found then raise exception 'NOT_FOUND'; end if;
  else raise exception 'VALIDATION: 不认识的类型'; end if;
  perform app.audit(p_org, 'device_limit_set', p_kind, p_id, jsonb_build_object('limit', p_limit));
end $$;

-- 初始：「谁能看密码」名单里的人 = 不限（现在是 Frank；汪波由他在员工档案里设）
update app.staff_accounts a set device_limit = 0 where a.device_limit is null and exists (select 1 from app.pw_viewers v where v.user_id = a.user_id and not v.removed);

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function app.dev_limit(uuid, uuid), app.dev_managed(uuid), app.dev_boss(uuid), app.device_check(text, text, text),
      app.device_decide(uuid, text, uuid[], text), app.device_list(uuid), app.set_device_limit(uuid, text, uuid, int) from public;
    grant execute on function app.device_check(text, text, text), app.device_decide(uuid, text, uuid[], text), app.device_list(uuid), app.dev_limit(uuid, uuid),
      app.dev_boss(uuid), app.set_device_limit(uuid, text, uuid, int) to authenticated;
  end if;
end $$;

-- 员工档案那一列要用：每个员工账号的设备数（只有中方能查）
create or replace function app.staff_device_limits(p_org uuid) returns table (employee_id uuid, device_limit int, n_ok bigint)
language sql stable security definer set search_path = app, public as $$
  select a.employee_id, coalesce(a.device_limit, 1), (select count(*) from app.devices x where x.user_id = a.user_id and x.status = 'approved')
  from app.staff_accounts a join app.employees e on e.id = a.employee_id
  where e.org_id = p_org and app.is_member(p_org) and app.has_role(p_org, array['admin']::app.role_name[])
$$;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function app.staff_device_limits(uuid) from public; grant execute on function app.staff_device_limits(uuid) to authenticated;
    grant select (device_limit) on app.customers to authenticated;
  end if;
end $$;
