-- 621 (Frank 12-14)：询单没人跟进 → 待办紧急 + 侧栏「询单」红块（同一个来源）。
-- 没人跟进 = 新询单过了 inq_rules.fast_min 分钟（上班时间算）还没人联系；或者联系过了 push_hours 小时还没下推、也没标没成交。
-- 用调用人自己的身份查（security invoker）：询单表的行级权限已经按账号收窄（销售看自己的、主管看手下的、中方全看）。

-- 上班时间的分钟数（和前端 lib/worktime.js 一样：周一到周五 9:00–17:30、周六 9:00–12:00、周日不算；跨 12:00–14:00 扣最多 60 分钟午休）
create or replace function app.work_minutes(a timestamptz, b timestamptz) returns int language plpgsql immutable as $$
declare s timestamp := a at time zone 'UTC'; e timestamp := b at time zone 'UTC'; d date; tot numeric := 0; w0 int; w1 int; x0 timestamp; x1 timestamp; dow int; n int := 0;
begin
  if a is null or b is null or b <= a then return 0; end if;
  d := s::date;
  while d <= e::date and n < 400 loop
    dow := extract(dow from d);
    if dow <> 0 then
      w0 := 540; w1 := case when dow = 6 then 720 else 1050 end;
      x0 := greatest(s, d + make_interval(mins => w0)); x1 := least(e, d + make_interval(mins => w1));
      if x1 > x0 then tot := tot + extract(epoch from x1 - x0) / 60; end if;
      if dow between 1 and 5 then
        x0 := greatest(s, d + interval '12 hours'); x1 := least(e, d + interval '14 hours');
        if x1 > x0 then tot := tot - least(extract(epoch from x1 - x0) / 60, 60); end if;
      end if;
    end if;
    d := d + 1; n := n + 1;
  end loop;
  return round(tot);
end $$;

create or replace function app.inq_stale(p_org uuid)
returns table (id uuid, iq_no text, kind text, mins int, owner_employee_id uuid, owner_name text, who text, created_at timestamptz, contacted_at timestamptz)
language sql stable as $$
  with r as (select coalesce((value->>'fast_min')::int, 30) fm, coalesce((value->>'push_hours')::numeric, 24) ph
             from (select (select value from app.org_settings where org_id = p_org and key = 'inq_rules') value) x)
  select i.id, i.iq_no,
    case when i.status = 'new' then 'new' else 'push' end,
    case when i.status = 'new' then app.work_minutes(i.created_at, now()) else (extract(epoch from now() - i.contacted_at) / 60)::int end,
    i.owner_employee_id, coalesce(e.short_name, e.full_name),
    coalesce(c.name, i.guest_info->>'contact', i.guest_info->>'shop'), i.created_at, i.contacted_at
  from app.inquiries i cross join r
  left join app.customers c on c.id = i.customer_id
  left join app.employees e on e.id = i.owner_employee_id
  where i.org_id = p_org and i.deal_id is null
    and ((i.status = 'new' and app.work_minutes(i.created_at, now()) > r.fm)
      or (i.status = 'contacted' and i.contacted_at < now() - make_interval(secs => (r.ph * 3600)::int)))
  order by i.created_at;
$$;

revoke all on function app.work_minutes(timestamptz, timestamptz) from public;
revoke all on function app.inq_stale(uuid) from public;
grant execute on function app.work_minutes(timestamptz, timestamptz), app.inq_stale(uuid) to authenticated;
