-- 653（12-29 Frank：「模拟数据现在可以删掉了，我马上要导入真实数据」）
-- 只在正式库手工跑一次；跑之前已备份到 zz_bak_1229（29 张表）。12-29 15:59 已在正式库执行：剩 6 张订单 + 242 张期初欠款，收款 / 流水 / FOB = 0，库存 277,141（= 金蝶 277,148 − 留下那张 SERAFIN 出的 7 片），实存 = 流水合计。
-- 删：22 张模拟订单（留 6 张）、全部 14 笔收款、17 笔资金流水、5 个 FOB 项目、2 张退货、11 月工资表；模拟出库 / 退货 / FOB 的库存流水反回去。
-- 不动：金蝶期初欠款、物料 / 客户 / 员工档案、采购单、批次、账号。数量对不上（21 / 14 / 5）会自己停下不执行。
do $$
declare o uuid := 'abaa2240-aa53-4b4a-ad22-cbb68f78e327'; keep text[] := array['CISO261218001','CISO261218002','CISO261218003','CISO261212001','CISO261212002','CISO261223001'];
  D uuid[]; R uuid[]; P uuid[]; S uuid[]; RT uuid[]; n1 numeric; n2 numeric;
begin
  select coalesce(array_agg(id), '{}') into D from app.deals where org_id = o and kind = 'normal' and biz_no <> all(keep);
  select coalesce(array_agg(id), '{}') into R from app.receipts where org_id = o;
  select coalesce(array_agg(id), '{}') into P from app.fob_projects where org_id = o;
  select coalesce(array_agg(id), '{}') into S from app.shipments where deal_id = any(D);
  select coalesce(array_agg(id), '{}') into RT from app.returns where deal_id = any(D);
  if array_length(D, 1) <> 22 or array_length(R, 1) <> 14 or array_length(P, 1) <> 5 then raise exception 'unexpected counts % % %', array_length(D, 1), array_length(R, 1), array_length(P, 1); end if;
  update app.stock_items si set qty_on_hand = si.qty_on_hand - x.q
  from (select stock_item_id, sum(qty) q from app.stock_moves where (ref_type = 'shipment' and ref_id = any(S)) or (ref_type = 'return' and ref_id = any(RT)) or (ref_type = 'fob' and ref_id = any(P)) group by 1) x
  where x.stock_item_id = si.id;
  delete from app.stock_moves where (ref_type = 'shipment' and ref_id = any(S)) or (ref_type = 'return' and ref_id = any(RT)) or (ref_type = 'fob' and ref_id = any(P));
  delete from app.fob_direct_pays where project_id = any(P); delete from app.fob_docs where project_id = any(P); delete from app.fob_fee_pays where project_id = any(P);
  delete from app.fob_fees where project_id = any(P); delete from app.fob_info where project_id = any(P); delete from app.fob_loans where project_id = any(P);
  delete from app.fob_logi where project_id = any(P); delete from app.fob_pay_plan where project_id = any(P); delete from app.fob_payments where project_id = any(P);
  delete from app.fob_events where project_id = any(P); delete from app.fob_port where project_id = any(P);
  update app.purchase_orders set fob_project_id = null where fob_project_id = any(P);
  update app.purchase_requests set fob_project_id = null where fob_project_id = any(P);
  delete from app.fob_projects where id = any(P);
  delete from app.cn_collects where deal_id = any(D) or receipt_id = any(R);
  delete from app.debt_releases where deal_id = any(D);
  delete from app.receipt_allocations where deal_id = any(D) or receipt_id = any(R);
  delete from app.receipt_refunds where receipt_id = any(R);
  delete from app.receipt_discrepancies where deal_id = any(D);
  delete from app.cash_moves where org_id = o;
  delete from app.ar_entries where org_id = o and (deal_id = any(D) or ref_id = any(R));
  delete from app.receipts where id = any(R);
  delete from app.bad_debt_writeoffs where deal_id = any(D); delete from app.payment_appeals where deal_id = any(D); delete from app.price_adjustments where deal_id = any(D);
  delete from app.returns where id = any(RT);
  delete from app.kingdee_outbox where shipment_id = any(S);
  delete from app.shipments where id = any(S);
  update app.wants set deal_line_id = null where deal_line_id in (select id from app.deal_lines where deal_id = any(D));
  update app.inquiries set deal_id = null where deal_id = any(D); update app.hotline_calls set deal_id = null where deal_id = any(D);
  update app.visits set deal_id = null where deal_id = any(D); update app.issue_reports set deal_id = null where deal_id = any(D);
  update app.store_orders set deal_id = null where deal_id = any(D);
  update app.deals set parent_deal_id = null where parent_deal_id = any(D); update app.deals set split_from = null where split_from = any(D);
  delete from app.deals where id = any(D);
  update app.stock_items s set qty_reserved = 0 from app.warehouses w where w.id = s.warehouse_id and w.org_id = o and s.qty_reserved <> 0;
  update app.stock_items si set qty_reserved = x.q from (select l.stock_item_id, sum(coalesce(l.qty_supply, 0) - coalesce(l.qty_shipped, 0)) q from app.deal_lines l join app.deals d on d.id = l.deal_id
    where d.org_id = o and d.kind = 'normal' and d.status::text in ('picking', 'reviewed', 'ordered', 'confirmed', 'partial') and l.stock_item_id is not null group by 1) x where x.stock_item_id = si.id and x.q > 0;
  delete from app.payroll where org_id = o and month = date '2026-11-01';
  delete from app.payroll_months where org_id = o and month = date '2026-11-01';
  select sum(qty_on_hand) into n1 from app.stock_items; select sum(qty) into n2 from app.stock_moves;
  if n1 <> n2 then raise exception 'stock % <> moves %', n1, n2; end if;
  insert into app.audit_log (org_id, action, entity, detail) values (o, 'sim_wipe_1229', 'deals', jsonb_build_object('deals', 22, 'receipts', 14, 'fob', 5, 'stock', n1, 'backup', 'zz_bak_1229'));
end $$;
