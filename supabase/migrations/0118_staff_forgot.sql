-- 0118 员工忘记密码（Frank 12-01 23:25「忘记密码那一趴，一定要想好怎么搞」）
-- 员工没有邮箱、公司不接短信 / WhatsApp 接口 → 不能自助找回。做法：
--   登录页点「忘记密码」→ 填工号 → 系统记一条「这个人忘记密码了」→ 中方的紧急待办里出现
--   → 中方在员工档案里重设一个密码，当面 / WhatsApp 告诉他 → 他登录后必须自己再改一次。
-- 不登录就能调，所以：工号对不对都回同一句话（不让人试出哪些工号存在）；同一个人没了结之前不重复记；全公司一小时最多 30 条。
create table if not exists app.staff_reset_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.orgs(id),
  employee_id uuid not null references app.employees(id),
  login text not null,
  requested_at timestamptz not null default now(),
  done_at timestamptz,
  done_by uuid
);
create index if not exists staff_reset_open on app.staff_reset_requests (org_id) where done_at is null;
alter table app.staff_reset_requests enable row level security;
drop policy if exists staff_reset_admin on app.staff_reset_requests;
create policy staff_reset_admin on app.staff_reset_requests for select to authenticated using (app.has_role(org_id, array['admin']::app.role_name[]));
grant select on app.staff_reset_requests to authenticated;

create or replace function app.staff_forgot(p_login text) returns void language plpgsql security definer set search_path = app, public as $$
declare a app.staff_accounts; v_login text := upper(regexp_replace(coalesce(p_login, ''), '\s+', '', 'g'));
begin
  if length(v_login) < 2 or length(v_login) > 12 then return; end if;
  select s.* into a from app.staff_accounts s join app.employees e on e.id = s.employee_id where upper(s.login) = v_login and coalesce(e.active, true) limit 1;
  if a.employee_id is null then return; end if;
  if exists (select 1 from app.staff_reset_requests r where r.employee_id = a.employee_id and r.done_at is null) then return; end if;
  if (select count(*) from app.staff_reset_requests r where r.org_id = a.org_id and r.requested_at > now() - interval '1 hour') >= 30 then return; end if;
  insert into app.staff_reset_requests (org_id, employee_id, login) values (a.org_id, a.employee_id, a.login);
end $$;
revoke execute on function app.staff_forgot(text) from public;
grant execute on function app.staff_forgot(text) to authenticated;
do $$ begin if exists (select 1 from pg_roles where rolname = 'anon') then grant execute on function app.staff_forgot(text) to anon; end if; end $$;

-- 中方看：谁在等重设
create or replace function app.staff_reset_open(p_org uuid) returns table (id uuid, employee_id uuid, login text, name text, requested_at timestamptz)
language plpgsql stable security definer set search_path = app, public as $$
begin
  perform app.require_role(p_org, 'admin');
  return query select r.id, r.employee_id, r.login, coalesce(e.short_name, e.full_name), r.requested_at
    from app.staff_reset_requests r join app.employees e on e.id = r.employee_id where r.org_id = p_org and r.done_at is null order by r.requested_at;
end $$;

-- 中方：不用重设（比如他自己想起来了）
create or replace function app.staff_reset_dismiss(p_id uuid) returns void language plpgsql security definer set search_path = app, public as $$
declare r app.staff_reset_requests;
begin
  select * into r from app.staff_reset_requests where id = p_id;
  if r.id is null then return; end if;
  perform app.require_role(r.org_id, 'admin');
  update app.staff_reset_requests set done_at = now(), done_by = app.uid() where id = p_id and done_at is null;
end $$;

-- 重设密码的同时把请求了结（函数体 = 0116 的 + 一行）
create or replace function app.set_staff_password(p_employee uuid, p_password text)
returns void language plpgsql security definer set search_path = app, public as $$
declare a app.staff_accounts;
begin
  select * into a from app.staff_accounts where employee_id = p_employee;
  if a.employee_id is null then raise exception 'NOT_FOUND: 这个员工还没有工号，先在档案里填工号'; end if;
  perform app.require_role(a.org_id, 'admin');
  if length(coalesce(p_password, '')) < 6 then raise exception 'VALIDATION: 密码至少 6 位'; end if;
  update app.staff_accounts set pass_hash = crypt(p_password, gen_salt('bf')), pass_set_at = now(), pass_set_by = app.uid(), fail_count = 0, must_change = true where employee_id = p_employee;
  update app.staff_reset_requests set done_at = now(), done_by = app.uid() where employee_id = p_employee and done_at is null;   -- 0118：重设了 = 这个人的「忘记密码」了结
  perform app.staff_sync(p_employee);
  perform app.audit(a.org_id, 'set_staff_password', 'staff_accounts', p_employee, jsonb_build_object('login', a.login));
end $$;

-- 账号状态多一列：这个人什么时候点的「忘记密码」（还没了结的）
create or replace view app.v_staff_accounts as
  select a.employee_id, a.org_id, a.login, a.locked, (a.pass_hash is not null) as has_password, a.pass_set_at, a.last_login_at,
         a.must_change, a.extra_roles, (a.user_id is not null) as has_identity,
         (select max(r.requested_at) from app.staff_reset_requests r where r.employee_id = a.employee_id and r.done_at is null) as reset_asked_at
  from app.staff_accounts a where app.has_role(a.org_id, array['admin']::app.role_name[]);

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on app.v_staff_accounts to authenticated;
    grant execute on function app.staff_reset_open(uuid), app.staff_reset_dismiss(uuid), app.set_staff_password(uuid, text) to authenticated;
  end if;
end $$;
