-- 0123（Frank 12-04 09:39）员工密码随时能看，但要先输「二级密码」：
-- · 只有被允许的人能看（Frank + 波哥；名单里的人可以把别人加进来 / 拿掉）；别人连这一列都没有。
-- · 二级密码各自设；忘了用自己的登录密码重设（或请名单里另一个人帮你清掉再设）。
-- · 输对一次拿到一个钥匙，关掉网页就作废（前端放 sessionStorage），最长 12 小时；连错 5 次锁 15 分钟。每次查看进操作记录。
-- · 密码另存一份加密的（以后设 / 改的才有；以前设的只有不可还原的那份，重设一次才看得到）。

create table if not exists app.secret_keys (name text primary key, val text not null);
alter table app.secret_keys enable row level security;   -- 没有任何读取规则 = 员工直接查不到，只有下面的函数能用
insert into app.secret_keys (name, val) select 'staff_pw', encode(gen_random_bytes(32), 'hex') where not exists (select 1 from app.secret_keys where name = 'staff_pw');

alter table app.staff_accounts add column if not exists pass_enc bytea;

create table if not exists app.pw_viewers (
  org_id uuid not null references app.orgs(id),
  user_id uuid not null,
  pin_hash text, pin_set_at timestamptz,
  fail_count int not null default 0, locked_until timestamptz,
  added_by uuid, added_at timestamptz not null default now(), removed boolean not null default false,
  primary key (org_id, user_id)
);
alter table app.pw_viewers enable row level security;
create table if not exists app.pw_tokens (
  token_hash text primary key, org_id uuid not null, user_id uuid not null, expires_at timestamptz not null
);
alter table app.pw_tokens enable row level security;

create or replace function app.pw_key() returns text language sql stable security definer set search_path = app, public, extensions as $$
  select val from app.secret_keys where name = 'staff_pw'
$$;
revoke all on function app.pw_key() from public;

-- 设 / 改密码时顺手存一份加密的
create or replace function app.set_staff_password(p_employee uuid, p_password text)
returns void language plpgsql security definer set search_path = app, public, extensions as $$
declare a app.staff_accounts;
begin
  select * into a from app.staff_accounts where employee_id = p_employee;
  if a.employee_id is null then raise exception 'NOT_FOUND: 这个员工还没有工号，先在档案里填工号'; end if;
  perform app.require_role(a.org_id, 'admin');
  if length(coalesce(p_password, '')) < 6 then raise exception 'VALIDATION: 密码至少 6 位'; end if;
  update app.staff_accounts set pass_hash = crypt(p_password, gen_salt('bf')), pass_enc = pgp_sym_encrypt(p_password, app.pw_key()),
    pass_set_at = now(), pass_set_by = app.uid(), fail_count = 0, must_change = true where employee_id = p_employee;
  update app.staff_reset_requests set done_at = now(), done_by = app.uid() where employee_id = p_employee and done_at is null;
  perform app.staff_sync(p_employee);
  perform app.audit(a.org_id, 'set_staff_password', 'staff_accounts', p_employee, jsonb_build_object('login', a.login));
end $$;

create or replace function app.staff_change_password(p_old text, p_new text)
returns void language plpgsql security definer set search_path = app, public, extensions as $$
declare a app.staff_accounts;
begin
  select * into a from app.staff_accounts where user_id = app.uid();
  if a.employee_id is null then raise exception 'NOT_FOUND: 这个登录身份没有对应的工号账号'; end if;
  if a.locked then raise exception 'PERMISSION_DENIED: 账号已锁，找中方'; end if;
  if a.pass_hash is null or a.pass_hash <> crypt(coalesce(p_old, ''), a.pass_hash) then raise exception 'VALIDATION: 原密码不对'; end if;
  if length(coalesce(p_new, '')) < 8 then raise exception 'VALIDATION: 新密码至少 8 位'; end if;
  if p_new = p_old then raise exception 'VALIDATION: 新密码不能和原来的一样'; end if;
  if lower(p_new) = lower(a.login) then raise exception 'VALIDATION: 密码不能和工号一样'; end if;
  update app.staff_accounts set pass_hash = crypt(p_new, gen_salt('bf')), pass_enc = pgp_sym_encrypt(p_new, app.pw_key()),
    pass_set_at = now(), pass_set_by = app.uid(), must_change = false, fail_count = 0 where employee_id = a.employee_id;
  perform app.staff_auth_sync(a.employee_id);
  perform app.audit(a.org_id, 'staff_change_password', 'staff_accounts', a.employee_id, jsonb_build_object('login', a.login));
end $$;

-- 我能不能看 / 设没设二级密码
create or replace function app.pw_reveal_state(p_org uuid) returns jsonb
language sql stable security definer set search_path = app, public, extensions as $$
  select jsonb_build_object('can', v.user_id is not null and app.has_role(p_org, array['admin']::app.role_name[]),
    'has_pin', v.pin_hash is not null, 'locked_until', v.locked_until)
  from (select 1) x left join app.pw_viewers v on v.org_id = p_org and v.user_id = app.uid() and not v.removed
$$;

-- 设 / 重设二级密码：要输自己的登录密码（忘了二级密码也走这里）
create or replace function app.pw_set_pin(p_org uuid, p_login_pw text, p_pin text) returns void
language plpgsql security definer set search_path = app, public, extensions as $$
declare a app.staff_accounts;
begin
  perform app.require_role(p_org, 'admin');
  if not exists (select 1 from app.pw_viewers where org_id = p_org and user_id = app.uid() and not removed) then raise exception 'PERMISSION_DENIED: 你不在能看密码的名单里'; end if;
  select * into a from app.staff_accounts where user_id = app.uid();
  if a.pass_hash is null or a.pass_hash <> crypt(coalesce(p_login_pw, ''), a.pass_hash) then raise exception 'VALIDATION: 登录密码不对'; end if;
  if length(coalesce(p_pin, '')) < 4 then raise exception 'VALIDATION: 二级密码至少 4 位'; end if;
  if a.pass_hash = crypt(p_pin, a.pass_hash) then raise exception 'VALIDATION: 二级密码不能和登录密码一样'; end if;
  update app.pw_viewers set pin_hash = crypt(p_pin, gen_salt('bf')), pin_set_at = now(), fail_count = 0, locked_until = null where org_id = p_org and user_id = app.uid();
  perform app.audit(p_org, 'pw_set_pin', 'pw_viewers', null, '{}'::jsonb);
end $$;

-- 输二级密码 → 拿一个钥匙（12 小时内有效，关掉网页前端就扔了）
create or replace function app.pw_unlock(p_org uuid, p_pin text) returns text
language plpgsql security definer set search_path = app, public, extensions as $$
declare v app.pw_viewers; t text;
begin
  perform app.require_role(p_org, 'admin');
  select * into v from app.pw_viewers where org_id = p_org and user_id = app.uid() and not removed;
  if v.user_id is null then raise exception 'PERMISSION_DENIED: 你不在能看密码的名单里'; end if;
  if v.pin_hash is null then raise exception 'VALIDATION: 还没设二级密码'; end if;
  if v.locked_until > now() then raise exception 'PERMISSION_DENIED: 连错太多次，% 再试', to_char(v.locked_until, 'HH24:MI'); end if;
  if v.pin_hash <> crypt(coalesce(p_pin, ''), v.pin_hash) then
    update app.pw_viewers set fail_count = case when fail_count + 1 >= 5 then 0 else fail_count + 1 end,
      locked_until = case when fail_count + 1 >= 5 then now() + interval '15 minutes' else locked_until end
      where org_id = p_org and user_id = app.uid();
    return null;
  end if;
  update app.pw_viewers set fail_count = 0, locked_until = null where org_id = p_org and user_id = app.uid();
  t := encode(gen_random_bytes(24), 'hex');
  insert into app.pw_tokens (token_hash, org_id, user_id, expires_at) values (encode(digest(t, 'sha256'), 'hex'), p_org, app.uid(), now() + interval '12 hours');
  perform app.audit(p_org, 'pw_unlock', 'pw_viewers', null, '{}'::jsonb);
  return t;
end $$;

create or replace function app.pw_token_ok(p_org uuid, p_token text) returns boolean
language sql stable security definer set search_path = app, public, extensions as $$
  select exists (select 1 from app.pw_tokens where token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex') and org_id = p_org and user_id = app.uid() and expires_at > now())
    and exists (select 1 from app.pw_viewers where org_id = p_org and user_id = app.uid() and not removed)
    and app.has_role(p_org, array['admin']::app.role_name[])
$$;

-- 拿明文：要有效钥匙
create or replace function app.staff_passwords(p_org uuid, p_token text)
returns table (employee_id uuid, login text, has_password boolean, password text)
language plpgsql security definer set search_path = app, public, extensions as $$
begin
  if not app.pw_token_ok(p_org, p_token) then raise exception 'PERMISSION_DENIED: 二级密码过期了，重新输一次'; end if;
  return query select a.employee_id, a.login, a.pass_hash is not null, case when a.pass_enc is not null then pgp_sym_decrypt(a.pass_enc, app.pw_key()) end
    from app.staff_accounts a where a.org_id = p_org;
end $$;

-- 名单：名单里的人管名单（加人要对方是中方岗位、有登录账号）
create or replace function app.pw_viewer_set(p_org uuid, p_user uuid, p_on boolean) returns void
language plpgsql security definer set search_path = app, public, extensions as $$
begin
  perform app.require_role(p_org, 'admin');
  if not exists (select 1 from app.pw_viewers where org_id = p_org and user_id = app.uid() and not removed) then raise exception 'PERMISSION_DENIED: 你不在能看密码的名单里'; end if;
  if p_on then
    if not exists (select 1 from app.members m where m.org_id = p_org and m.user_id = p_user and 'admin' = any(m.roles::text[])) then raise exception 'VALIDATION: 只能加中方岗位的人'; end if;
    insert into app.pw_viewers (org_id, user_id, added_by) values (p_org, p_user, app.uid())
      on conflict (org_id, user_id) do update set removed = false, added_by = app.uid(), added_at = now();
  else
    if p_user = app.uid() then raise exception 'VALIDATION: 不能把自己拿掉'; end if;
    update app.pw_viewers set removed = true, pin_hash = null where org_id = p_org and user_id = p_user;
  end if;
  perform app.audit(p_org, 'pw_viewer_set', 'pw_viewers', null, jsonb_build_object('user', p_user, 'on', p_on));
end $$;

-- 名单里的人帮另一个人清掉二级密码（他忘了、登录密码也忘了的时候）
create or replace function app.pw_clear_pin(p_org uuid, p_user uuid) returns void
language plpgsql security definer set search_path = app, public, extensions as $$
begin
  perform app.require_role(p_org, 'admin');
  if not exists (select 1 from app.pw_viewers where org_id = p_org and user_id = app.uid() and not removed) then raise exception 'PERMISSION_DENIED: 你不在能看密码的名单里'; end if;
  update app.pw_viewers set pin_hash = null, fail_count = 0, locked_until = null where org_id = p_org and user_id = p_user;
  perform app.audit(p_org, 'pw_clear_pin', 'pw_viewers', null, jsonb_build_object('user', p_user));
end $$;

-- 名单里有谁（给名单里的人看）
create or replace function app.pw_viewer_list(p_org uuid) returns table (user_id uuid, name text, on_list boolean, has_pin boolean)
language sql stable security definer set search_path = app, public, extensions as $$
  select m.user_id, coalesce(e.short_name, e.full_name, m.user_id::text), coalesce(not v.removed, false), coalesce(v.pin_hash is not null and not v.removed, false)
  from app.members m left join app.employees e on e.id = m.employee_id left join app.pw_viewers v on v.org_id = m.org_id and v.user_id = m.user_id
  where m.org_id = p_org and 'admin' = any(m.roles::text[]) and m.active
    and exists (select 1 from app.staff_accounts a where a.user_id = m.user_id)
    and exists (select 1 from app.pw_viewers me where me.org_id = p_org and me.user_id = app.uid() and not me.removed)
$$;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function app.pw_reveal_state(uuid), app.pw_set_pin(uuid, text, text), app.pw_unlock(uuid, text), app.pw_token_ok(uuid, text),
      app.staff_passwords(uuid, text), app.pw_viewer_set(uuid, uuid, boolean), app.pw_viewer_list(uuid), app.pw_clear_pin(uuid, uuid) from public;
    grant execute on function app.pw_reveal_state(uuid), app.pw_set_pin(uuid, text, text), app.pw_unlock(uuid, text),
      app.staff_passwords(uuid, text), app.pw_viewer_set(uuid, uuid, boolean), app.pw_viewer_list(uuid), app.pw_clear_pin(uuid, uuid) to authenticated;
  end if;
end $$;
