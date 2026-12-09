-- 0156（594 收尾，12-09 Frank「按你的建议直接改」）：
--   ① 人民币计价的金蝶销售订单（FOB）：期初欠款按人民币记（币种由导入时按单价量级认出来，存在 kd_lines.currency）
--   ② 金蝶单价里被多加了一笔固定数的采购单：按 org_settings kd_price_fix = [{po, minus}] 减掉（再导一次也照样减）
--   ③ 同编码进价差很大的清单（给中方逐个定）
create or replace function app.kd_apply2(p_org uuid)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare res jsonb; x jsonb; n_cur int := 0; n_fix int := 0; n int; v_minus numeric; v_po text;
begin
  perform app.require_role(p_org, 'admin');
  res := app.kd_apply(p_org);
  update app.deals d set currency = k.cur
  from (select doc_no, max(currency) cur from app.kd_lines where org_id = p_org and kind = 'so' and currency in ('CNY', 'USD') group by doc_no) k
  where d.org_id = p_org and d.kind = 'opening' and d.note like '金蝶期初%' and d.biz_no = k.doc_no and d.currency <> k.cur
    and not exists (select 1 from app.receipt_allocations a where a.deal_id = d.id);
  get diagnostics n_cur = row_count;
  update app.ar_entries e set currency = d.currency from app.deals d
  where e.deal_id = d.id and d.org_id = p_org and d.kind = 'opening' and d.note like '金蝶期初%' and e.currency <> d.currency;
  for x in select * from jsonb_array_elements(coalesce((select value from app.org_settings where org_id = p_org and key = 'kd_price_fix'), '[]')) loop
    v_minus := (x->>'minus')::numeric; v_po := x->>'po';
    continue when coalesce(v_minus, 0) <= 0 or v_po is null;
    update app.product_batches b set unit_price = b.unit_price - v_minus,
      note = '【进价已校正】金蝶单价里多加了 ' || v_minus || '，已减掉 · ' || regexp_replace(coalesce(b.note, ''), '^【进价异常】[^·]*· ', '')
    where b.org_id = p_org and b.unit_price >= v_minus
      and (b.po_no = v_po or (b.po_no = '期初估价' and b.product_id in (select product_id from app.product_batches where org_id = p_org and po_no = v_po)));
    get diagnostics n = row_count; n_fix := n_fix + n;
    update app.po_lines l set unit_price = l.unit_price - v_minus from app.purchase_orders o
    where l.po_id = o.id and o.org_id = p_org and o.po_no = v_po and l.unit_price >= v_minus;
  end loop;
  res := res || jsonb_build_object('cny_orders', (select count(*) from app.deals where org_id = p_org and kind = 'opening' and note like '金蝶期初%' and currency <> 'XOF'),
    'cny_changed', n_cur, 'price_fixed', n_fix,
    'opening_by_cur', (select jsonb_object_agg(currency, t) from (select e.currency, sum(e.amount) t from app.ar_entries e join app.deals d on d.id = e.deal_id
      where d.org_id = p_org and d.kind = 'opening' and d.note like '金蝶期初%' group by e.currency) z));
  update app.org_settings set value = value || jsonb_build_object('cny_orders', res->'cny_orders', 'price_fixed', n_fix, 'opening_by_cur', res->'opening_by_cur')
  where org_id = p_org and key = 'kd_cutover_last';
  return res;
end $$;
alter function app.kd_apply2(uuid) set statement_timeout = '300s';

create or replace function app.kd_price_outliers(p_org uuid)
returns table (product_id uuid, code text, model text, category text, n int, lo numeric, hi numeric, mid numeric, in_stock numeric, detail text)
language sql stable security definer set search_path = app, public as $$
  select p.id, p.code, p.model, c.name, count(*)::int, min(b.unit_price), max(b.unit_price),
    percentile_cont(0.5) within group (order by b.unit_price)::numeric,
    (select coalesce(sum(s.qty_on_hand), 0) from app.stock_items s join app.warehouses w on w.id = s.warehouse_id and w.kind in ('local', 'fob') where s.product_id = p.id),
    string_agg(to_char(b.ordered_on, 'YY-MM-DD') || ' ' || coalesce(b.po_no, '') || ' ' || b.qty || ' 片 @ ' || round(b.unit_price, 2), ' · ' order by b.ordered_on, b.created_at)
  from app.product_batches b join app.products p on p.id = b.product_id join app.categories c on c.id = p.category_id
  where b.org_id = p_org and b.currency = 'USD' and b.unit_price > 0 and coalesce(b.po_no, '') <> '期初估价'
    and app.has_role_txt(p_org, array['admin', 'cn_finance'])
  group by p.id, p.code, p.model, c.name
  having max(b.unit_price) >= 1.5 * min(b.unit_price) and max(b.unit_price) - min(b.unit_price) >= 1 $$;

do $$ begin if exists (select 1 from pg_roles where rolname = 'authenticated') then
  revoke all on function app.kd_apply2(uuid), app.kd_price_outliers(uuid) from public;
  grant execute on function app.kd_apply2(uuid), app.kd_price_outliers(uuid) to authenticated;
end if; end $$;
