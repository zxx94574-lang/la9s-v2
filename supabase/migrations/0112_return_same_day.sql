-- 0112 退货必须当天对清、有凭证（Frank 11-30 20:07：「避免以后扯皮」）
-- ① 没有凭证的老入口关掉：对账完成一律要客户确认的截图。
create or replace function app.return_reconciled(p_return uuid) returns void
language plpgsql security definer set search_path = app, public as $$
begin
  raise exception 'VALIDATION: 退货对账要有凭证：放客户确认的截图（通话 / WhatsApp）再点对账完成';
end $$;

-- ② 当天 = 中方批准那天（账是那一刻减的）。过了当天还没跟客户对清：这位客户先不出货，对清了自动放开；
--    中方可以在订单上放行并写原因（和超额度放行同一个按钮）。开关 ar_policy.return_same_day，默认开。
create or replace function app.trg_ship_return_gate() returns trigger language plpgsql security definer set search_path = app, public as $$
declare d app.deals; r record;
begin
  select * into d from app.deals where id = new.deal_id;
  if d.kind = 'opening' or d.credit_released_at is not null then return new; end if;
  if not coalesce((select (value->>'return_same_day')::boolean from app.org_settings where org_id = d.org_id and key = 'ar_policy'), true) then return new; end if;
  select x.rt_no, x.decided_at, c.name into r from app.returns x join app.customers c on c.id = x.customer_id
    where x.customer_id = d.customer_id and x.status = 'approved' and x.reconciled_at is null and x.decided_at::date < current_date
    order by x.decided_at limit 1;
  if r.rt_no is not null then
    raise exception 'CREDIT_BLOCK: % 的退货 % 是 % 批的，到现在还没跟客户对清。退货必须当天对账、留凭证：先去那张退货单放客户确认截图、点「对账完成」，再出这张单（中方可以在订单上放行）',
      r.name, r.rt_no, to_char(r.decided_at, 'MM-DD');
  end if;
  return new;
end $$;
drop trigger if exists ship_return_gate on app.shipments;
create trigger ship_return_gate before insert on app.shipments for each row execute function app.trg_ship_return_gate();
