-- 12-11 Frank：待办「异常的单」点了没反应。根子：sync_anomalies 里 ev 是 record，没挂订单的异常（销售员欠款 / 订单被删）走不到 select into，
-- 后面读 ev.at 直接报错「record ev is not assigned yet」→ 整个同步每次都失败 → 已经不存在的异常（12-09 金蝶切换清掉的模拟单）一直挂着。
-- 改成几个普通变量，逻辑不变。
create or replace function app.sync_anomalies(p_org uuid)
returns integer language plpgsql security definer set search_path = app, public as $$
declare v_admin boolean; n int; r record; acts text[];
  e_user uuid; e_action text; e_at timestamptz; e_note text;
begin
  if not app.is_member(p_org) then raise exception 'PERMISSION_DENIED'; end if;
  v_admin := app.has_role(p_org, array['admin']::app.role_name[]);
  create temp table if not exists _anom (kind text, key text, deal_id uuid, customer_id uuid, employee_id uuid, ref_label text, summary text, detail jsonb, admin_only boolean);
  truncate _anom;
  insert into _anom select * from app.anomalies_now(p_org, v_admin);
  insert into app.anomaly_log (org_id, kind, key, deal_id, customer_id, employee_id, ref_label, summary, detail, admin_only)
  select p_org, a.kind, a.key, a.deal_id, a.customer_id, a.employee_id, a.ref_label, a.summary, a.detail, a.admin_only from _anom a
  on conflict (org_id, kind, key) where resolved_at is null do nothing;
  get diagnostics n = row_count;
  for r in select l.* from app.anomaly_log l where l.org_id = p_org and l.resolved_at is null
             and (v_admin or l.kind not in ('loss_shipped', 'ledger'))
             and not exists (select 1 from _anom a where a.kind = l.kind and a.key = l.key) loop
    acts := case r.kind when 'loss_block' then array['loss_approved'] when 'loss_shipped' then array['loss_reviewed'] when 'price_pending' then array['price_settled', 'price_pending_cancelled']
      when 'price_req' then array['price_decided'] when 'qty_over' then array['gate_released'] when 'credit' then array['gate_released'] when 'debt_block' then array['debt_released', 'payment_appeal_decided']
      when 'discrepancy' then array['discrepancy_decided'] when 'partial' then array['shipped'] else array[]::text[] end;
    e_user := null; e_action := null; e_at := null; e_note := null;
    if r.deal_id is not null and array_length(acts, 1) > 0 then
      select e.user_id, e.action, e.at, coalesce(e.detail->>'note', e.detail->>'reason', e.detail->>'conclusion', e.detail->>'decision')
        into e_user, e_action, e_at, e_note
      from app.deal_events e where e.deal_id = r.deal_id and e.action = any(acts) and e.at >= r.detected_at order by e.at desc limit 1;
    end if;
    update app.anomaly_log set resolved_at = coalesce(e_at, now()), resolved_by = e_user,
      resolution = case when e_action is null then
          case when r.deal_id is null and r.kind not in ('rep_debt', 'ledger', 'task_block') then '单据已经不在了（被删除或清掉的模拟单）'
            when r.kind = 'rep_debt' then '名下的货款收回来了（或中方放行）' when r.kind = 'ledger' then '账已经对上' when r.kind = 'task_block' then '任务已关闭'
            when r.kind = 'odd_price' then '已出库 / 价格改回档位价' else '情况已经不存在（单子往下走了、改了或作废了）' end
        else (case e_action when 'loss_approved' then '中方批准亏本出货' when 'loss_reviewed' then '中方写了亏损结论' when 'price_settled' then '中方定了价' when 'price_pending_cancelled' then '取消了价格待定'
            when 'price_decided' then '中方处理了改价申请' when 'gate_released' then '中方放行' when 'debt_released' then '中方放行这张单' when 'payment_appeal_decided' then '付款申诉已处理'
            when 'discrepancy_decided' then '中方处理了差异' when 'shipped' then '剩下的发了' else e_action end) || coalesce('：' || e_note, '') end
    where id = r.id;
  end loop;
  return n;
end $$;
