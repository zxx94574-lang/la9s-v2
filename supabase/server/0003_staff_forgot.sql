-- 只在服务器上跑：登录页（没登录）调得到的「忘记密码」入口。只转给 app.staff_forgot，别的什么都做不了。
create or replace function public.staff_forgot(p_login text) returns void language sql security definer set search_path = app, public as $$
  select app.staff_forgot(p_login)
$$;
revoke all on function public.staff_forgot(text) from public;
grant execute on function public.staff_forgot(text) to anon, authenticated;
