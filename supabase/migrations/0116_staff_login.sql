-- 0116 工号 + 密码登录（320）。0060 已经有：工号 = 登录名、中方设密码、锁 / 解锁。这里补齐「真的能用它登录」：
--   · 一人一个登录身份（user_id），对应 members 里一行：岗位 = 档案里的系统岗位 + 额外岗位（一个账号可以挂几个岗位）
--   · 中方设 / 重设密码后，员工第一次登录必须自己改一次密码
--   · 停用（离职）或锁住 → 这个身份立刻失效，数据库里什么都读不到
--   · 服务器（Supabase）上同时建好登录用户：登录名 工号@staff.la9s.com，密码同一份；浏览器版没有这张表，自动跳过
alter table app.staff_accounts add column if not exists user_id uuid unique;
alter table app.staff_accounts add column if not exists must_change boolean not null default true;
alter table app.staff_accounts add column if not exists extra_roles text[] not null default '{}';

create or replace function app.staff_login_email(p_login text) returns text language sql immutable as $$
  select lower(trim(p_login)) || '@staff.la9s.com'
$$;

-- 账号 → 成员行。只管它自己建的那一行（演示身份那些行不碰）
create or replace function app.staff_member_sync(p_employee uuid) returns void language plpgsql security definer set search_path = app, public as $$
declare a app.staff_accounts; e app.employees; v_roles app.role_name[]; v_ok boolean;
begin
  select * into a from app.staff_accounts where employee_id = p_employee;
  if a.employee_id is null then return; end if;
  select * into e from app.employees where id = p_employee;
  if a.user_id is null then
    if a.pass_hash is null then return; end if;            -- 还没设过密码：不建身份
    update app.staff_accounts set user_id = gen_random_uuid() where employee_id = p_employee returning * into a;
  end if;
  select coalesce(array_agg(distinct r::app.role_name), '{}') into v_roles
    from unnest(array[e.sys_role] || coalesce(a.extra_roles, '{}')) r
    where r is not null and r <> '' and r in (select enumlabel from pg_enum where enumtypid = 'app.role_name'::regtype) and r not in ('boss', 'clerk');
  v_ok := coalesce(e.active, true) and not a.locked and a.pass_hash is not null and cardinality(v_roles) > 0;
  insert into app.members (user_id, org_id, employee_id, roles, active) values (a.user_id, a.org_id, p_employee, case when cardinality(v_roles) > 0 then v_roles else '{viewer}'::app.role_name[] end, v_ok)
  on conflict (user_id, org_id) do update set employee_id = excluded.employee_id, roles = excluded.roles, active = excluded.active;
end $$;

-- 账号 → 服务器上的登录用户（只有 Supabase 上有 auth.users；浏览器版 / 测试里没有，直接返回）
create or replace function app.staff_auth_sync(p_employee uuid) returns void language plpgsql security definer set search_path = app, public as $$
declare a app.staff_accounts; v_ok boolean; v_email text;
begin
  if to_regclass('auth.users') is null or to_regclass('auth.identities') is null then return; end if;
  select * into a from app.staff_accounts where employee_id = p_employee;
  if a.user_id is null or a.pass_hash is null then return; end if;
  select m.active into v_ok from app.members m where m.user_id = a.user_id and m.org_id = a.org_id;
  v_email := app.staff_login_email(a.login);
  execute $q$
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at,
        raw_app_meta_data, raw_user_meta_data, confirmation_token, recovery_token, email_change, email_change_token_new, banned_until)
    values ('00000000-0000-0000-0000-000000000000', $1, 'authenticated', 'authenticated', $2, $3, now(), now(), now(),
        '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('login', $4), '', '', '', '', case when $5 then null else 'infinity'::timestamptz end)
    on conflict (id) do update set email = excluded.email, encrypted_password = excluded.encrypted_password, updated_at = now(),
        raw_user_meta_data = excluded.raw_user_meta_data, banned_until = excluded.banned_until
  $q$ using a.user_id, v_email, a.pass_hash, a.login, coalesce(v_ok, false);
  execute $q$
    insert into auth.identities (id, user_id, provider_id, provider, identity_data, created_at, updated_at, last_sign_in_at)
    values (gen_random_uuid(), $1, $1::text, 'email', jsonb_build_object('sub', $1::text, 'email', $2, 'email_verified', true, 'phone_verified', false), now(), now(), now())
    on conflict (provider_id, provider) do update set identity_data = excluded.identity_data, updated_at = now()
  $q$ using a.user_id, v_email;
  if not coalesce(v_ok, false) and to_regclass('auth.sessions') is not null then   -- 停用 / 锁住：把已经登录着的会话也踢掉
    execute 'delete from auth.sessions where user_id = $1' using a.user_id;
  end if;
end $$;

create or replace function app.staff_sync(p_employee uuid) returns void language plpgsql security definer set search_path = app, public as $$
begin perform app.staff_member_sync(p_employee); perform app.staff_auth_sync(p_employee); end $$;
revoke execute on function app.staff_member_sync(uuid), app.staff_auth_sync(uuid), app.staff_sync(uuid) from public;

-- 中方设 / 重设密码：设完员工下次登录必须自己改
create or replace function app.set_staff_password(p_employee uuid, p_password text)
returns void language plpgsql security definer set search_path = app, public as $$
declare a app.staff_accounts;
begin
  select * into a from app.staff_accounts where employee_id = p_employee;
  if a.employee_id is null then raise exception 'NOT_FOUND: 这个员工还没有工号，先在档案里填工号'; end if;
  perform app.require_role(a.org_id, 'admin');
  if length(coalesce(p_password, '')) < 6 then raise exception 'VALIDATION: 密码至少 6 位'; end if;
  update app.staff_accounts set pass_hash = crypt(p_password, gen_salt('bf')), pass_set_at = now(), pass_set_by = app.uid(), fail_count = 0, must_change = true where employee_id = p_employee;
  perform app.staff_sync(p_employee);
  perform app.audit(a.org_id, 'set_staff_password', 'staff_accounts', p_employee, jsonb_build_object('login', a.login));
end $$;

create or replace function app.set_staff_lock(p_employee uuid, p_locked boolean)
returns void language plpgsql security definer set search_path = app, public as $$
declare a app.staff_accounts; e app.employees;
begin
  select * into a from app.staff_accounts where employee_id = p_employee;
  if a.employee_id is null then raise exception 'NOT_FOUND: 这个员工还没有工号'; end if;
  perform app.require_role(a.org_id, 'admin');
  select * into e from app.employees where id = p_employee;
  if not coalesce(p_locked, true) then
    if a.pass_hash is null then raise exception 'VALIDATION: 先设密码，才能解锁'; end if;
    if not e.active then raise exception 'VALIDATION: 这个员工已经停用（离职），账号不能解锁'; end if;
  end if;
  update app.staff_accounts set locked = coalesce(p_locked, true), fail_count = 0 where employee_id = p_employee;
  perform app.staff_sync(p_employee);
  perform app.audit(a.org_id, case when coalesce(p_locked, true) then 'lock_staff_account' else 'unlock_staff_account' end, 'staff_accounts', p_employee, jsonb_build_object('login', a.login));
end $$;

-- 一个账号挂几个岗位：档案里的系统岗位是主岗位，这里是额外的
create or replace function app.set_staff_roles(p_employee uuid, p_roles text[])
returns void language plpgsql security definer set search_path = app, public as $$
declare a app.staff_accounts; v text[];
begin
  select * into a from app.staff_accounts where employee_id = p_employee;
  if a.employee_id is null then raise exception 'NOT_FOUND: 这个员工还没有工号'; end if;
  perform app.require_role(a.org_id, 'admin');
  select coalesce(array_agg(distinct r), '{}') into v from unnest(coalesce(p_roles, '{}')) r
    where r in (select enumlabel from pg_enum where enumtypid = 'app.role_name'::regtype) and r not in ('boss', 'clerk');
  if 'admin' = any(v) and not exists (select 1 from app.members m where m.user_id = app.uid() and m.org_id = a.org_id and 'admin' = any(m.roles::text[])) then
    raise exception 'PERMISSION_DENIED: 只有中方能给别人加「中方」岗位';
  end if;
  update app.staff_accounts set extra_roles = v where employee_id = p_employee;
  perform app.staff_sync(p_employee);
  perform app.audit(a.org_id, 'set_staff_roles', 'staff_accounts', p_employee, jsonb_build_object('login', a.login, 'roles', v));
end $$;

-- 员工自己改密码（第一次登录必须改；以后想改也用它）
create or replace function app.staff_change_password(p_old text, p_new text)
returns void language plpgsql security definer set search_path = app, public as $$
declare a app.staff_accounts;
begin
  select * into a from app.staff_accounts where user_id = app.uid();
  if a.employee_id is null then raise exception 'NOT_FOUND: 这个登录身份没有对应的工号账号'; end if;
  if a.locked then raise exception 'PERMISSION_DENIED: 账号已锁，找中方'; end if;
  if a.pass_hash is null or a.pass_hash <> crypt(coalesce(p_old, ''), a.pass_hash) then raise exception 'VALIDATION: 原密码不对'; end if;
  if length(coalesce(p_new, '')) < 8 then raise exception 'VALIDATION: 新密码至少 8 位'; end if;
  if p_new = p_old then raise exception 'VALIDATION: 新密码不能和原来的一样'; end if;
  if lower(p_new) = lower(a.login) then raise exception 'VALIDATION: 密码不能和工号一样'; end if;
  update app.staff_accounts set pass_hash = crypt(p_new, gen_salt('bf')), pass_set_at = now(), pass_set_by = app.uid(), must_change = false, fail_count = 0 where employee_id = a.employee_id;
  perform app.staff_auth_sync(a.employee_id);
  perform app.audit(a.org_id, 'staff_change_password', 'staff_accounts', a.employee_id, jsonb_build_object('login', a.login));
end $$;

-- 登录后前端问一句「我是谁」：工号、名字、岗位、要不要先改密码
create or replace function app.staff_me() returns jsonb language sql stable security definer set search_path = app, public as $$
  select jsonb_build_object('employee_id', e.id, 'emp_no', e.emp_no, 'name', coalesce(e.short_name, e.full_name), 'login', a.login,
      'must_change', coalesce(a.must_change, false), 'org_id', m.org_id, 'roles', to_jsonb(m.roles::text[]), 'active', m.active)
    from app.members m left join app.staff_accounts a on a.user_id = m.user_id left join app.employees e on e.id = coalesce(a.employee_id, m.employee_id)
    where m.user_id = app.uid() limit 1
$$;

-- 档案里改了系统岗位 / 停用 / 工号：身份跟着变
create or replace function app.trg_staff_account() returns trigger language plpgsql security definer set search_path = app, public as $$
begin
  if new.emp_no is null or trim(new.emp_no) = '' then
    if tg_op = 'UPDATE' then delete from app.staff_accounts where employee_id = new.id and pass_hash is null; end if;
    return new;
  end if;
  insert into app.staff_accounts (employee_id, org_id, login) values (new.id, new.org_id, upper(trim(new.emp_no)))
  on conflict (employee_id) do update set login = excluded.login;
  if not new.active then update app.staff_accounts set locked = true where employee_id = new.id; end if;
  perform app.staff_sync(new.id);
  return new;
end $$;
drop trigger if exists staff_account on app.employees;
create trigger staff_account after insert or update of emp_no, active, sys_role on app.employees for each row execute function app.trg_staff_account();

-- 中方看账号状态：多两列
drop view if exists app.v_staff_accounts;
create view app.v_staff_accounts as
  select a.employee_id, a.org_id, a.login, a.locked, (a.pass_hash is not null) as has_password, a.pass_set_at, a.last_login_at,
         a.must_change, a.extra_roles, (a.user_id is not null) as has_identity
  from app.staff_accounts a where app.has_role(a.org_id, array['admin']::app.role_name[]);

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on app.v_staff_accounts to authenticated;
    grant execute on function app.set_staff_password(uuid, text), app.set_staff_lock(uuid, boolean), app.set_staff_roles(uuid, text[]),
      app.staff_change_password(text, text), app.staff_me() to authenticated;
  end if;
end $$;
