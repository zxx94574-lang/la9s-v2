-- 0141 (Frank 12-07): 指令跳过休假中的人 —— 定期指令 (自动生成的) 和按部门派的, 那天在批准的长假里就不派; 中方点名单独派给他的照派
create or replace function app.expand_directive(p_org uuid, p jsonb, p_parent uuid, p_period text, p_by uuid, p_due date)
returns int language plpgsql security definer set search_path = app, public as $$
declare v_group uuid := gen_random_uuid(); e record; n int := 0; v_dept text := nullif(p->>'dept', ''); v_mode text := coalesce(nullif(p->>'report_mode', ''), 'named');
  v_reporters uuid[] := coalesce((select array_agg(x::uuid) from jsonb_array_elements_text(case when jsonb_typeof(p->'reporters') = 'array' then p->'reporters' else '[]'::jsonb end) x), '{}');
  v_ass uuid[] := coalesce((select array_agg(x::uuid) from jsonb_array_elements_text(case when jsonb_typeof(p->'assignees') = 'array' then p->'assignees' else '[]'::jsonb end) x), '{}');
  v_day date := coalesce(p_due, (now() at time zone 'Africa/Abidjan')::date);
begin
  for e in
    select em.id, true as rep, null::text as dept from app.employees em where em.org_id = p_org and em.active and em.id = any(v_ass)
      and not (p_parent is not null and exists (select 1 from app.long_leaves l where l.employee_id = em.id and l.status = 'approved' and v_day between l.from_day and l.to_day))
    union all
    select em.id, (v_mode = 'all' or em.id = any(v_reporters)), v_dept from app.employees em
    where v_dept is not null and em.org_id = p_org and em.active and em.department = v_dept and not (em.id = any(v_ass))
      and not exists (select 1 from app.long_leaves l where l.employee_id = em.id and l.status = 'approved' and v_day between l.from_day and l.to_day)
  loop
    insert into app.directives (org_id, title, body, urgent, require_photo, assignee_employee_id, due_on, parent_id, period_key, created_by, attachments,
                                group_id, target_dept, report_mode, reporter, at_time)
    values (p_org, trim(p->>'title'), nullif(trim(coalesce(p->>'body', '')), ''), coalesce((p->>'urgent')::boolean, false), coalesce((p->>'require_photo')::boolean, false),
      e.id, p_due, p_parent, case when p_parent is null then null else p_period || ':' || e.id end, p_by,
      case when jsonb_typeof(p->'attachments') = 'array' then p->'attachments' else '[]'::jsonb end,
      v_group, e.dept, case when e.dept is not null then v_mode end, e.rep, nullif(p->>'at', ''))
    on conflict (parent_id, period_key) do nothing;
    if found then n := n + 1; end if;
  end loop;
  return n;
end $$;
