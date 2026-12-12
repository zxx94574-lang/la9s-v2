-- 612 (Frank 12-12)：工作地点按职位设 —— 每个地点写明哪些职位在这里打卡（员工档案「职位」）；
-- 「不固定」的职位（销售、回收员这类，org_settings att_roaming）照旧：200 米内自动归成同一个点、等中方起名。
-- 别的职位：只认写了自己职位的地点；一个地点没写职位 = 谁都能在这打（老数据照旧能用）。只中方改，进变更记录。
alter table app.work_sites add column if not exists positions text[] not null default '{}';

insert into app.org_settings (org_id, key, value)
select o.id, 'att_roaming', '["SALES STAFF","SALES MANAGER","RECYCLING STAFF","销售","销售主管"]'::jsonb from app.orgs o
on conflict do nothing;

create or replace function app.att_roaming(p_org uuid) returns text[] language sql stable security definer set search_path = app, public as $$
  select coalesce((select array(select jsonb_array_elements_text(value)) from app.org_settings where org_id = p_org and key = 'att_roaming'), '{}'::text[]);
$$;

create or replace function app.upsert_site2(p_org uuid, p_id uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare v_id uuid := p_id; v_pos text[] := coalesce(array(select jsonb_array_elements_text(coalesce(p->'positions', '[]'::jsonb))), '{}');
  v_lat double precision := (p->>'lat')::double precision; v_lng double precision := (p->>'lng')::double precision; v_r int := coalesce(nullif(p->>'radius', '')::int, 100);
begin
  perform app.require_role(p_org, 'admin');
  if coalesce(trim(p->>'name'), '') = '' then raise exception 'VALIDATION: 地点要有名字'; end if;
  if v_lat is null or v_lng is null or v_lat not between -90 and 90 or v_lng not between -180 and 180 then raise exception 'VALIDATION: 坐标不对'; end if;
  if v_r < 20 or v_r > 5000 then raise exception 'VALIDATION: 范围在 20 到 5000 米之间'; end if;
  if v_id is null then
    insert into app.work_sites (org_id, name, kind, lat, lng, radius_m, active, positions, named)
    values (p_org, trim(p->>'name'), coalesce(nullif(p->>'kind', ''), 'warehouse'), v_lat, v_lng, v_r, coalesce((p->>'active')::boolean, true), v_pos, true) returning id into v_id;
  else
    update app.work_sites set name = trim(p->>'name'), kind = coalesce(nullif(p->>'kind', ''), kind), lat = v_lat, lng = v_lng, radius_m = v_r,
      active = coalesce((p->>'active')::boolean, active), positions = v_pos, named = true where id = v_id and org_id = p_org;
  end if;
  perform app.audit(p_org, case when p_id is null then 'site_create' else 'site_update' end, 'work_sites', v_id, p);
  return v_id;
end $$;

create or replace function app.set_att_roaming(p_org uuid, p_positions jsonb) returns void language plpgsql security definer set search_path = app, public as $$
begin
  perform app.require_role(p_org, 'admin');
  insert into app.org_settings (org_id, key, value) values (p_org, 'att_roaming', coalesce(p_positions, '[]'::jsonb))
  on conflict (org_id, key) do update set value = excluded.value;
  perform app.audit(p_org, 'att_roaming', 'org_settings', null, jsonb_build_object('positions', p_positions));
end $$;

-- 打卡：不固定的职位走「自动归点」；别的职位只认给自己职位设的地点（地点没写职位 = 谁都认）
create or replace function app.clock(p_org uuid, p_kind text, p_lat double precision, p_lng double precision, p_accuracy double precision, p_note text default null)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare v_emp uuid; v_roles app.role_name[]; v_sales boolean; s record; v_ok boolean; v_late boolean := false; st app.attendance_settings; v_id uuid; v_new boolean := false; v_site uuid; v_name text; v_d int;
  v_pos text; v_roam text[];
begin
  if not app.is_member(p_org) then raise exception 'PERMISSION_DENIED'; end if;
  if p_lat is null or p_lng is null then raise exception 'VALIDATION: 拿不到定位，打不了卡（手机要允许定位）'; end if;
  if p_kind not in ('in','out') then raise exception 'VALIDATION: 上班 / 下班'; end if;
  select employee_id, roles into v_emp, v_roles from app.members where user_id = app.uid() and org_id = p_org;
  select position into v_pos from app.employees where id = v_emp;
  v_roam := app.att_roaming(p_org);
  insert into app.attendance_settings (org_id) values (p_org) on conflict do nothing;
  select * into st from app.attendance_settings where org_id = p_org;
  -- 不固定 = 职位在 att_roaming 里，或者账号是销售 / 销售主管（老规矩，职位没填的也照旧）
  v_sales := coalesce(v_pos = any(v_roam), false) or 'sales' = any(v_roles) or 'sales_manager' = any(v_roles::text[]);
  if v_sales then
    select w.id, w.name, round(app.distance_m(p_lat, p_lng, w.lat, w.lng))::int as d into s
    from app.work_sites w where w.org_id = p_org and w.active and w.kind = 'market'
    order by app.distance_m(p_lat, p_lng, w.lat, w.lng) limit 1;
    if s.id is not null and s.d <= st.cluster_m then v_site := s.id; v_name := s.name; v_d := s.d;
    else
      insert into app.work_sites (org_id, name, kind, lat, lng, radius_m, active, named, auto)
      values (p_org, '新地点 ' || to_char(now() at time zone 'Africa/Abidjan', 'MM-DD HH24:MI'), 'market', p_lat, p_lng, st.cluster_m, true, false, true) returning id, name into v_site, v_name;
      v_d := 0; v_new := true;
    end if;
    v_ok := true;
  else
    select w.id, w.name, round(app.distance_m(p_lat, p_lng, w.lat, w.lng))::int as d, w.radius_m into s
    from app.work_sites w where w.org_id = p_org and w.active and w.kind in ('warehouse','office')
      and (cardinality(w.positions) = 0 or v_pos = any(w.positions))
    order by app.distance_m(p_lat, p_lng, w.lat, w.lng) limit 1;
    v_site := s.id; v_name := s.name; v_d := s.d;
    v_ok := s.id is not null and s.d <= s.radius_m + least(coalesce(p_accuracy, 0), st.max_accuracy_m);
  end if;
  if p_kind = 'in' then
    v_late := (now() at time zone 'Africa/Abidjan')::time > st.start_time + make_interval(mins => st.grace_min)
      and not exists (select 1 from app.attendance a where a.user_id = app.uid() and a.kind = 'in' and (a.at at time zone 'Africa/Abidjan')::date = (now() at time zone 'Africa/Abidjan')::date);
  end if;
  insert into app.attendance (org_id, employee_id, user_id, kind, lat, lng, accuracy_m, site_id, distance_m, ok, late, note)
  values (p_org, v_emp, app.uid(), p_kind, p_lat, p_lng, p_accuracy, v_site, v_d, v_ok, v_late, nullif(trim(p_note),'')) returning id into v_id;
  return jsonb_build_object('ok', v_ok, 'site', v_name, 'distance', v_d, 'late', v_late, 'new_site', v_new);
end $$;

revoke all on function app.att_roaming(uuid) from public;
revoke all on function app.upsert_site2(uuid, uuid, jsonb) from public;
revoke all on function app.set_att_roaming(uuid, jsonb) from public;
grant execute on function app.upsert_site2(uuid, uuid, jsonb), app.set_att_roaming(uuid, jsonb), app.att_roaming(uuid) to authenticated;
