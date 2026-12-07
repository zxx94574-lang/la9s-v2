-- 12-07 数据通道第四版（Frank：用员工的账号要能直接改，相当于登录他的账号用——他在测试，要换不同岗位的账号做事）。
-- 在 0004 的基础上加一样：请求头 x-la9s-actas = 1 时，「以员工身份」这一句不再回滚，照常生效。
-- 谁能用没变：只有「谁能看密码」名单里的中方（app.can_view_as）。不带这个头 = 老样子，只看、跑完回滚。
-- 留痕：这一句里每条操作记录自动带 acted_by = 真正动手的中方（0139 的触发器读 app.acted_by）。
create or replace function public.exec_sql(q text)
returns jsonb language plpgsql security invoker set search_path = exec_guard, pg_catalog, app, public as $$
declare r jsonb; l text := lower(q); v_uid uuid := auth.uid(); v_role text := current_user; v_dev text; v_va text; v_act text; v_claims text; v_sub0 text; v_who text; d text; v_gate text;
begin
  if v_uid is null then raise exception 'NOT_AUTHENTICATED: 请先登录'; end if;
  if l ~ '(set_config|current_setting|pg_catalog|information_schema|pg_sleep|pg_read|pg_ls|pg_stat|lo_import|lo_export|dblink|copy\s|pg_terminate|pg_cancel|pg_advisory|\mset\s+(role|session|local)|\mreset\M|\mlisten\M|\mnotify\M|u&[''"]|exec_sql|exec_guard|auth\.(users|identities|sessions|refresh_tokens)|vault\.|storage\.)' then
    raise exception 'FORBIDDEN: 这条查询不允许';
  end if;
  if length(q) > 200000 then raise exception 'FORBIDDEN: 查询太长'; end if;
  begin
    v_dev := pg_catalog.current_setting('request.headers', true)::json->>'x-la9s-device';
    v_va := pg_catalog.current_setting('request.headers', true)::json->>'x-la9s-viewas';
    v_act := pg_catalog.current_setting('request.headers', true)::json->>'x-la9s-actas';
  exception when others then v_dev := null; v_va := null; v_act := null; end;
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
    if v_act = '1' then
      -- 直接用他的账号操作: 以他的身份跑、照常生效; 跑完把身份换回来. 中途报错整句作废 (事务回滚, 身份也跟着回去)
      v_sub0 := pg_catalog.current_setting('request.jwt.claim.sub', true);
      begin
        select coalesce(e.short_name, e.full_name) into v_who from app.members m join app.employees e on e.id = m.employee_id where m.user_id = v_uid limit 1;
      exception when others then v_who := null; end;
      perform pg_catalog.set_config('app.acted_by', coalesce(v_who, v_uid::text), true);
      perform pg_catalog.set_config('request.jwt.claims', jsonb_set(coalesce(nullif(v_claims, ''), '{}')::jsonb, '{sub}', to_jsonb(v_va))::text, true);
      perform pg_catalog.set_config('request.jwt.claim.sub', v_va, true);
      execute 'select coalesce(jsonb_agg(t), ''[]''::jsonb) from (' || q || ') t' into r;
      perform pg_catalog.set_config('request.jwt.claims', coalesce(v_claims, ''), true);
      perform pg_catalog.set_config('request.jwt.claim.sub', coalesce(v_sub0, ''), true);
      perform pg_catalog.set_config('app.acted_by', '', true);
      if auth.uid() is distinct from v_uid or current_user is distinct from v_role then raise exception 'FORBIDDEN: 身份被改动，这次查询作废'; end if;
      return r;
    end if;
    begin
      perform pg_catalog.set_config('request.jwt.claims', jsonb_set(coalesce(nullif(v_claims, ''), '{}')::jsonb, '{sub}', to_jsonb(v_va))::text, true);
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
