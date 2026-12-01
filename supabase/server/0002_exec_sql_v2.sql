-- 服务器版前端的数据通道，第二版（12-01，319）。只在 Supabase 上跑，浏览器版不需要。
-- 安全靠的是数据库本身，不靠这个函数：它用「登录员工」那个角色执行（security invoker）——
--   能读哪些行 = 行级权限；哪些列读不到（成本 / 工资）= 列权限；能调哪些函数 = 执行权 + 函数里的岗位检查（0115 收口，tests/security 守着）。
-- 这个函数自己只多做一件事：不让调用的人在查询里把自己改成别人（改 request.jwt.claims）。三层：
--   ① 查询文本里不许出现 set_config / pg_catalog / U& 转义（绕过文本检查的唯一写法）等；
--   ② 执行时 search_path 最前面放一个同名的 set_config，谁调谁报错；
--   ③ 执行完再核对一遍「我还是我」，不是就整笔作废。
create schema if not exists exec_guard;
create or replace function exec_guard.set_config(text, text, boolean) returns text language plpgsql as $$
begin raise exception 'FORBIDDEN: 这条查询不允许'; end $$;
grant usage on schema exec_guard to authenticated;
grant execute on function exec_guard.set_config(text, text, boolean) to authenticated;

create or replace function public.exec_sql(q text)
returns jsonb language plpgsql security invoker set search_path = exec_guard, pg_catalog, app, public as $$
declare r jsonb; l text := lower(q); v_uid uuid := auth.uid(); v_role text := current_user;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED: 请先登录'; end if;
  if l ~ '(set_config|current_setting|pg_catalog|information_schema|pg_sleep|pg_read|pg_ls|pg_stat|lo_import|lo_export|dblink|copy\s|pg_terminate|pg_cancel|pg_advisory|\mset\s+(role|session|local)|\mreset\M|\mlisten\M|\mnotify\M|u&[''"]|exec_sql|exec_guard|auth\.(users|identities|sessions|refresh_tokens)|vault\.|storage\.)' then
    raise exception 'FORBIDDEN: 这条查询不允许';
  end if;
  if length(q) > 200000 then raise exception 'FORBIDDEN: 查询太长'; end if;
  execute 'select coalesce(jsonb_agg(t), ''[]''::jsonb) from (' || q || ') t' into r;
  if auth.uid() is distinct from v_uid or current_user is distinct from v_role then raise exception 'FORBIDDEN: 身份被改动，这次查询作废'; end if;
  return r;
end $$;
revoke all on function public.exec_sql(text) from public, anon;
grant execute on function public.exec_sql(text) to authenticated;
