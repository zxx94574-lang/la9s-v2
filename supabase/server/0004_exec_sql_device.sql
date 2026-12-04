-- 12-04 数据通道第三版（在 0002 的基础上加两样）：
-- ① 设备管控（0126）：网页把设备号放在请求头 x-la9s-device；这台设备没批准 → 只能调 device_check / staff_me / device_list，别的全拒。
-- ② 中方「以员工身份看」（Frank 12-04：有每个账号的浏览权）：请求头 x-la9s-viewas = 那个员工的登录 id。
--    只有中方能用；查询在一个子事务里以那个员工的身份跑，跑完整个子事务回滚 —— 看到的就是他能看到的，一笔也改不了。
-- ③ 密码闸（0127）：中方设的初始 / 重设密码还没改成自己的 → 只能「我是谁 / 改密码 / 设备」，别的全拒；初始密码过期 → 连改都不行，找中方重设。
create or replace function public.exec_sql(q text)
returns jsonb language plpgsql security invoker set search_path = exec_guard, pg_catalog, app, public as $$
declare r jsonb; l text := lower(q); v_uid uuid := auth.uid(); v_role text := current_user; v_dev text; v_va text; v_claims text; d text; v_gate text;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED: 请先登录'; end if;
  if l ~ '(set_config|current_setting|pg_catalog|information_schema|pg_sleep|pg_read|pg_ls|pg_stat|lo_import|lo_export|dblink|copy\s|pg_terminate|pg_cancel|pg_advisory|\mset\s+(role|session|local)|\mreset\M|\mlisten\M|\mnotify\M|u&[''"]|exec_sql|exec_guard|auth\.(users|identities|sessions|refresh_tokens)|vault\.|storage\.)' then
    raise exception 'FORBIDDEN: 这条查询不允许';
  end if;
  if length(q) > 200000 then raise exception 'FORBIDDEN: 查询太长'; end if;
  begin
    v_dev := pg_catalog.current_setting('request.headers', true)::json->>'x-la9s-device';
    v_va := pg_catalog.current_setting('request.headers', true)::json->>'x-la9s-viewas';
  exception when others then v_dev := null; v_va := null; end;
  if not app.device_ok(v_dev) and l !~ '^\s*select\s+(app\.(device_check|staff_me|staff_seen|device_list)\(|org_id, roles, active from app\.members where user_id = auth\.uid\(\)\s*$)' then
    raise exception 'DEVICE_BLOCKED: 这台设备还没批准，等中方批准后才能用';
  end if;
  v_gate := app.pw_gate();
  if v_gate is not null and l !~ '^\s*select\s+(app\.(staff_me|staff_seen|staff_change_password|device_check|device_list)\(|org_id, roles, active from app\.members where user_id = auth\.uid\(\)\s*$)' then
    if v_gate = 'EXPIRED' then raise exception 'PASSWORD_EXPIRED: 初始密码已经过期，找中方重设一次'; end if;
    raise exception 'PASSWORD_CHANGE_REQUIRED: 先把密码改成你自己的';
  end if;
  if coalesce(v_va, '') <> '' and v_va <> v_uid::text and l !~ '^\s*select\s+app\.(device_check|staff_me|device_list)\(' then
    if not app.can_view_as(v_va) then raise exception 'FORBIDDEN: 只有中方能以别人身份查看'; end if;
    v_claims := pg_catalog.current_setting('request.jwt.claims', true);
    begin
      perform pg_catalog.set_config('request.jwt.claims', jsonb_set(coalesce(v_claims, '{}')::jsonb, '{sub}', to_jsonb(v_va))::text, true);
      perform pg_catalog.set_config('request.jwt.claim.sub', v_va, true);
      execute 'select coalesce(jsonb_agg(t), ''[]''::jsonb) from (' || q || ') t' into r;
      raise exception using errcode = 'P0V01', message = 'VIEWAS_DONE', detail = coalesce(r::text, '[]');
    exception when sqlstate 'P0V01' then
      get stacked diagnostics d = pg_exception_detail;
      r := d::jsonb;
    end;
    if auth.uid() is distinct from v_uid or current_user is distinct from v_role then raise exception 'FORBIDDEN: 身份被改动，这次查询作废'; end if;
    return r;
  end if;
  execute 'select coalesce(jsonb_agg(t), ''[]''::jsonb) from (' || q || ') t' into r;
  if auth.uid() is distinct from v_uid or current_user is distinct from v_role then raise exception 'FORBIDDEN: 身份被改动，这次查询作废'; end if;
  return r;
end $$;
revoke all on function public.exec_sql(text) from public, anon;
grant execute on function public.exec_sql(text) to authenticated;
