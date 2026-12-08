-- 0152（593 补，Frank 12-08 00:37「直接改」）：没编码的型号不再卡整张单。
-- 以前：报价里有一行没建档的型号 → 整张单「等中方审批」，有货的那几行也跟着等。
-- 现在（debt_gate.nocode = 'pass'，默认）：不进审批；那一行照旧留在单子里（找货时供 0、不出库、不算钱），自动出现在「未满足需求 · 没编码」里等中方建档；
--   其余有货的行正常往下走。'approve' = 老做法。申请特价、新客户没定档位仍然要中方批（要定价）。
create or replace function app.approval_reasons(p_deal uuid)
returns text[] language sql stable security definer set search_path = app, public as $$
  select array_remove(array[
    case when c.status <> 'active' or c.tier is null then '新客户（还没定档位）' end,
    case when m.mode = 'approve' and cr.over_limit then '超欠款上限' end,
    case when m.mode = 'approve' and cr.over_days then '超账期' end,
    case when m.mode = 'approve' and c.block_on_debt and app.debt_other_than(d.id) > 0 then '有欠款不出货客户（还欠 ' || to_char(app.debt_other_than(d.id), 'FM999,999,999,990') || ' XOF）' end,
    case when m.nocode = 'approve' and exists (select 1 from app.deal_lines l where l.deal_id = d.id and l.product_id is null) then '有没编码的型号' end,
    case when exists (select 1 from app.deal_lines l where l.deal_id = d.id and l.requested_price is not null) then '申请特价' end
  ], null)
  from app.deals d join app.customers c on c.id = d.customer_id
  left join app.v_customer_credit cr on cr.customer_id = c.id
  cross join lateral (select app.debt_gate_mode(d.org_id) as mode,
    coalesce((select nullif(value->>'nocode', '') from app.org_settings where org_id = d.org_id and key = 'debt_gate'), 'pass') as nocode) m
  where d.id = p_deal
$$;
