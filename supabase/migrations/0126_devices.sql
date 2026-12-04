-- 0126（Frank 12-04 10:22 / 10:29）设备登录管控：
-- · 每个员工账号只能在批准过的设备上用：中方最多 3 台、主管级（仓库主管 / 销售主管 / 回收主管 / 回收仓库主管 / 国家经理）最多 2 台、普通员工 1 台（org_settings device_limits 可调）。
-- · 一个账号第一次登录的那台设备自动通过（不然谁都进不来），同时报给中方；以后新设备 / 换设备 → 「等批准」，进不去，中方批准哪台哪台才能用。
-- · 批准时超了台数，要选一台旧的停掉；被停掉的设备马上进不去（网页上提示「这个账号已在别的设备上使用」）。
-- · 中方自己的新设备：由另一位中方批准，或者自己在一台已批准的设备上批（等批准的那台不能批自己）。
-- · 只管员工工号账号；客户 / 门店账号不在这里。
create table if not exists app.devices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.orgs(id),
  user_id uuid not null,
  device_key text not null,
  kind text not null default 'pc' check (kind in ('pc', 'phone')),
  label text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'revoked', 'rejected')),
  auto boolean not null default false,
  first_seen timestamptz not null default now(), last_seen timestamptz not null default now(),
  decided_by uuid, decided_at timestamptz, note text,
  unique (user_id, device_key)
);
alter table app.devices enable row level security;
create policy read_own on app.devices for select using (user_id = app.uid() or app.has_role(org_id, array['admin']::app.role_name[]));

create or replace function app.dev_limit(p_org uuid, p_uid uuid) returns int
language plpgsql stable security definer set search_path = app, public as $$
declare rs text[]; v jsonb;
begin
  select coalesce(m.roles::text[], '{}') into rs from app.members m where m.org_id = p_org and m.user_id = p_uid limit 1;
  select coalesce(value, '{}'::jsonb) into v from app.org_settings where org_id = p_org and key = 'device_limits';
  v := coalesce(v, '{}'::jsonb); rs := coalesce(rs, '{}');
  if 'admin' = any(rs) then return coalesce((v->>'admin')::int, 3); end if;
  if rs && array['manager', 'sales_manager', 'recycle_manager', 'recycle_wh_manager', 'country_manager'] then return coalesce((v->>'lead')::int, 2); end if;
  return coalesce((v->>'staff')::int, 1);
end $$;

-- 是不是要管的账号：有工号账号的才管
create or replace function app.dev_managed(p_uid uuid) returns boolean
language sql stable security definer set search_path = app, public as $$
  select exists (select 1 from app.staff_accounts a where a.user_id = p_uid)
$$;

-- 网页一打开 / 每隔一会儿报一次：这台设备在不在名单上
create or replace function app.device_check(p_key text, p_kind text, p_label text) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare v_org uuid; d app.devices; n_ok int;
begin
  if app.uid() is null or coalesce(p_key, '') = '' then return jsonb_build_object('status', 'approved'); end if;
  if not app.dev_managed(app.uid()) then return jsonb_build_object('status', 'approved', 'managed', false); end if;
  select org_id into v_org from app.members where user_id = app.uid() limit 1;
  if v_org is null or not app.is_member(v_org) then return jsonb_build_object('status', 'approved', 'managed', false); end if;   -- 锁住 / 停用的账号本来就什么都做不了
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

-- 服务器的数据通道每次问一下：这次请求带的设备批准了没（没带设备号 / 不归管的账号 = 放行）
create or replace function app.device_ok(p_key text) returns boolean
language sql stable security definer set search_path = app, public as $$
  select app.uid() is null or not app.dev_managed(app.uid())
    or exists (select 1 from app.devices where user_id = app.uid() and device_key = coalesce(p_key, '') and status = 'approved')
$$;

-- 中方批准 / 拒绝 / 停用；批准超了台数要同时停掉旧的（p_stop）
create or replace function app.device_decide(p_id uuid, p_action text, p_stop uuid[] default '{}', p_my_key text default null) returns void
language plpgsql security definer set search_path = app, public as $$
declare d app.devices; lim int; n_ok int;
begin
  select * into d from app.devices where id = p_id;
  if d.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(d.org_id, 'admin');
  if d.user_id = app.uid() and p_action = 'approve' and not exists (select 1 from app.devices where user_id = app.uid() and device_key = coalesce(p_my_key, '') and status = 'approved') then
    raise exception 'PERMISSION_DENIED: 自己的新设备要在一台已批准的设备上批，或者请另一位中方批';
  end if;
  if p_action = 'approve' then
    update app.devices set status = 'revoked', decided_by = app.uid(), decided_at = now(), note = '批准新设备时停掉'
      where user_id = d.user_id and id = any(coalesce(p_stop, '{}')) and status = 'approved';
    lim := app.dev_limit(d.org_id, d.user_id);
    select count(*) into n_ok from app.devices where user_id = d.user_id and status = 'approved' and id <> d.id;
    if n_ok >= lim then raise exception 'VALIDATION: 这个账号最多 % 台设备，已经有 % 台，先选一台停掉', lim, n_ok; end if;
    update app.devices set status = 'approved', decided_by = app.uid(), decided_at = now() where id = d.id;
  elsif p_action in ('reject', 'revoke') then
    update app.devices set status = case when p_action = 'reject' then 'rejected' else 'revoked' end, decided_by = app.uid(), decided_at = now() where id = d.id;
  else raise exception 'VALIDATION: 不认识的操作'; end if;
  perform app.audit(d.org_id, 'device_' || p_action, 'devices', d.id, jsonb_build_object('user', d.user_id, 'label', d.label, 'stop', to_jsonb(p_stop)));
end $$;

-- 设备清单：中方看全部，员工看自己的
create or replace function app.device_list(p_org uuid) returns table (id uuid, user_id uuid, name text, emp_no text, kind text, label text, status text, auto boolean,
  first_seen timestamptz, last_seen timestamptz, lim int, n_ok bigint)
language sql stable security definer set search_path = app, public as $$
  select d.id, d.user_id, coalesce(e.short_name, e.full_name, a.login), a.login, d.kind, d.label, d.status, d.auto, d.first_seen, d.last_seen,
         app.dev_limit(d.org_id, d.user_id), (select count(*) from app.devices x where x.user_id = d.user_id and x.status = 'approved')
  from app.devices d left join app.staff_accounts a on a.user_id = d.user_id left join app.employees e on e.id = a.employee_id
  where d.org_id = p_org and app.is_member(p_org) and (d.user_id = app.uid() or app.has_role(p_org, array['admin']::app.role_name[]))
  order by (d.status = 'pending') desc, d.last_seen desc
$$;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select (id, org_id, user_id, kind, label, status, auto, first_seen, last_seen, decided_by, decided_at, note) on app.devices to authenticated;   -- 设备号不给看（它就像一把钥匙）
    revoke all on function app.dev_limit(uuid, uuid), app.dev_managed(uuid), app.device_check(text, text, text), app.device_ok(text),
      app.device_decide(uuid, text, uuid[], text), app.device_list(uuid) from public;
    grant execute on function app.device_check(text, text, text), app.device_ok(text), app.device_decide(uuid, text, uuid[], text), app.device_list(uuid), app.dev_limit(uuid, uuid) to authenticated;
  end if;
end $$;

-- 中方「以员工身份看」：只能看本公司员工账号（服务器的数据通道用它把关）
create or replace function app.can_view_as(p_target text) returns boolean
language sql stable security definer set search_path = app, public as $$
  select exists (select 1 from app.members me join app.members them on them.org_id = me.org_id
    where me.user_id = app.uid() and me.active and 'admin' = any(me.roles::text[]) and them.user_id::text = p_target)
$$;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function app.can_view_as(text) from public;
    grant execute on function app.can_view_as(text) to authenticated;
  end if;
end $$;
