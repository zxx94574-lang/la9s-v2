-- 0148 (Frank 12-07，待改 591)：跨板块的事不只在待办里出现，对应板块（侧栏红块 / 页面顶上）也要有，做完两边一起消。
-- 盘点原来只在「库位与盘点」页里看得到 → 给它一个待办来源：
--   mine    派给我的货架还没盘完（库管员 / 仓库主管本人）
--   assign  盘点开了但还没派任务（中方 / 仓库主管）
--   open    盘点进行中（中方 / 仓库主管；a / b = 盘完的任务 / 全部任务）
--   confirm 任务都盘完了，等中方看差异、确认写进系统（只中方）
--   kd      盘点确认了，盘亏 / 盘盈 / 错码还没在金蝶录完（中方 / 财务）
create or replace function app.count_todo(p_org uuid)
returns table (step text, count_id uuid, no text, title text, a int, b int)
language plpgsql stable security definer set search_path = app, public as $$
#variable_conflict use_column
declare v_emp uuid := app.current_employee(p_org); v_boss boolean; v_admin boolean; v_fin boolean;
begin
  if not app.is_member(p_org) then return; end if;
  v_boss := app.has_role(p_org, array['admin', 'manager']::app.role_name[]);
  v_admin := app.has_role(p_org, array['admin']::app.role_name[]);
  v_fin := app.has_role(p_org, array['admin', 'finance']::app.role_name[]);
  return query
  select 'mine'::text, c.id, c.no, c.title,
    (select count(*) from app.count_tasks t where t.count_id = c.id and t.employee_id = v_emp and t.status = 'todo')::int,
    (select count(*) from app.count_tasks t where t.count_id = c.id and t.employee_id = v_emp)::int
  from app.counts c where c.org_id = p_org and c.status = 'open' and v_emp is not null
    and exists (select 1 from app.count_tasks t where t.count_id = c.id and t.employee_id = v_emp and t.status = 'todo')
  union all
  select case when x.total = 0 then 'assign' when x.done = x.total and x.lines > 0 then 'confirm' else 'open' end, x.id, x.no, x.title, x.done, x.total
  from (select c.id, c.no, c.title,
          (select count(*) from app.count_tasks t where t.count_id = c.id)::int total,
          (select count(*) from app.count_tasks t where t.count_id = c.id and t.status = 'done')::int done,
          (select count(*) from app.count_lines l where l.count_id = c.id)::int lines
        from app.counts c where c.org_id = p_org and c.status = 'open') x
  where v_boss and (v_admin or not (x.total > 0 and x.done = x.total and x.lines > 0))
  union all
  select 'kd'::text, c.id, c.no, c.title,
    (select count(*) from app.count_diffs d where d.count_id = c.id and (d.loss > 0 or d.gain > 0 or d.pool_plus > 0 or d.pool_minus > 0))::int, 0
  from app.counts c where c.org_id = p_org and c.status = 'closed' and c.kd_done_at is null and v_fin
    and exists (select 1 from app.count_diffs d where d.count_id = c.id and (d.loss > 0 or d.gain > 0 or d.pool_plus > 0 or d.pool_minus > 0));
end $$;

revoke execute on function app.count_todo(uuid) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function app.count_todo(uuid) to authenticated;
  end if;
end $$;
