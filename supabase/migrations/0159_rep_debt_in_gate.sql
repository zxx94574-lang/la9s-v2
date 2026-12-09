-- 0159（12-09 规划第三批 · 11）：销售员名下欠款那道闸并进欠款闸
--   以前：只在出库那一下才拦（REP_DEBT），前面报价、找货都白做。现在：和别的欠款规矩一样，报价往下走那一步就拦（mode = block），
--   订单上同一条黄条、同一个「申请放行」，中方批了只放这一张（debt_released_at，出库那道闸本来就认）。出库那道闸原样留着兜底。
--   规矩本身没变：rep_debt_rules.on（默认开）；销售员名下任何客户有隔天没收回的欠款 → 他名下所有客户的单都拦。
create or replace function app.debt_hold(p_deal uuid) returns jsonb
language plpgsql stable security definer set search_path = app, public as $$
declare d app.deals; c app.customers; cr app.v_customer_credit; v_other numeric; v_transit numeric; v_cov boolean; v_rel boolean; v_rmb boolean;
  codes text[] := '{}'; v_no text; v_at timestamptz; v_due numeric; v_rn int; v_rnames text; v_rwho text; v_rdue numeric;
begin
  select * into d from app.deals where id = p_deal;
  if d.id is null or d.kind <> 'normal' then return jsonb_build_object('codes', '[]'::jsonb); end if;
  select * into c from app.customers where id = d.customer_id;
  select * into cr from app.v_customer_credit where customer_id = d.customer_id;
  v_other := coalesce(app.debt_other_than(p_deal), 0);
  select coalesce(sum(x.xof), 0) into v_transit from app.cn_collects x where x.customer_id = d.customer_id and x.status = 'transit';
  v_cov := v_transit > 0 and v_transit >= greatest(v_other, 0);
  v_rel := d.credit_released_at is not null or d.debt_released_at is not null;
  v_rmb := v_rel and d.credit_release_kind = 'rmb';
  if not v_cov and not v_rmb and app.is_cash_customer(c)
     and coalesce((select (value->>'cash_overnight')::boolean from app.org_settings where org_id = d.org_id and key = 'ar_policy'), true) then
    select t.due, t.first_shipped_at, x.biz_no into v_due, v_at, v_no from app.v_deal_due t join app.deals x on x.id = t.deal_id
      where t.customer_id = d.customer_id and t.deal_id <> d.id and t.due > 0 and t.first_shipped_at::date < current_date order by t.first_shipped_at limit 1;
    if v_no is not null then codes := array_append(codes, 'cash'); end if;
  end if;
  if not v_cov and not v_rel then
    if not coalesce(c.has_agreement, false) then
      if coalesce(cr.over_limit, false) and not (d.approval = 'approved' and '超欠款上限' = any(d.approval_reasons)) then codes := array_append(codes, 'over_limit'); end if;
      if coalesce(cr.over_days, false) and not (d.approval = 'approved' and '超账期' = any(d.approval_reasons)) then codes := array_append(codes, 'over_days'); end if;
    end if;
    if coalesce(c.block_on_debt, false) and v_other > 0 then codes := array_append(codes, 'block_on_debt'); end if;
  end if;
  -- 销售员名下欠款：只认 debt_released_at（出库那道闸也只认它）
  if d.debt_released_at is null and c.owner_employee_id is not null and app.rep_block_on(d.org_id) then
    select count(distinct t.customer_id), string_agg(distinct cc.name, '、'), sum(t.due) into v_rn, v_rnames, v_rdue
    from app.v_deal_due t join app.customers cc on cc.id = t.customer_id
    where cc.owner_employee_id = c.owner_employee_id and t.deal_id <> d.id and t.due > 0 and t.status <> 'cancelled' and t.first_shipped_at::date < current_date;
    if coalesce(v_rn, 0) > 0 then
      codes := array_append(codes, 'rep');
      select coalesce(short_name, full_name) into v_rwho from app.employees where id = c.owner_employee_id;
    end if;
  end if;
  return jsonb_build_object('codes', to_jsonb(codes), 'other', v_other, 'oldest', cr.oldest_days, 'days', c.credit_days, 'limit', c.credit_limit,
    'transit', v_transit, 'covered', v_cov, 'cash_no', v_no, 'cash_due', v_due, 'cash_at', v_at,
    'rep_who', v_rwho, 'rep_n', v_rn, 'rep_names', left(v_rnames, 80), 'rep_due', v_rdue);
end $$;

create or replace function app.debt_hold_text(h jsonb, p_name text) returns text language sql immutable as $$
  select p_name || ' ' || array_to_string(array_remove(array[
    case when h->'codes' ? 'cash' then '是现金客户，' || coalesce(to_char((h->>'cash_at')::timestamptz, 'MM-DD'), '') || ' 出的 ' || coalesce(h->>'cash_no', '') || ' 还差 ' || to_char(coalesce((h->>'cash_due')::numeric, 0), 'FM999,999,999,990') || ' 没结清' end,
    case when h->'codes' ? 'over_days' then '最老的欠款已经 ' || coalesce(h->>'oldest', '?') || ' 天，超过账期 ' || coalesce(h->>'days', '?') || ' 天' end,
    case when h->'codes' ? 'over_limit' then '欠款超过上限 ' || to_char(coalesce((h->>'limit')::numeric, 0), 'FM999,999,999,990') end,
    case when h->'codes' ? 'block_on_debt' then '是「有欠款不出货」客户，还欠 ' || to_char(coalesce((h->>'other')::numeric, 0), 'FM999,999,999,990') end,
    case when h->'codes' ? 'rep' then '的销售员 ' || coalesce(h->>'rep_who', '') || ' 名下还有 ' || coalesce(h->>'rep_n', '?') || ' 个客户的货款没收回（' || coalesce(h->>'rep_names', '') || '，共 '
      || to_char(coalesce((h->>'rep_due')::numeric, 0), 'FM999,999,999,990') || '），他名下的客户暂不出货' end], null), '；')
$$;
