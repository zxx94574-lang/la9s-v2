-- 0127 密码规矩 + 统一初始密码 + 只有名单里的人能切换账号（Frank 12-04 10:40）
--   · 密码至少 8 位，要同时有字母和数字，不能是工号、不能是常见弱密码（中方设的、员工自己改的都一样）
--   · 「统一初始密码」：中方填一个密码，给所有有工号、在职、没删的员工一次设好 + 解锁 + 下次登录必须自己改；
--     改完的新密码照样加密存一份，名单里的人（现在只有 Frank）在员工档案的密码列能看到
--   · 中方设的初始 / 重设密码有效期默认 3 天（org_settings pw_policy.init_days）：过期没改 → 服务器上什么都查不了，要中方重设
--   · 还没改初始密码的账号：服务器上只能「我是谁 / 改密码 / 设备」三样，别的全拒（server/0004 用 app.pw_gate）
--   · 以别人身份查看（员工 / 客户老板 / 门店）只有「谁能看密码」名单里的人能用（Frank 12-04：只有我能切换）
alter table app.staff_accounts add column if not exists init_expires_at timestamptz;

create or replace function app.pw_problem(p_pw text, p_login text default null) returns text
language sql immutable as $$
  select case
    when length(coalesce(p_pw, '')) < 8 then '密码至少 8 位'
    when p_pw !~ '[A-Za-z]' or p_pw !~ '[0-9]' then '密码要同时有字母和数字'
    when p_login is not null and position(lower(p_login) in lower(p_pw)) > 0 then '密码里不能带工号'
    when lower(p_pw) in ('password1', 'password123', 'abcd1234', 'a1234567', 'qwer1234', 'qwerty123', '1234abcd', '12345678a', 'aa123456', 'la9s1234', 'la9s2026', 'la&9s123', 'azerty123', 'admin123', 'admin1234')
      then '这个密码太常见，换一个'
    when p_pw ~ '^(.)\1+$' then '这个密码太简单，换一个'
    else null end
$$;

create or replace function app.pw_init_days(p_org uuid) returns int language sql stable security definer set search_path = app, public as $$
  select greatest(1, least(30, coalesce((select (value->>'init_days')::int from app.org_settings where org_id = p_org and key = 'pw_policy'), 3)))
$$;

-- 中方设 / 重设一个人的密码
create or replace function app.set_staff_password(p_employee uuid, p_password text)
returns void language plpgsql security definer set search_path = app, public, extensions as $$
declare a app.staff_accounts; v_err text;
begin
  select * into a from app.staff_accounts where employee_id = p_employee;
  if a.employee_id is null then raise exception 'NOT_FOUND: 这个员工还没有工号，先在档案里填工号'; end if;
  perform app.require_role(a.org_id, 'admin');
  v_err := app.pw_problem(p_password, a.login);
  if v_err is not null then raise exception 'VALIDATION: %', v_err; end if;
  update app.staff_accounts set pass_hash = crypt(p_password, gen_salt('bf')), pass_enc = pgp_sym_encrypt(p_password, app.pw_key()),
    pass_set_at = now(), pass_set_by = app.uid(), fail_count = 0, must_change = true,
    init_expires_at = now() + make_interval(days => app.pw_init_days(a.org_id)) where employee_id = p_employee;
  update app.staff_reset_requests set done_at = now(), done_by = app.uid() where employee_id = p_employee and done_at is null;
  perform app.staff_sync(p_employee);
  perform app.audit(a.org_id, 'set_staff_password', 'staff_accounts', p_employee, jsonb_build_object('login', a.login));
end $$;

-- 员工自己改密码（第一次登录强制改）
create or replace function app.staff_change_password(p_old text, p_new text)
returns void language plpgsql security definer set search_path = app, public, extensions as $$
declare a app.staff_accounts; v_err text;
begin
  select * into a from app.staff_accounts where user_id = app.uid();
  if a.employee_id is null then raise exception 'NOT_FOUND: 这个登录身份没有对应的工号账号'; end if;
  if a.locked then raise exception 'PERMISSION_DENIED: 账号已锁，找中方'; end if;
  if a.must_change and a.init_expires_at is not null and a.init_expires_at < now() then raise exception 'EXPIRED: 初始密码已经过期，找中方重设一次'; end if;
  if a.pass_hash is null or a.pass_hash <> crypt(coalesce(p_old, ''), a.pass_hash) then raise exception 'VALIDATION: 原密码不对'; end if;
  v_err := app.pw_problem(p_new, a.login);
  if v_err is not null then raise exception 'VALIDATION: %', v_err; end if;
  if p_new = p_old then raise exception 'VALIDATION: 新密码不能和原来的一样'; end if;
  update app.staff_accounts set pass_hash = crypt(p_new, gen_salt('bf')), pass_enc = pgp_sym_encrypt(p_new, app.pw_key()),
    pass_set_at = now(), pass_set_by = app.uid(), must_change = false, fail_count = 0, init_expires_at = null where employee_id = a.employee_id;
  perform app.staff_auth_sync(a.employee_id);
  perform app.audit(a.org_id, 'staff_change_password', 'staff_accounts', a.employee_id, jsonb_build_object('login', a.login));
end $$;

-- 统一初始密码：所有有工号、在职、没删的员工（不含你自己）；p_skip_changed = 跳过已经自己改过密码的人
create or replace function app.staff_set_initial_password(p_org uuid, p_password text, p_skip_changed boolean default true)
returns jsonb language plpgsql security definer set search_path = app, public, extensions as $$
declare a app.staff_accounts; v_err text; v_hash text; v_enc bytea; v_n int := 0; v_logins text[] := '{}'; v_days int;
begin
  perform app.require_role(p_org, 'admin');
  v_err := app.pw_problem(p_password, null);
  if v_err is not null then raise exception 'VALIDATION: %', v_err; end if;
  v_hash := crypt(p_password, gen_salt('bf')); v_enc := pgp_sym_encrypt(p_password, app.pw_key()); v_days := app.pw_init_days(p_org);
  for a in select s.* from app.staff_accounts s join app.employees e on e.id = s.employee_id
      where s.org_id = p_org and coalesce(e.active, true) and e.deleted_at is null
        and s.user_id is distinct from app.uid()
        and position(lower(s.login) in lower(p_password)) = 0
        and (not coalesce(p_skip_changed, true) or s.pass_hash is null or s.must_change)
      order by s.login loop
    update app.staff_accounts set pass_hash = v_hash, pass_enc = v_enc, pass_set_at = now(), pass_set_by = app.uid(), fail_count = 0,
      must_change = true, locked = false, init_expires_at = now() + make_interval(days => v_days) where employee_id = a.employee_id;
    update app.staff_reset_requests set done_at = now(), done_by = app.uid() where employee_id = a.employee_id and done_at is null;
    perform app.staff_sync(a.employee_id);
    v_n := v_n + 1; v_logins := v_logins || a.login;
  end loop;
  perform app.audit(p_org, 'staff_set_initial_password', 'staff_accounts', null, jsonb_build_object('count', v_n, 'logins', to_jsonb(v_logins), 'days', v_days, 'skip_changed', p_skip_changed));
  return jsonb_build_object('count', v_n, 'logins', to_jsonb(v_logins), 'days', v_days);
end $$;

-- 服务器数据通道每次问：这个登录身份现在能不能正常用（null = 能；MUST_CHANGE = 先改密码；EXPIRED = 初始密码过期）
create or replace function app.pw_gate() returns text language sql stable security definer set search_path = app, public as $$
  select case when a.must_change and a.init_expires_at is not null and a.init_expires_at < now() then 'EXPIRED'
              when a.must_change then 'MUST_CHANGE' else null end
  from (select 1) x left join app.staff_accounts a on a.user_id = app.uid()
$$;

create or replace function app.staff_me() returns jsonb language sql stable security definer set search_path = app, public as $$
  select jsonb_build_object('employee_id', e.id, 'emp_no', e.emp_no, 'name', coalesce(e.short_name, e.full_name), 'login', a.login,
      'must_change', coalesce(a.must_change, false), 'init_expires_at', a.init_expires_at,
      'expired', coalesce(a.must_change and a.init_expires_at < now(), false),
      'org_id', m.org_id, 'roles', to_jsonb(m.roles::text[]), 'active', m.active)
    from app.members m left join app.staff_accounts a on a.user_id = m.user_id left join app.employees e on e.id = coalesce(a.employee_id, m.employee_id)
    where m.user_id = app.uid() limit 1
$$;

-- 以别人身份查看：只有「谁能看密码」名单里的人；对象 = 本公司员工账号、本公司客户的老板 / 门店账号
create or replace function app.can_view_as(p_target text) returns boolean
language sql stable security definer set search_path = app, public as $$
  select exists (
    select 1 from app.members me join app.pw_viewers v on v.org_id = me.org_id and v.user_id = me.user_id and not v.removed
    where me.user_id = app.uid() and me.active and 'admin' = any(me.roles::text[])
      and (exists (select 1 from app.members them where them.org_id = me.org_id and them.user_id::text = p_target)
        or exists (select 1 from app.customer_accounts ca where ca.org_id = me.org_id and ca.user_id::text = p_target)
        or exists (select 1 from app.members them join app.customers c on c.linked_org_id = them.org_id
                   where c.org_id = me.org_id and them.user_id::text = p_target and them.roles && array['boss','clerk']::app.role_name[])))
$$;
create or replace function app.can_switch(p_org uuid) returns boolean
language sql stable security definer set search_path = app, public as $$
  select app.has_role(p_org, array['admin']::app.role_name[]) and exists (select 1 from app.pw_viewers where org_id = p_org and user_id = app.uid() and not removed)
$$;

create or replace view app.v_staff_accounts as
  select a.employee_id, a.org_id, a.login, a.locked, (a.pass_hash is not null) as has_password, a.pass_set_at, a.last_login_at,
         a.must_change, a.extra_roles, (a.user_id is not null) as has_identity,
         (select max(r.requested_at) from app.staff_reset_requests r where r.employee_id = a.employee_id and r.done_at is null) as reset_asked_at,
         a.init_expires_at
  from app.staff_accounts a where app.has_role(a.org_id, array['admin']::app.role_name[]);

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on app.v_staff_accounts to authenticated;
    revoke all on function app.staff_set_initial_password(uuid, text, boolean), app.pw_gate(), app.can_switch(uuid), app.pw_init_days(uuid) from public;
    grant execute on function app.staff_set_initial_password(uuid, text, boolean), app.pw_gate(), app.can_switch(uuid), app.pw_problem(text, text) to authenticated;
  end if;
end $$;
