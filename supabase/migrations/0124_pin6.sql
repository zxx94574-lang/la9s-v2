-- 0124（Frank 12-04 09:52）二级密码 = 6 位数字
create or replace function app.pw_set_pin(p_org uuid, p_login_pw text, p_pin text) returns void
language plpgsql security definer set search_path = app, public, extensions as $$
declare a app.staff_accounts;
begin
  perform app.require_role(p_org, 'admin');
  if not exists (select 1 from app.pw_viewers where org_id = p_org and user_id = app.uid() and not removed) then raise exception 'PERMISSION_DENIED: 你不在能看密码的名单里'; end if;
  select * into a from app.staff_accounts where user_id = app.uid();
  if a.pass_hash is null or a.pass_hash <> crypt(coalesce(p_login_pw, ''), a.pass_hash) then raise exception 'VALIDATION: 登录密码不对'; end if;
  if coalesce(p_pin, '') !~ '^[0-9]{6}$' then raise exception 'VALIDATION: 二级密码要 6 位数字'; end if;
  update app.pw_viewers set pin_hash = crypt(p_pin, gen_salt('bf')), pin_set_at = now(), fail_count = 0, locked_until = null where org_id = p_org and user_id = app.uid();
  perform app.audit(p_org, 'pw_set_pin', 'pw_viewers', null, '{}'::jsonb);
end $$;
