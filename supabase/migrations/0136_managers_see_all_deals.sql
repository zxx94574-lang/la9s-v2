-- 0136（Frank 12-06 21:45「全部按你的建议」，A3）：三个主管（仓库主管 / 销售主管 / 回收主管）看全部时间的订单，不再只看当月 + 没完结的。
-- 执行层（销售 / 热线 / 库管 / 回收员）照旧：只看自己经手 / 参与的 + 岗位当前要做的。
create or replace function app.sees_deal(p_org uuid, p_deal uuid, p_created_by uuid, p_created_at timestamptz, p_status text, p_owner uuid, p_picker uuid, p_assignee uuid, p_customer uuid)
returns boolean language plpgsql stable security definer set search_path = app, public as $$
declare r text[]; me uuid;
begin
  if not app.is_member(p_org) then return false; end if;
  if not app.deal_scoped(p_org) then return true; end if;
  r := app.my_roles(p_org); me := app.current_employee(p_org);
  if r && array['manager', 'sales_manager', 'recycle_manager'] then return true; end if;
  if p_created_by = app.uid() or (me is not null and me in (p_owner, p_picker, p_assignee)) then return true; end if;
  if 'hotline' = any(r) and p_status = 'quoted' then return true; end if;
  if 'picker' = any(r) and p_status in ('hotline_ok', 'picking', 'picked', 'reviewed', 'ordered', 'confirmed', 'partial')
     and (p_assignee is null or p_assignee = me) and (p_picker is null or p_picker = me) then return true; end if;
  if 'sales' = any(r) and p_customer is not null and app.my_cust(p_org, p_customer) and app.cust_scoped(p_org) then return true; end if;
  return exists (select 1 from app.deal_events ev where ev.deal_id = p_deal and ev.user_id = app.uid())
      or exists (select 1 from app.audit_log a where a.entity_id = p_deal and a.user_id = app.uid());
end $$;
