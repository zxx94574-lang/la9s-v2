-- 0117 工号登录在真服务器上的修正（12-01 搬上 la9s-staging 时发现）
-- 锁住 / 停用的账号原来写 banned_until = 'infinity'：登录服务读不了这个值，连「密码不对」都变成 500 报错。
-- 改成一个很远的日期（2999 年），效果一样是登不上，但报的是正常的「账号被停用」。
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
        '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('login', $4), '', '', '', '', case when $5 then null else '2999-01-01'::timestamptz end)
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
revoke execute on function app.staff_auth_sync(uuid) from public;

do $$ begin
  if to_regclass('auth.users') is not null then
    execute $q$update auth.users set banned_until = '2999-01-01'::timestamptz where banned_until = 'infinity'::timestamptz$q$;
  end if;
end $$;
