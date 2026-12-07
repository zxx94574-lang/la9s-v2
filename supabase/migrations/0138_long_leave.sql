-- 0138 (Frank 12-07, 待改 581): 长假 / 产假 —— 起止日期 + 类型 + 带薪不带薪, 员工申请中方批 (中方登记直接生效); 批准的假期里自动「休假中」;
-- 带薪假的工作日算出勤 (底薪照发), 长假里没打卡不算异常. 0086 的短请假 (自己填不用批、不算出勤) 不动.
create table if not exists app.long_leaves (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.orgs(id),
  employee_id uuid not null references app.employees(id),
  kind text not null,
  paid boolean not null default true,
  from_day date not null,
  to_day date not null,
  reason text,
  proof text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by uuid, requested_at timestamptz not null default now(),
  decided_by uuid, decided_at timestamptz, decide_note text,
  check (to_day >= from_day)
);
create index if not exists long_leaves_emp on app.long_leaves (employee_id, from_day);
alter table app.long_leaves enable row level security;
create policy read_scope on app.long_leaves for select using (
  app.is_member(org_id) and (app.can_see_pay(org_id) or coalesce(employee_id = app.current_employee(org_id), false)));

-- 批准的长假里, [a, b) 之间按排班要上班的日子
create or replace function app.ll_days(p_org uuid, p_emp uuid, p_a date, p_b date)
returns table (day date, paid boolean) language sql stable security definer set search_path = app, public as $$
  select g::date, bool_or(l.paid)
  from app.long_leaves l join app.employees e on e.id = l.employee_id,
    generate_series(greatest(l.from_day, p_a), least(l.to_day, p_b - 1), interval '1 day') g
  where l.org_id = p_org and l.employee_id = p_emp and l.status = 'approved'
    and coalesce(coalesce(e.work_schedule, '{}'::jsonb)->>(extract(dow from g)::int)::text, case when extract(dow from g) = 0 then 'off' else 'full' end) <> 'off'
  group by 1
$$;

-- p: {employee_id?, kind, paid, from, to, reason?, proof?}. 员工给自己申请 = 等中方批; 中方登记 (给谁都行) = 直接生效
create or replace function app.long_leave_request(p_org uuid, p jsonb) returns uuid language plpgsql security definer set search_path = app, public as $$
declare v_me uuid := app.current_employee(p_org); v_emp uuid := coalesce(nullif(p->>'employee_id', '')::uuid, app.current_employee(p_org));
  v_admin boolean := app.has_role(p_org, array['admin']::app.role_name[]);
  v_from date := nullif(p->>'from', '')::date; v_to date := nullif(p->>'to', '')::date; v_kind text := nullif(trim(coalesce(p->>'kind', '')), ''); v_id uuid;
begin
  if not app.is_member(p_org) then raise exception 'PERMISSION_DENIED'; end if;
  if v_emp is null then raise exception 'VALIDATION: 这个账号没挂员工档案'; end if;
  if not v_admin and coalesce(v_emp <> v_me, true) then raise exception 'PERMISSION_DENIED: 只能给自己申请，替别人登记找中方'; end if;
  if not exists (select 1 from app.employees where id = v_emp and org_id = p_org) then raise exception 'NOT_FOUND'; end if;
  if v_kind is null then raise exception 'VALIDATION: 选假期类型'; end if;
  if v_from is null or v_to is null or v_to < v_from then raise exception 'VALIDATION: 起止日期要填全，结束不能早于开始'; end if;
  if v_to - v_from > 400 then raise exception 'VALIDATION: 一次最长 400 天'; end if;
  if exists (select 1 from app.long_leaves where employee_id = v_emp and status in ('pending', 'approved') and from_day <= v_to and to_day >= v_from) then
    raise exception 'VALIDATION: 这段日子里已经有一条休假（在申请或已批准），先改那一条'; end if;
  insert into app.long_leaves (org_id, employee_id, kind, paid, from_day, to_day, reason, proof, status, requested_by, decided_by, decided_at)
  values (p_org, v_emp, v_kind, coalesce((p->>'paid')::boolean, true), v_from, v_to, nullif(trim(coalesce(p->>'reason', '')), ''), nullif(p->>'proof', ''),
    case when v_admin then 'approved' else 'pending' end, app.uid(), case when v_admin then app.uid() end, case when v_admin then now() end)
  returning id into v_id;
  perform app.audit(p_org, case when v_admin then 'long_leave_grant' else 'long_leave_request' end, 'long_leaves', v_id, (p - 'proof') || jsonb_build_object('employee_id', v_emp));
  return v_id;
end $$;

-- 中方批 / 不批; 批的时候可以改带薪不带薪
create or replace function app.long_leave_decide(p_id uuid, p_ok boolean, p_paid boolean, p_note text) returns void language plpgsql security definer set search_path = app, public as $$
declare l app.long_leaves;
begin
  select * into l from app.long_leaves where id = p_id;
  if l.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(l.org_id, 'admin');
  if l.status <> 'pending' then raise exception 'BAD_STATE: 这条已经处理过了'; end if;
  update app.long_leaves set status = case when p_ok then 'approved' else 'rejected' end, paid = coalesce(p_paid, paid), decided_by = app.uid(), decided_at = now(), decide_note = nullif(trim(coalesce(p_note, '')), '') where id = p_id;
  perform app.audit(l.org_id, case when p_ok then 'long_leave_approve' else 'long_leave_reject' end, 'long_leaves', p_id, jsonb_build_object('employee_id', l.employee_id, 'kind', l.kind, 'from', l.from_day, 'to', l.to_day, 'paid', coalesce(p_paid, l.paid), 'note', p_note));
end $$;

-- 中方改结束日期 (提前回来 = 销假, 或延长)
create or replace function app.long_leave_set_end(p_id uuid, p_to date, p_note text) returns void language plpgsql security definer set search_path = app, public as $$
declare l app.long_leaves;
begin
  select * into l from app.long_leaves where id = p_id;
  if l.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(l.org_id, 'admin');
  if l.status <> 'approved' then raise exception 'BAD_STATE: 只有已批准的休假能改结束日期'; end if;
  if p_to is null or p_to < l.from_day then raise exception 'VALIDATION: 结束日期不能早于开始（整条不要了就点撤销）'; end if;
  if exists (select 1 from app.long_leaves where employee_id = l.employee_id and id <> l.id and status in ('pending', 'approved') and from_day <= p_to and to_day >= l.from_day) then
    raise exception 'VALIDATION: 和另一条休假的日子重了'; end if;
  update app.long_leaves set to_day = p_to, decide_note = coalesce(nullif(trim(coalesce(p_note, '')), ''), decide_note) where id = p_id;
  perform app.audit(l.org_id, 'long_leave_set_end', 'long_leaves', p_id, jsonb_build_object('employee_id', l.employee_id, 'from', l.to_day, 'to', p_to, 'note', p_note));
end $$;

-- 撤销: 自己撤还没批的; 中方撤任何一条 (撤了以后那段日子照常算出勤)
create or replace function app.long_leave_cancel(p_id uuid, p_note text) returns void language plpgsql security definer set search_path = app, public as $$
declare l app.long_leaves;
begin
  select * into l from app.long_leaves where id = p_id;
  if l.id is null then raise exception 'NOT_FOUND'; end if;
  if not app.has_role(l.org_id, array['admin']::app.role_name[]) then
    if l.status <> 'pending' or coalesce(l.employee_id <> app.current_employee(l.org_id), true) then raise exception 'PERMISSION_DENIED: 已经批准的休假要找中方改'; end if;
  end if;
  if l.status not in ('pending', 'approved') then raise exception 'BAD_STATE: 这条已经结束了'; end if;
  update app.long_leaves set status = 'cancelled', decide_note = coalesce(nullif(trim(coalesce(p_note, '')), ''), decide_note) where id = p_id;
  perform app.audit(l.org_id, 'long_leave_cancel', 'long_leaves', p_id, jsonb_build_object('employee_id', l.employee_id, 'kind', l.kind, 'from', l.from_day, 'to', l.to_day, 'note', p_note));
end $$;

-- 今天谁在休假 (全公司都能看到「休假中 + 到哪天」; 类型 / 带薪只有中方和国家经理看得到)
create or replace function app.on_leave(p_org uuid)
returns table (employee_id uuid, id uuid, from_day date, to_day date, kind text, paid boolean) language sql stable security definer set search_path = app, public as $$
  select l.employee_id, l.id, l.from_day, l.to_day, case when app.can_see_pay(p_org) then l.kind end, case when app.can_see_pay(p_org) then l.paid end
  from app.long_leaves l
  where l.org_id = p_org and app.is_member(p_org) and l.status = 'approved' and (now() at time zone 'Africa/Abidjan')::date between l.from_day and l.to_day
$$;

-- 清单 (中方 / 国家经理看全部, 其他人只看自己的); 不带证明图, 图单独取
create or replace function app.long_leave_list(p_org uuid)
returns table (id uuid, employee_id uuid, short_name text, emp_no text, kind text, paid boolean, from_day date, to_day date, reason text, has_proof boolean, status text, requested_at timestamptz, decided_at timestamptz, decide_note text, work_days int)
language sql stable security definer set search_path = app, public as $$
  select l.id, l.employee_id, coalesce(e.short_name, e.full_name), e.emp_no, l.kind, l.paid, l.from_day, l.to_day, l.reason, l.proof is not null, l.status, l.requested_at, l.decided_at, l.decide_note,
    (select count(*)::int from generate_series(l.from_day, l.to_day, interval '1 day') g
      where coalesce(coalesce(e.work_schedule, '{}'::jsonb)->>(extract(dow from g)::int)::text, case when extract(dow from g) = 0 then 'off' else 'full' end) <> 'off')
  from app.long_leaves l join app.employees e on e.id = l.employee_id
  where l.org_id = p_org and app.is_member(p_org) and (app.can_see_pay(p_org) or coalesce(l.employee_id = app.current_employee(p_org), false))
  order by (l.status = 'pending') desc, l.from_day desc
$$;

-- 工资表用: 这个月每个人带薪 / 不带薪休假各几个工作日
create or replace function app.long_leave_month(p_org uuid, p_month date)
returns table (employee_id uuid, paid_days int, unpaid_days int, kinds text) language sql stable security definer set search_path = app, public as $$
  select e.id, count(*) filter (where d.paid)::int, count(*) filter (where not d.paid)::int,
    (select string_agg(distinct l.kind, '、') from app.long_leaves l where l.employee_id = e.id and l.status = 'approved'
      and l.from_day < (date_trunc('month', p_month) + interval '1 month')::date and l.to_day >= date_trunc('month', p_month)::date)
  from app.employees e, lateral app.ll_days(p_org, e.id, date_trunc('month', p_month)::date, (date_trunc('month', p_month) + interval '1 month')::date) d
  where e.org_id = p_org and app.can_see_pay(p_org)
  group by e.id
$$;

-- 出勤: 带薪长假里的工作日算出勤 1 天 (底薪照发); 不带薪的不算
create or replace function app.attendance_days(p_org uuid, p_emp uuid, p_month date)
returns table (day date, punched boolean, late boolean, reported boolean, excused boolean, leave_frac numeric, worked numeric)
language sql stable security definer set search_path = app, public as $$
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
  days as (select d from ins union select d from ok union select d from lv union select d from ll where paid),
  x as (
    select days.d, (ins.d is not null) as punched, coalesce(ins.late, false) as late, coalesce(ins.too_late, false) as too_late,
      (rep.d is not null) as reported, (ok.d is not null) as appealed, coalesce(lv.f, 0) as f, coalesce(ll.paid, false) as paid_leave
    from days left join ins on ins.d = days.d left join ok on ok.d = days.d left join lv on lv.d = days.d left join rep on rep.d = days.d left join ll on ll.d = days.d),
  y as (select x.*, case when x.late and x.reported and not x.appealed then row_number() over (partition by (x.late and x.reported and not x.appealed) order by x.d) end as rep_n from x)
  select y.d, y.punched, y.late, y.reported,
    (y.late and y.reported and y.rep_n <= rule.free) as excused, y.f,
    case
      when y.paid_leave then 1
      when y.appealed then greatest(0, 1 - y.f)
      when not y.punched then 0
      when y.too_late then 0
      when y.late and rule.deduct and not (y.reported and y.rep_n <= rule.free) and y.f = 0 then 0
      else greatest(0, 1 - y.f) end
  from y, rule
$$;

-- 异常: 批准的长假里 (带薪不带薪都一样) 没打卡不算异常, 天数并进「请假 天」
create or replace function app.attendance_anomalies(p_org uuid, p_from date, p_to date)
returns table (employee_id uuid, short_name text, emp_no text, late int, missing int, late_reported int, leave_days numeric)
language plpgsql stable security definer set search_path = app, public as $$
#variable_conflict use_column
declare v_today date := (now() at time zone 'Africa/Abidjan')::date;
begin
  perform app.require_role(p_org, 'admin', 'manager', 'sales_manager', 'finance');
  return query
  with emp as (
    select e.id, coalesce(e.short_name, e.full_name) as nm, e.emp_no, e.joined_on, coalesce(e.work_schedule, '{}'::jsonb) as ws
    from app.employees e where e.org_id = p_org and e.active and coalesce(e.emp_no, '') <> ''),
  days as (
    select e.id, g::date as day from emp e, generate_series(greatest(p_from, coalesce(e.joined_on, p_from)), least(p_to, v_today), interval '1 day') g
    where coalesce(e.ws->>(extract(dow from g)::int)::text, case when extract(dow from g) = 0 then 'off' else 'full' end) <> 'off'),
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

revoke all on function app.ll_days(uuid, uuid, date, date), app.long_leave_request(uuid, jsonb), app.long_leave_decide(uuid, boolean, boolean, text), app.long_leave_set_end(uuid, date, text),
  app.long_leave_cancel(uuid, text), app.on_leave(uuid), app.long_leave_list(uuid), app.long_leave_month(uuid, date) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on app.long_leaves to authenticated;
    grant execute on function app.long_leave_request(uuid, jsonb), app.long_leave_decide(uuid, boolean, boolean, text), app.long_leave_set_end(uuid, date, text),
      app.long_leave_cancel(uuid, text), app.on_leave(uuid), app.long_leave_list(uuid), app.long_leave_month(uuid, date) to authenticated;
  end if;
end $$;
