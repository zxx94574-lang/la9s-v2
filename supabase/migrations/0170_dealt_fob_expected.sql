-- 12-15 Frank：
-- ① 「成交过的客户」：系统里出过货 / 有金蝶期初欠款 / 金蝶或飞书历史里有销售 / 有 FOB 单 → 新订单直接走报价；其余先记询单
--    （员工读不到 kd_lines / hist_sales，所以包成一个只回客户 id 的函数）
create or replace function app.dealt_customers(p_org uuid)
returns table(customer_id uuid) language plpgsql stable security definer set search_path = app, public as $$
begin
  if not app.is_member(p_org) then raise exception 'PERMISSION_DENIED'; end if;
  return query
  select c.id from app.customers c
  where c.org_id = p_org and (
    exists (select 1 from app.deals d where d.customer_id = c.id and (d.status in ('shipped', 'partial') or d.kind = 'opening'))
    or (c.code is not null and exists (select 1 from app.kd_lines k where k.org_id = p_org and k.party_code = c.code and k.kind in ('so', 'out')))
    or (c.code is not null and exists (select 1 from app.hist_sales h where h.org_id = p_org and h.customer_code = c.code))
    or exists (select 1 from app.fob_projects f where f.customer_id = c.id and f.status <> 'cancelled'));
end $$;

-- ② FOB 每单「能赚多少」：按整单（接单时就能算，不用等出库）—— 收入 = 数量 × FOB 单价 × 汇率；成本 = 到岸成本（同 dash_rows 的 FOB 算法）
create or replace function app.fob_expected(p_org uuid)
returns table(project_id uuid, rev_xof numeric, cost_xof numeric, miss_qty numeric) language plpgsql stable security definer set search_path = app, public as $$
begin
  if not app.can_see_cost(p_org) then raise exception 'PERMISSION_DENIED: 只有能看成本的岗位'; end if;
  return query
  select f.id,
    (coalesce(sum(l.qty * coalesce(l.unit_price, 0)), 0) * max(kk.k))::numeric,
    coalesce(sum(case when coalesce(l.rmb_cost, p.fob_rmb, p.rmb_cost) is null then 0
      else l.qty * coalesce(app.landed_cost_at(coalesce(l.rmb_cost, p.fob_rmb, p.rmb_cost), p.freight_xof, ps.rmb_per_xof_fob, ps.round_to), 0) end), 0)::numeric,
    coalesce(sum(case when coalesce(l.rmb_cost, p.fob_rmb, p.rmb_cost) is null then l.qty else 0 end), 0)::numeric
  from app.fob_projects f
  join app.fob_lines l on l.project_id = f.id
  left join app.products p on p.id = l.product_id
  left join app.price_settings ps on ps.org_id = p_org
  cross join lateral (select (case when f.currency = 'XOF' then 1::numeric when f.currency = 'CNY' then 1 / nullif(ps.rmb_per_xof, 0)
                                   when f.currency = 'USD' then ps.xof_per_usd else 1 end)::numeric as k) kk
  where f.org_id = p_org
  group by f.id;
end $$;
revoke all on function app.dealt_customers(uuid), app.fob_expected(uuid) from public;
grant execute on function app.dealt_customers(uuid), app.fob_expected(uuid) to authenticated;
