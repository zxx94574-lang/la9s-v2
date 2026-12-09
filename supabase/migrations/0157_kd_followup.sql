-- 0157（12-09 规划 第一批）：
--   ① 备货建议的近 30 / 90 天销量接上金蝶出库历史（系统自己出第一张货之前的日子用金蝶的，之后用系统的，不会算两遍）
--   ② 人民币订单认法补一条：整单六成以上的行，单价比这个编码最低美元进价 × 100 还低 → 不可能是西法，按人民币
--   ③ 金蝶历史单据带币种
--   ④ 卖价低于进价的清单（按币种折算；本地单进价带运费，FOB 单不带）
--   ⑤ 每月美元汇率能改
create or replace view app.v_replenish as
select * from (
with loc as (
  select s.product_id, sum(s.qty_on_hand) as on_hand, sum(s.qty_reserved) as reserved
  from app.stock_items s join app.warehouses w on w.id = s.warehouse_id and w.kind = 'local' group by 1
), tr as (
  select l.product_id, sum(l.qty - l.qty_received) as in_transit, min(p.eta) as eta
  from app.po_lines l join app.purchase_orders p on p.id = l.po_id and p.status = 'open' where l.product_id is not null group by 1
), sys as (
  select dl.product_id,
    sum(sl.qty) filter (where sh.shipped_at > now() - interval '30 days') as sold_30,
    sum(sl.qty) filter (where sh.shipped_at > now() - interval '90 days') as sold_90
  from app.shipment_lines sl join app.shipments sh on sh.id = sl.shipment_id and sh.voided_at is null
  join app.deal_lines dl on dl.id = sl.deal_line_id where sh.shipped_at > now() - interval '90 days' group by 1
), first_ship as (
  select d.org_id, min(sh.shipped_at)::date as d0 from app.shipments sh join app.deals d on d.id = sh.deal_id where sh.voided_at is null group by 1
), kd as (
  select p.id as product_id,
    sum(k.qty) filter (where k.d > current_date - 30) as sold_30, sum(k.qty) as sold_90
  from app.kd_lines k join app.products p on p.org_id = k.org_id and p.code = k.code
  left join first_ship f on f.org_id = k.org_id
  where k.kind in ('out', 'ret') and k.d > current_date - 90 and (f.d0 is null or k.d < f.d0) and app.kd_wh(k.wh) in ('LA', '9S') group by 1
), sold as (
  select product_id, sum(sold_30) as sold_30, sum(sold_90) as sold_90
  from (select * from sys union all select * from kd) u group by 1
), hist as (
  select product_id, sum(qty) as hist_3m
  from app.sales_history where month >= (date_trunc('month', current_date) - interval '3 months')::date and month < date_trunc('month', current_date)::date
  group by 1
), short as (
  select product_id, sum(qty_unmet) as short_qty, count(distinct customer_id) as short_customers
  from app.v_unmet_demand where kind = 'short' and created_at > now() - interval '90 days' group by 1
), age as (
  select a.product_id, sum(a.a181_365 + a.a365) as aged_180
  from app.stock_aging a where a.as_of = (select max(as_of) from app.stock_aging b where b.org_id = a.org_id) group by 1
), base as (
  select p.org_id, p.id as product_id, p.code, p.model, p.brand, c.name as category,
    coalesce(loc.on_hand, 0) as on_hand, coalesce(loc.reserved, 0) as reserved, coalesce(loc.on_hand, 0) - coalesce(loc.reserved, 0) as available,
    coalesce(tr.in_transit, 0) as in_transit, tr.eta,
    greatest(coalesce(sold.sold_30, 0), 0)::bigint as sold_30, greatest(coalesce(sold.sold_90, 0), 0)::bigint as sold_90,
    round(greatest(coalesce(sold.sold_30, 0) / 30.0, coalesce(sold.sold_90, 0) / 90.0, coalesce(hist.hist_3m, 0) / 91.0), 2) as daily,
    coalesce(short.short_qty, 0) as short_qty, coalesce(short.short_customers, 0) as short_customers,
    coalesce(age.aged_180, 0) as aged_180, coalesce(rs.cover_days, 60) as cover_days, coalesce(hist.hist_3m, 0) as hist_3m, p.variant
  from app.products p join app.categories c on c.id = p.category_id
  left join loc on loc.product_id = p.id left join tr on tr.product_id = p.id left join sold on sold.product_id = p.id
  left join hist on hist.product_id = p.id left join short on short.product_id = p.id left join age on age.product_id = p.id
  left join app.replenish_settings rs on rs.org_id = p.org_id
  where p.active
)
select org_id, product_id, code, model, brand, category, on_hand, reserved, available, in_transit, eta, sold_30, sold_90, daily,
  short_qty, short_customers, aged_180,
  case when daily > 0 then floor(available / daily) end as days_left,
  greatest(0, ceil(daily * cover_days) + short_qty - available - in_transit)::int as suggest,
  hist_3m, variant
from base) _v where (current_user <> 'authenticated' or app.is_member(_v.org_id));

-- ② + 对齐：先把认漏的人民币订单标出来，再照 kd_apply2 走
create or replace function app.kd_apply3(p_org uuid)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare n int;
begin
  perform app.require_role(p_org, 'admin');
  with c as (select b.product_id, min(b.unit_price) ulo from app.product_batches b
      where b.org_id = p_org and b.currency = 'USD' and b.unit_price > 0 and coalesce(b.note, '') not like '【进价异常】%' group by 1),
    s as (select k.doc_no from app.kd_lines k join app.products p on p.org_id = k.org_id and p.code = k.code join c on c.product_id = p.id
      where k.org_id = p_org and k.kind = 'so' and k.qty > 0 and (k.extra->>'price')::numeric > 0
      group by k.doc_no having count(*) filter (where (k.extra->>'price')::numeric < c.ulo * 100) >= 0.6 * count(*))
  update app.kd_lines k set currency = 'CNY' from s
  where k.org_id = p_org and k.kind = 'so' and k.doc_no = s.doc_no and coalesce(k.currency, 'XOF') = 'XOF';
  get diagnostics n = row_count;
  return app.kd_apply2(p_org) || jsonb_build_object('cny_lines_marked', n);
end $$;
alter function app.kd_apply3(uuid) set statement_timeout = '300s';

-- ③ 历史单据清单带币种
create or replace function app.kd_docs2(p_org uuid, p_kind text)
returns table (doc_no text, d date, party_code text, party_name text, src_no text, n int, qty numeric, amount numeric, unpaid numeric, wh text, currency text)
language sql stable security definer set search_path = app, public as $$
  select k.doc_no, min(k.d), max(k.party_code), max(k.party_name), max(k.src_no), count(*)::int, sum(k.qty), sum(k.amount),
    max((k.extra->>'unpaid')::numeric), string_agg(distinct app.kd_wh(k.wh), ' '),
    coalesce(max(k.currency), case when p_kind in ('so', 'out', 'ret') then 'XOF' else 'USD' end)
  from app.kd_lines k where k.org_id = p_org and k.kind = p_kind and app.has_role_txt(p_org, array['finance'])
  group by k.doc_no $$;

-- ④ 卖价低于进价：金蝶销售订单的每一行，卖价折成西法后比这个编码「最便宜的那一批」的进价还低 = 肯定亏（sure）；比各批平均低 = 可能亏
--   本地单的进价 = 美元单价 × 那批汇率 + 每片运费；FOB 单（客户名 FOB 开头）不带运费。人民币单价按 当月美元汇率 ÷ cny_per_usd（默认 7.1）折。
create or replace function app.kd_loss_lines(p_org uuid)
returns table (doc_no text, d date, party_name text, product_id uuid, code text, model text, category text, qty numeric, price numeric, currency text,
  price_xof numeric, cost_lo numeric, cost_avg numeric, loss numeric, sure boolean, fob boolean, swing boolean)
language sql stable security definer set search_path = app, public as $$
  with cu as (select coalesce((select (value #>> '{}')::numeric from app.org_settings where org_id = p_org and key = 'cny_per_usd'), 7.1) v),
  c as (select b.product_id,
      min(case b.currency when 'XOF' then b.unit_price else b.unit_price * b.pay_rate end) lo0,
      min(case b.currency when 'XOF' then b.unit_price else b.unit_price * b.pay_rate end + coalesce(b.freight_xof, 0)) lo1,
      sum((case b.currency when 'XOF' then b.unit_price else b.unit_price * b.pay_rate end) * b.qty) / sum(b.qty) av0,
      sum((case b.currency when 'XOF' then b.unit_price else b.unit_price * b.pay_rate end + coalesce(b.freight_xof, 0)) * b.qty) / sum(b.qty) av1,
      max(b.unit_price) >= 1.5 * min(b.unit_price) and max(b.unit_price) - min(b.unit_price) >= 1 as swing
    from app.product_batches b
    where b.org_id = p_org and b.unit_price > 0 and coalesce(b.note, '') not like '【进价异常】%' and (b.currency = 'XOF' or b.pay_rate > 0) group by 1),
  s as (select k.doc_no, k.d, k.party_name, p.id pid, p.code, p.model, cat.name category, k.qty, (k.extra->>'price')::numeric price, coalesce(k.currency, 'XOF') cur,
      upper(coalesce(k.party_name, '')) like 'FOB%' as fob
    from app.kd_lines k join app.products p on p.org_id = k.org_id and p.code = k.code join app.categories cat on cat.id = p.category_id
    where k.org_id = p_org and k.kind = 'so' and k.qty > 0 and (k.extra->>'price')::numeric > 0 and app.has_role_txt(p_org, array['admin', 'cn_finance'])),
  x as (select s.*, round(case s.cur when 'CNY' then s.price * app.usd_xof_at(p_org, s.d) / (select v from cu) when 'USD' then s.price * app.usd_xof_at(p_org, s.d) else s.price end) pxof,
      round(case when s.fob then c.lo0 else c.lo1 end) lo, round(case when s.fob then c.av0 else c.av1 end) av, c.swing
    from s join c on c.product_id = s.pid)
  select doc_no, d, party_name, pid, code, model, category, qty, price, cur, pxof, lo, av, round((av - pxof) * qty), pxof < lo, fob, swing
  from x where pxof < av $$;

-- ⑤ 每月美元汇率：改某个月；p_relock = 这个月里按旧汇率自动锁的金蝶批次一起换（人在入库单里确认过成本的不动），每片运费按同样比例跟着变
create or replace function app.usd_rate_set(p_org uuid, p_month text, p_rate numeric, p_relock boolean default false)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare v_old numeric; v_tab jsonb; n int := 0;
begin
  perform app.require_role(p_org, 'admin');
  if p_month !~ '^\d{4}-\d{2}$' then raise exception '月份写成 2026-12 这样'; end if;
  if coalesce(p_rate, 0) < 300 or p_rate > 1200 then raise exception '汇率不像对的：1 美元 = % 西法', p_rate; end if;
  v_old := app.usd_xof_at(p_org, (p_month || '-01')::date);
  v_tab := coalesce((select value from app.org_settings where org_id = p_org and key = 'usd_xof_monthly'),
    '{"2026-01":585,"2026-02":590,"2026-03":575,"2026-04":582,"2026-05":589,"2026-06":596,"2026-07":603,"2026-08":610,"2026-09":612,"2026-10":628,"2026-11":628,"2026-12":620}'::jsonb);
  perform app.set_org_setting(p_org, 'usd_xof_monthly', v_tab || jsonb_build_object(p_month, p_rate));
  if p_relock and v_old > 0 and v_old <> p_rate then
    update app.product_batches b set pay_rate = p_rate, freight_xof = case when b.freight_xof is null then null else round(b.freight_xof * p_rate / v_old) end
    where b.org_id = p_org and b.currency = 'USD' and b.source = 'kingdee' and b.receipt_id is null and b.po_no <> '期初估价'
      and to_char(b.ordered_on, 'YYYY-MM') = p_month and b.pay_rate = v_old;
    get diagnostics n = row_count;
  end if;
  perform app.audit(p_org, 'usd_rate_set', 'org_settings', null, jsonb_build_object('month', p_month, 'old', v_old, 'new', p_rate, 'batches', n));
  return jsonb_build_object('old', v_old, 'new', p_rate, 'batches', n);
end $$;

create or replace function app.usd_rate_table(p_org uuid)
returns table (month text, rate numeric, batches int) language sql stable security definer set search_path = app, public as $$
  with m as (select e.key, e.value::numeric v from jsonb_each_text(coalesce(
      (select s.value from app.org_settings s where s.org_id = p_org and s.key = 'usd_xof_monthly'),
      '{"2026-01":585,"2026-02":590,"2026-03":575,"2026-04":582,"2026-05":589,"2026-06":596,"2026-07":603,"2026-08":610,"2026-09":612,"2026-10":628,"2026-11":628,"2026-12":620}'::jsonb)) e)
  select m.key, m.v, (select count(*)::int from app.product_batches b where b.org_id = p_org and b.currency = 'USD' and to_char(b.ordered_on, 'YYYY-MM') = m.key and b.pay_rate = m.v)
  from m where app.has_role_txt(p_org, array['admin', 'cn_finance']) order by 1 $$;

do $$ begin if exists (select 1 from pg_roles where rolname = 'authenticated') then
  grant execute on function app.kd_apply3(uuid), app.kd_docs2(uuid, text), app.kd_loss_lines(uuid), app.usd_rate_set(uuid, text, numeric, boolean), app.usd_rate_table(uuid) to authenticated;
end if; end $$;
