-- 0180（655 / 656，Frank 12-31）：放假公告 + 打卡看板
--  · app.holidays：中方发一条放假公告（哪天到哪天 + 名字 + 一句话），所有人看得到；那几天不打卡不算缺勤，算出勤、工资照发
--  · 打卡从哪天开始算：org_settings att_start {date}（之前的日子不算缺卡）
--  · app.att_days(org, from, to)：每人每天一个结论（看板 / 日历 / 员工表都用这一份）
create table if not exists app.holidays (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  from_day date not null,
  to_day date not null,
  name text not null,
  note text,
  created_by uuid,
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by uuid,
  void_reason text,
  check (to_day >= from_day)
);
create index if not exists holidays_org_day on app.holidays (org_id, from_day, to_day);
alter table app.holidays enable row level security;
create policy holidays_read on app.holidays for select using (app.is_member(org_id));
grant select on app.holidays to authenticated;

create or replace function app.is_holiday(p_org uuid, p_day date) returns boolean
language sql stable security definer set search_path to 'app', 'public' as $$
  select exists (select 1 from app.holidays h where h.org_id = p_org and h.voided_at is null and p_day between h.from_day and h.to_day)
$$;

create or replace function app.att_start(p_org uuid) returns date
language sql stable security definer set search_path to 'app', 'public' as $$
  select coalesce((select nullif(value->>'date', '')::date from app.org_settings where org_id = p_org and key = 'att_start'), date '2000-01-01')
$$;

create or replace function app.att_start_set(p_org uuid, p_day date) returns void
language plpgsql security definer set search_path to 'app', 'public' as $$
begin
  perform app.require_role(p_org, 'admin');
  if p_day is null then raise exception 'VALIDATION: 要选一个日期'; end if;
  insert into app.org_settings (org_id, key, value, updated_by, updated_at) values (p_org, 'att_start', jsonb_build_object('date', p_day), app.uid(), now())
  on conflict (org_id, key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();
  perform app.audit(p_org, 'att_start_set', 'org_settings', null, jsonb_build_object('date', p_day));
end $$;

create or replace function app.holiday_save(p_org uuid, p jsonb) returns uuid
language plpgsql security definer set search_path to 'app', 'public' as $$
declare v_id uuid := nullif(p->>'id', '')::uuid; v_from date := nullif(p->>'from', '')::date; v_to date := coalesce(nullif(p->>'to', '')::date, nullif(p->>'from', '')::date);
  v_name text := nullif(trim(coalesce(p->>'name', '')), '');
begin
  perform app.require_role(p_org, 'admin');
  if v_from is null then raise exception 'VALIDATION: 要选放假从哪天到哪天'; end if;
  if v_to < v_from then raise exception 'VALIDATION: 结束日期不能早于开始日期'; end if;
  if v_to - v_from > 60 then raise exception 'VALIDATION: 一次放假最长 60 天'; end if;
  if v_name is null then raise exception 'VALIDATION: 要写假期的名字'; end if;
  if v_id is null then
    insert into app.holidays (org_id, from_day, to_day, name, note, created_by) values (p_org, v_from, v_to, v_name, nullif(trim(coalesce(p->>'note', '')), ''), app.uid()) returning id into v_id;
  else
    update app.holidays set from_day = v_from, to_day = v_to, name = v_name, note = nullif(trim(coalesce(p->>'note', '')), '') where id = v_id and org_id = p_org and voided_at is null;
    if not found then raise exception 'NOT_FOUND'; end if;
  end if;
  perform app.audit(p_org, 'holiday_save', 'holidays', v_id, jsonb_build_object('from', v_from, 'to', v_to, 'name', v_name));
  return v_id;
end $$;

create or replace function app.holiday_void(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path to 'app', 'public' as $$
declare h app.holidays;
begin
  select * into h from app.holidays where id = p_id;
  if h.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(h.org_id, 'admin');
  if coalesce(trim(p_reason), '') = '' then raise exception 'VALIDATION: 撤掉公告要写原因'; end if;
  update app.holidays set voided_at = now(), voided_by = app.uid(), void_reason = trim(p_reason) where id = p_id and voided_at is null;
  perform app.audit(h.org_id, 'holiday_void', 'holidays', p_id, jsonb_build_object('reason', trim(p_reason), 'from', h.from_day, 'to', h.to_day, 'name', h.name));
end $$;

-- 每人每天一个结论。只出「该上班的日子」（排班不是休息、入职以后、打卡启用以后、到今天为止）+ 休息日来打了卡的日子。
-- status：ok 正常 / late 迟到 / early 早退 / offsite 地点不对 / absent 没来 / leave 请假 / longleave 休长假 / holiday 放假
-- 谁能看谁：app.sees_emp（底层只看自己、主管看手下、其余看全部）。中方（DIRECTION）和没工号的不进看板。
create or replace function app.att_days(p_org uuid, p_from date, p_to date)
returns table(employee_id uuid, emp_no text, short_name text, department text, "position" text, day date, status text, in_at timestamptz, out_at timestamptz, early_note text, reason text)
language plpgsql stable security definer set search_path to 'app', 'public' as $$
#variable_conflict use_column
declare v_today date := (now() at time zone 'Africa/Abidjan')::date; v_start date := app.att_start(p_org);
begin
  if not app.is_member(p_org) then raise exception 'PERMISSION_DENIED' using errcode = '42501'; end if;
  if p_to - p_from > 400 then raise exception 'VALIDATION: 一次最多看 400 天'; end if;
  return query
  with emp as (
    select e.id, e.emp_no, coalesce(e.short_name, e.full_name) as nm, e.department, e.position, e.joined_on, coalesce(e.work_schedule, '{}'::jsonb) as ws
    from app.employees e
    where e.org_id = p_org and e.active and e.deleted_at is null and coalesce(e.emp_no, '') <> '' and coalesce(e.department, '') <> 'DIRECTION'
      and coalesce(app.sees_emp(p_org, e.id), false)),
  days as (
    select e.id, g::date as day,
      coalesce(e.ws->>(extract(dow from g)::int)::text, case when extract(dow from g) = 0 then 'off' else 'full' end) as mode
    from emp e, generate_series(greatest(p_from, v_start, coalesce(e.joined_on, p_from)), least(p_to, v_today), interval '1 day') g),
  pu as (
    select a.employee_id, (a.at at time zone 'Africa/Abidjan')::date as day,
      min(a.at) filter (where a.kind = 'in') as in_at, max(a.at) filter (where a.kind = 'out') as out_at,
      bool_or(coalesce(a.late, false)) as late, bool_or(coalesce(a.early, false)) as early, bool_or(not coalesce(a.ok, true)) as off_site,
      max(a.early_note) as early_note
    from app.attendance a where a.org_id = p_org and a.at >= p_from::timestamptz - interval '1 day' and a.at < p_to::timestamptz + interval '2 days' group by 1, 2),
  ap as (select x.employee_id, x.day from app.attendance_appeals x where x.org_id = p_org and x.status = 'approved'),
  lv as (select l.employee_id, l.day, max(l.kind) filter (where l.kind = 'full') as full_kind, max(l.reason) as reason from app.leaves l where l.org_id = p_org group by 1, 2),
  ll as (select l.employee_id, l.from_day, l.to_day, l.kind from app.long_leaves l where l.org_id = p_org and l.status = 'approved')
  select e.id, e.emp_no, e.nm, e.department, e.position, d.day,
    case
      when p.in_at is null and app.is_holiday(p_org, d.day) then 'holiday'
      when p.in_at is null and exists (select 1 from ll where ll.employee_id = e.id and d.day between ll.from_day and ll.to_day) then 'longleave'
      when p.in_at is null and l.full_kind is not null then 'leave'
      when p.in_at is null and a.day is not null then 'ok'
      when p.in_at is null then 'absent'
      when p.late and a.day is null then 'late'
      when p.early then 'early'
      when p.off_site then 'offsite'
      else 'ok' end,
    p.in_at, p.out_at, p.early_note,
    case when p.in_at is null and l.full_kind is not null then l.reason
         when p.in_at is null and app.is_holiday(p_org, d.day) then (select h.name from app.holidays h where h.org_id = p_org and h.voided_at is null and d.day between h.from_day and h.to_day order by h.from_day limit 1)
         when p.in_at is null then (select ll.kind from ll where ll.employee_id = e.id and d.day between ll.from_day and ll.to_day limit 1) end
  from emp e join days d on d.id = e.id
  left join pu p on p.employee_id = e.id and p.day = d.day
  left join ap a on a.employee_id = e.id and a.day = d.day
  left join lv l on l.employee_id = e.id and l.day = d.day
  where d.mode <> 'off' or p.in_at is not null;
end $$;

-- 工资的出勤天：放假的工作日算出勤（法定节假日带薪，Frank 12-31）；其余和 0138 一样
create or replace function app.attendance_days(p_org uuid, p_emp uuid, p_month date)
returns table(day date, punched boolean, late boolean, reported boolean, excused boolean, leave_frac numeric, worked numeric)
language sql stable security definer set search_path to 'app', 'public' as $$
  with st as (select * from app.attendance_settings where org_id = p_org),
  rule as (select coalesce((select (value->>'free')::int from app.org_settings where org_id = p_org and key = 'late_rules'), 2) as free,
                  coalesce((select (value->>'deduct')::boolean from app.org_settings where org_id = p_org and key = 'late_rules'), true) as deduct),
  m as (select date_trunc('month', p_month)::date as a, (date_trunc('month', p_month) + interval '1 month')::date as b),
  ins as (
    select (a.at at time zone 'Africa/Abidjan')::date as d, bool_or(coalesce(a.late, false)) as late,
      bool_or((a.at at time zone 'Africa/Abidjan')::time > st.start_time + make_interval(mins => st.late_absent_min)) as too_late
    from app.attendance a, st, m
    where a.org_id = p_org and a.employee_id = p_emp and a.kind = 'in'
      and (a.at at time zone 'Africa/Abidjan')::date >= m.a and (a.at at time zone 'Africa/Abidjan')::date < m.b
    group by 1),
  ok as (select ap.day as d from app.attendance_appeals ap, m where ap.org_id = p_org and ap.employee_id = p_emp and ap.status = 'approved' and ap.day >= m.a and ap.day < m.b),
  lv as (select l.day as d, app.leave_frac(l.kind, l.hours) as f from app.leaves l, m where l.employee_id = p_emp and l.day >= m.a and l.day < m.b),
  rep as (select r.day as d from app.late_reports r, m where r.employee_id = p_emp and r.day >= m.a and r.day < m.b),
  ll as (select x.day as d, x.paid from m, lateral app.ll_days(p_org, p_emp, m.a, m.b) x),
  hd as (
    select g::date as d from m, generate_series(m.a, m.b - 1, interval '1 day') g, app.employees e
    where e.id = p_emp and app.is_holiday(p_org, g::date)
      and g::date >= coalesce(e.joined_on, g::date) and (e.resigned_on is null or g::date <= e.resigned_on)
      and coalesce(coalesce(e.work_schedule, '{}'::jsonb)->>(extract(dow from g)::int)::text, case when extract(dow from g) = 0 then 'off' else 'full' end) <> 'off'),
  days as (select d from ins union select d from ok union select d from lv union select d from ll where paid union select d from hd),
  x as (
    select days.d, (ins.d is not null) as punched, coalesce(ins.late, false) as late, coalesce(ins.too_late, false) as too_late,
      (rep.d is not null) as reported, (ok.d is not null) as appealed, coalesce(lv.f, 0) as f, coalesce(ll.paid, false) as paid_leave, (hd.d is not null) as hol
    from days left join ins on ins.d = days.d left join ok on ok.d = days.d left join lv on lv.d = days.d left join rep on rep.d = days.d left join ll on ll.d = days.d left join hd on hd.d = days.d),
  y as (select x.*, case when x.late and x.reported and not x.appealed then row_number() over (partition by (x.late and x.reported and not x.appealed) order by x.d) end as rep_n from x)
  select y.d, y.punched, y.late, y.reported,
    (y.late and y.reported and y.rep_n <= rule.free) as excused, y.f,
    case
      when y.hol then 1
      when y.paid_leave then 1
      when y.appealed then greatest(0, 1 - y.f)
      when not y.punched then 0
      when y.too_late then 0
      when y.late and rule.deduct and not (y.reported and y.rep_n <= rule.free) and y.f = 0 then 0
      else greatest(0, 1 - y.f) end
  from y, rule
$$;

-- 异常统计（指标「打卡正常率」）：打卡启用以前的日子、放假的日子不算缺卡
create or replace function app.attendance_anomalies(p_org uuid, p_from date, p_to date)
returns table(employee_id uuid, short_name text, emp_no text, late integer, missing integer, late_reported integer, leave_days numeric)
language plpgsql stable security definer set search_path to 'app', 'public' as $$
#variable_conflict use_column
declare v_today date := (now() at time zone 'Africa/Abidjan')::date; v_start date := app.att_start(p_org);
begin
  perform app.require_role(p_org, 'admin', 'manager', 'sales_manager', 'finance');
  return query
  with emp as (
    select e.id, coalesce(e.short_name, e.full_name) as nm, e.emp_no, e.joined_on, coalesce(e.work_schedule, '{}'::jsonb) as ws
    from app.employees e where e.org_id = p_org and e.active and coalesce(e.emp_no, '') <> '' and coalesce(e.department, '') <> 'DIRECTION'),
  days as (
    select e.id, g::date as day from emp e, generate_series(greatest(p_from, v_start, coalesce(e.joined_on, p_from)), least(p_to, v_today), interval '1 day') g
    where coalesce(e.ws->>(extract(dow from g)::int)::text, case when extract(dow from g) = 0 then 'off' else 'full' end) <> 'off'
      and not app.is_holiday(p_org, g::date)),
  ins as (
    select a.employee_id, (a.at at time zone 'Africa/Abidjan')::date as day, bool_or(coalesce(a.late, false)) as late
    from app.attendance a where a.org_id = p_org and a.kind = 'in' and a.at >= p_from and a.at < p_to + 2 group by 1, 2),
  ok as (select ap.employee_id, ap.day from app.attendance_appeals ap where ap.org_id = p_org and ap.status = 'approved'),
  lv as (select l.employee_id, l.day, app.leave_frac(l.kind, l.hours) as f from app.leaves l where l.org_id = p_org),
  rep as (select r.employee_id, r.day from app.late_reports r where r.org_id = p_org),
  ll as (select l.employee_id, l.from_day, l.to_day from app.long_leaves l where l.org_id = p_org and l.status = 'approved')
  select e.id, e.nm, e.emp_no,
    count(*) filter (where i.late and o.day is null and r.day is null)::int,
    count(*) filter (where i.day is null and o.day is null and l.day is null and not exists (select 1 from ll where ll.employee_id = e.id and d.day between ll.from_day and ll.to_day) and d.day < v_today)::int,
    count(*) filter (where i.late and o.day is null and r.day is not null)::int,
    (coalesce(sum(l.f), 0) + count(*) filter (where l.day is null and exists (select 1 from ll where ll.employee_id = e.id and d.day between ll.from_day and ll.to_day)))::numeric
  from emp e join days d on d.id = e.id
  left join ins i on i.employee_id = e.id and i.day = d.day
  left join ok o on o.employee_id = e.id and o.day = d.day
  left join lv l on l.employee_id = e.id and l.day = d.day
  left join rep r on r.employee_id = e.id and r.day = d.day
  group by 1, 2, 3;
end $$;

revoke all on function app.is_holiday(uuid, date), app.att_start(uuid), app.att_start_set(uuid, date), app.holiday_save(uuid, jsonb), app.holiday_void(uuid, text), app.att_days(uuid, date, date) from public;
grant execute on function app.is_holiday(uuid, date), app.att_start(uuid), app.att_start_set(uuid, date), app.holiday_save(uuid, jsonb), app.holiday_void(uuid, text), app.att_days(uuid, date, date) to authenticated;
