-- 0120 服务器上「上次登录」一直是空的（12-02 深检）：登录由登录服务管，不经过我们的函数，last_login_at 没人写。
-- 进系统时前端调一下 staff_seen()：只更新自己那一行，十分钟内不重复写。
create or replace function app.staff_seen() returns void language sql security definer set search_path = app, public as $$
  update app.staff_accounts set last_login_at = now()
   where user_id = app.uid() and app.uid() is not null and (last_login_at is null or last_login_at < now() - interval '10 minutes')
$$;
revoke execute on function app.staff_seen() from public;
do $$ begin if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function app.staff_seen() to authenticated; end if; end $$;
