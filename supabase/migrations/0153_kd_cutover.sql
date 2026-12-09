-- 0153 金蝶切换（待改 594，Frank 12-09「直接改」）
-- 五份金蝶导出（采购订单 / 采购入库 / 即时库存 / 销售订单 / 销售出库）原样进 kd_lines / kd_stock，然后「按金蝶对齐」：
--   ① 文件里有、系统里没有的编码 → 建物料   ② 采购批次补上 当月美元汇率 + 每片运费   ③ 库存 = 金蝶即时库存（覆盖）
--   ④ 金蝶上线前就有的货 → 「期初估价」批次   ⑤ 销售订单的未收金额 → 客户期初欠款（一张订单一条）
-- 历史单据只存不重放：不动库存、不动总账。整套可以重复跑（上线前 Frank 还会再导一次）。

-- ── 即时库存原样存一份 ──
create table if not exists app.kd_stock (
  id bigserial primary key,
  org_id uuid not null references app.orgs(id),
  as_of date not null, code text not null, name text, model text, cat text, wh text not null, qty numeric not null,
  imported_at timestamptz not null default now(), imported_by uuid);
create index if not exists kd_stock_k on app.kd_stock (org_id, code);
alter table app.kd_stock enable row level security;
create policy kd_stock_read on app.kd_stock for select using (app.has_role_txt(org_id, array['finance']));
grant select on app.kd_stock to authenticated;

create or replace function app.kd_stock_load(p_org uuid, p_as_of date, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare n int; t numeric;
begin
  perform app.require_role(p_org, 'admin');
  delete from app.kd_stock where org_id = p_org;
  insert into app.kd_stock (org_id, as_of, code, name, model, cat, wh, qty, imported_by)
  select p_org, coalesce(p_as_of, current_date), trim(r->>'code'), nullif(r->>'name', ''), nullif(r->>'model', ''), nullif(r->>'cat', ''), trim(r->>'wh'), (r->>'qty')::numeric, app.uid()
  from jsonb_array_elements(p_rows) r where coalesce(trim(r->>'code'), '') <> '' and coalesce(trim(r->>'wh'), '') <> '' and nullif(r->>'qty', '') is not null;
  select count(*), coalesce(sum(qty), 0) into n, t from app.kd_stock where org_id = p_org;
  perform app.audit(p_org, 'kd_stock_load', 'kd_stock', null, jsonb_build_object('n', n, 'total', t, 'as_of', p_as_of));
  return jsonb_build_object('n', n, 'total', t);
end $$;

-- 金蝶仓库名 → 系统仓库
create or replace function app.kd_wh(p text) returns text language sql immutable as $$
  select case when p ilike '%fob%' then 'FOB' when p ilike '%recycle%' then 'RECYCLE' when p ilike '%pending%' then 'PENDING'
    when p ilike '%defective%9s%' then 'SCRAP-9S' when p ilike '%defective%' then 'SCRAP'
    when p ilike '%9s%material%' then '9S' when p ilike '%la%material%' then 'LA' end $$;

-- ── 每月美元汇率（1 USD = 多少 XOF）：批次入库那个月的汇率锁在批次上，以后不重估 ──
insert into app.org_settings (org_id, key, value)
select id, 'usd_xof_monthly', '{"2026-01":585,"2026-02":590,"2026-03":575,"2026-04":582,"2026-05":589,"2026-06":596,"2026-07":603,"2026-08":610,"2026-09":612,"2026-10":628,"2026-11":628,"2026-12":620}'::jsonb
from app.orgs on conflict (org_id, key) do nothing;

create or replace function app.usd_xof_at(p_org uuid, p_d date) returns numeric language sql stable security definer set search_path = app, public as $$
  with m as (select e.key, e.value::numeric v from jsonb_each_text(coalesce(
      (select s.value from app.org_settings s where s.org_id = p_org and s.key = 'usd_xof_monthly'),
      '{"2026-01":585,"2026-02":590,"2026-03":575,"2026-04":582,"2026-05":589,"2026-06":596,"2026-07":603,"2026-08":610,"2026-09":612,"2026-10":628,"2026-11":628,"2026-12":620}'::jsonb)) e)
  select coalesce(
    (select v from m where key = to_char(coalesce(p_d, current_date), 'YYYY-MM')),
    (select v from m where key < to_char(coalesce(p_d, current_date), 'YYYY-MM') order by key desc limit 1),
    (select v from m order by key limit 1),
    (select xof_per_usd from app.price_settings where org_id = p_org), 600) $$;

-- ── 采购订单导入：带上进货单价；系统里已经自己收过货的单不拿外部数据覆盖 ──
create or replace function app.import_purchase_orders(p_org uuid, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare g record; x jsonb; v_po uuid; v_p uuid; n_po int := 0; n_line int := 0; n_skip int := 0;
begin
  perform app.require_role(p_org, 'admin');
  for g in select r->>'po_no' as po_no, jsonb_agg(r) as rows from jsonb_array_elements(p_rows) r where coalesce(r->>'po_no','') <> '' group by 1 loop
    x := g.rows->0;
    select id into v_po from app.purchase_orders where org_id = p_org and po_no = g.po_no;
    if found then
      if exists (select 1 from app.po_receipts where po_id = v_po)
         or (exists (select 1 from app.po_lines where po_id = v_po and qty_received > 0) and not exists (select 1 from jsonb_array_elements(g.rows) r where r ? 'qty_received')) then
        n_skip := n_skip + 1; continue;
      end if;
      delete from app.po_lines where po_id = v_po;
      update app.purchase_orders set supplier = x->>'supplier', mode = coalesce(nullif(x->>'mode',''), mode), ordered_on = nullif(x->>'ordered_on','')::date,
        eta = coalesce(nullif(x->>'eta','')::date, eta) where id = v_po;
    else
      insert into app.purchase_orders (org_id, po_no, supplier, mode, ordered_on, eta, source)
      values (p_org, g.po_no, x->>'supplier', coalesce(nullif(x->>'mode',''), 'sea'), nullif(x->>'ordered_on','')::date, nullif(x->>'eta','')::date, 'kingdee')
      returning id into v_po;
    end if;
    n_po := n_po + 1;
    for x in select * from jsonb_array_elements(g.rows) loop
      v_p := null;
      select id into v_p from app.products where org_id = p_org and (code = trim(x->>'code') or kingdee_code = trim(x->>'code')) order by (code = trim(x->>'code')) desc limit 1;
      insert into app.po_lines (po_id, product_id, model, qty, qty_received, unit_price, currency)
      values (v_po, v_p, upper(nullif(trim(x->>'model'),'')), (x->>'qty')::numeric::int, least(coalesce((x->>'qty_received')::numeric, 0), (x->>'qty')::numeric)::int,
        nullif(x->>'unit_price','')::numeric, coalesce(nullif(x->>'currency',''), 'USD'));
      n_line := n_line + 1;
    end loop;
    update app.purchase_orders set status = case when not exists (select 1 from app.po_lines where po_id = v_po and qty_received < qty) then 'closed' else 'open' end where id = v_po;
  end loop;
  perform app.audit(p_org, 'import_purchase_orders', 'purchase_orders', null, jsonb_build_object('po', n_po, 'lines', n_line, 'skipped', n_skip));
  return jsonb_build_object('po', n_po, 'lines', n_line, 'skipped', n_skip);
end $$;

-- ── 采购批次导入：再导一次不冲掉已经定好的汇率 / 运费 ──
alter table app.product_batches add column if not exists receipt_id uuid;
create or replace function app.import_product_batches(p_org uuid, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare x jsonb; v_p uuid; b app.product_batches; n_new int := 0; n_upd int := 0; v_bad jsonb := '[]';
begin
  perform app.require_role(p_org, 'admin');
  for x in select * from jsonb_array_elements(p_rows) loop
    select id into v_p from app.products where org_id = p_org and (code = trim(x->>'code') or kingdee_code = trim(x->>'code')) order by (code = trim(x->>'code')) desc limit 1;
    if v_p is null then v_bad := v_bad || jsonb_build_array(x || jsonb_build_object('why', '编码不在物料库')); continue; end if;
    if coalesce((x->>'qty')::numeric, 0) <= 0 or (x->>'unit_price') is null then v_bad := v_bad || jsonb_build_array(x || jsonb_build_object('why', '数量 / 单价缺')); continue; end if;
    b := null;
    if nullif(trim(x->>'po_no'),'') is not null then
      select * into b from app.product_batches where product_id = v_p and po_no = trim(x->>'po_no') and receipt_id is null limit 1;
    end if;
    if b.id is not null then
      x := jsonb_strip_nulls(jsonb_build_object('pay_rate', b.pay_rate, 'freight_xof', b.freight_xof, 'freight_total', b.freight_total, 'freight_pieces', b.freight_pieces)) || x;
    end if;
    perform app.save_product_batch(v_p, b.id, x);
    if b.id is null then n_new := n_new + 1; else n_upd := n_upd + 1; end if;
  end loop;
  return jsonb_build_object('inserted', n_new, 'updated', n_upd, 'bad_rows', v_bad);
end $$;

-- ── 切换前看一眼：会删什么、会变什么 ──
create or replace function app.kd_cutover_preview(p_org uuid)
returns jsonb language plpgsql stable security definer set search_path = app, public as $$
declare r jsonb; c timestamptz := '2026-12-11 00:00+00';
begin
  perform app.require_role(p_org, 'admin');
  with codes as (
    select code from app.kd_stock where org_id = p_org
    union select code from app.kd_lines where org_id = p_org and kind in ('po', 'grn', 'so', 'out', 'ret') and code is not null and code <> ''),
  so as (select doc_no, max(party_code) pc, max((extra->>'unpaid')::numeric) u from app.kd_lines where org_id = p_org and kind = 'so' group by doc_no)
  select jsonb_build_object(
    'wipe', jsonb_build_object(
      'deals', (select count(*) from app.deals where org_id = p_org and created_at < c and not (kind = 'opening' and coalesce(note, '') like '金蝶期初%')),
      'shipments', (select count(*) from app.shipments s join app.deals d on d.id = s.deal_id where d.org_id = p_org and d.created_at < c),
      'receipts', (select count(*) from app.receipts where org_id = p_org and created_at < c),
      'returns', (select count(*) from app.returns t join app.deals d on d.id = t.deal_id where d.org_id = p_org and d.created_at < c),
      'fob', (select count(*) from app.fob_projects where org_id = p_org and created_at < c),
      'reserved', (select coalesce(sum(s.qty_reserved), 0) from app.stock_items s join app.warehouses w on w.id = s.warehouse_id where w.org_id = p_org)),
    'files', (select coalesce(jsonb_object_agg(kind, jsonb_build_object('n', n, 'docs', docs, 'qty', qty, 'd0', d0, 'd1', d1)), '{}') from
      (select kind, count(*) n, count(distinct doc_no) docs, sum(qty) qty, min(d)::text d0, max(d)::text d1 from app.kd_lines where org_id = p_org and kind in ('po', 'grn', 'so', 'out', 'ret') group by kind) x),
    'stock_file', (select coalesce(jsonb_object_agg(coalesce(wh, '?'), q), '{}') from (select app.kd_wh(wh) wh, sum(qty) q from app.kd_stock where org_id = p_org group by 1) x),
    'stock_file_total', (select coalesce(sum(qty), 0) from app.kd_stock where org_id = p_org),
    'stock_as_of', (select max(as_of)::text from app.kd_stock where org_id = p_org),
    'stock_now', (select coalesce(jsonb_object_agg(code, q), '{}') from (select w.code, sum(s.qty_on_hand) q from app.stock_items s join app.warehouses w on w.id = s.warehouse_id where w.org_id = p_org group by w.code) x),
    'stock_now_total', (select coalesce(sum(s.qty_on_hand), 0) from app.stock_items s join app.warehouses w on w.id = s.warehouse_id where w.org_id = p_org),
    'new_codes', (select count(*) from codes c2 where not exists (select 1 from app.products p where p.org_id = p_org and (p.code = c2.code or p.kingdee_code = c2.code))),
    'unpaid_n', (select count(*) from so where u > 0), 'unpaid_total', (select coalesce(sum(u), 0) from so where u > 0),
    'unpaid_no_cust', (select coalesce(jsonb_agg(distinct pc), '[]') from so where u > 0 and not exists (select 1 from app.customers cu where cu.org_id = p_org and cu.code = upper(so.pc))),
    'batches', (select count(*) from app.product_batches where org_id = p_org),
    'batches_no_rate', (select count(*) from app.product_batches where org_id = p_org and currency <> 'XOF' and pay_rate is null),
    'last', (select value from app.org_settings where org_id = p_org and key = 'kd_cutover_last')) into r;
  return r;
end $$;

-- ── 清掉切换前的模拟单据（订单、出库、收款、总账、退货、FOB 测试项目）；物料 / 客户 / 员工 / 库位 / 设置都不动 ──
-- 只删 2026-12-11 之前建的；过了这天再点什么都不会删（防误点）。
create or replace function app.kd_cutover_wipe(p_org uuid, p_word text)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare c timestamptz := '2026-12-11 00:00+00'; D uuid[]; R uuid[]; P uuid[]; M uuid[]; res jsonb := '{}'; n int;
begin
  perform app.require_role(p_org, 'admin');
  if coalesce(p_word, '') <> '清掉模拟单据' then raise exception 'VALIDATION: 要输入「清掉模拟单据」才会执行'; end if;
  select coalesce(array_agg(id), '{}') into D from app.deals where org_id = p_org and created_at < c and not (kind = 'opening' and coalesce(note, '') like '金蝶期初%');
  select coalesce(array_agg(id), '{}') into R from app.receipts where org_id = p_org and created_at < c;
  select coalesce(array_agg(id), '{}') into P from app.fob_projects where org_id = p_org and created_at < c;
  -- FOB 测试项目
  select coalesce(array_agg(move_id) filter (where move_id is not null), '{}') into M from app.fob_payments where project_id = any(P);
  delete from app.fob_direct_pays where project_id = any(P);
  delete from app.fob_payments where project_id = any(P);
  delete from app.fob_events where project_id = any(P);
  update app.purchase_orders set fob_project_id = null where fob_project_id = any(P);
  update app.purchase_requests set fob_project_id = null where fob_project_id = any(P);
  delete from app.fob_projects where id = any(P); get diagnostics n = row_count; res := res || jsonb_build_object('fob', n);
  -- 钱
  delete from app.cn_collects where deal_id = any(D) or receipt_id = any(R);
  delete from app.debt_releases where deal_id = any(D);
  delete from app.receipt_allocations where deal_id = any(D) or receipt_id = any(R);
  delete from app.receipt_refunds where receipt_id = any(R);
  delete from app.receipt_discrepancies where deal_id = any(D);
  delete from app.cash_moves where receipt_id = any(R) or id = any(M); get diagnostics n = row_count; res := res || jsonb_build_object('cash_moves', n);
  delete from app.ar_entries where org_id = p_org and (deal_id = any(D) or ref_id = any(R) or (deal_id is null and at < c)); get diagnostics n = row_count; res := res || jsonb_build_object('ar_entries', n);
  delete from app.receipts where id = any(R); get diagnostics n = row_count; res := res || jsonb_build_object('receipts', n);
  delete from app.bad_debt_writeoffs where deal_id = any(D);
  delete from app.payment_appeals where deal_id = any(D);
  delete from app.price_adjustments where deal_id = any(D);
  -- 货
  delete from app.returns where deal_id = any(D); get diagnostics n = row_count; res := res || jsonb_build_object('returns', n);
  delete from app.kingdee_outbox where shipment_id in (select id from app.shipments where deal_id = any(D));
  delete from app.shipments where deal_id = any(D); get diagnostics n = row_count; res := res || jsonb_build_object('shipments', n);
  update app.wants set deal_line_id = null where deal_line_id in (select id from app.deal_lines where deal_id = any(D));
  update app.inquiries set deal_id = null where deal_id = any(D);
  update app.hotline_calls set deal_id = null where deal_id = any(D);
  update app.visits set deal_id = null where deal_id = any(D);
  update app.issue_reports set deal_id = null where deal_id = any(D);
  update app.store_orders set deal_id = null where deal_id = any(D);
  update app.deals set parent_deal_id = null where parent_deal_id = any(D);
  delete from app.deals where id = any(D); get diagnostics n = row_count; res := res || jsonb_build_object('deals', n);
  update app.stock_items s set qty_reserved = 0 from app.warehouses w where w.id = s.warehouse_id and w.org_id = p_org and s.qty_reserved <> 0;
  get diagnostics n = row_count; res := res || jsonb_build_object('unreserved_rows', n);
  delete from app.credit_marks where org_id = p_org;
  perform app.audit(p_org, 'kd_cutover_wipe', 'deals', null, res);
  return res;
end $$;

-- ── 文件里有、系统里没有的编码 → 建物料：种类按「金蝶这个分类下、系统里已有的物料大多数归哪类」来认，认不出放「未分类」──
create or replace function app.kd_new_products(p_org uuid)
returns int language plpgsql security definer set search_path = app, public as $$
declare r record; v_cat uuid; v_none uuid; n_prod int := 0;
begin
  perform app.require_role(p_org, 'admin');
  select id into v_none from app.categories where org_id = p_org and name = '未分类';
  if v_none is null then insert into app.categories (org_id, name, sort) values (p_org, '未分类', 999) returning id into v_none; end if;
  for r in
    with src as (
      select code, name, model, cat, 1 pri from app.kd_stock where org_id = p_org
      union all select code, extra->>'name', extra->>'model', extra->>'cat', 2 from app.kd_lines where org_id = p_org and kind in ('po', 'grn', 'so', 'out', 'ret') and coalesce(code, '') <> ''),
    one as (select distinct on (code) code, name, model, cat from src order by code, pri, (name is null), (model is null)),
    catmap as (select s.cat, mode() within group (order by p.category_id) as category_id
               from (select distinct code, cat from src where cat is not null) s join app.products p on p.org_id = p_org and p.code = s.code group by s.cat)
    select o.code, o.name, o.model, m.category_id from one o left join catmap m on m.cat = o.cat
    where not exists (select 1 from app.products p where p.org_id = p_org and (p.code = o.code or p.kingdee_code = o.code))
  loop
    v_cat := coalesce(r.category_id, v_none);
    begin
      insert into app.products (org_id, code, category_id, model, kingdee_name)
      values (p_org, r.code, v_cat, upper(coalesce(nullif(trim(r.model), ''), nullif(trim(r.name), ''), r.code)), r.name);
    exception when unique_violation then
      insert into app.products (org_id, code, category_id, model, kingdee_name, variant)
      values (p_org, r.code, v_cat, upper(coalesce(nullif(trim(r.model), ''), nullif(trim(r.name), ''), r.code)), r.name, r.code);
    end;
    n_prod := n_prod + 1;
  end loop;
  if n_prod > 0 then perform app.audit(p_org, 'kd_new_products', 'products', null, jsonb_build_object('n', n_prod)); end if;
  return n_prod;
end $$;

-- ── 按金蝶对齐（可以重复跑）──
create or replace function app.kd_apply(p_org uuid)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare r record; n_prod int := 0; n_rate int := 0; n_fr int := 0; n_est int := 0; n_open int := 0; t_open numeric := 0;
  v_bad jsonb := '[]'; v_keep jsonb := '[]'; v_nocust jsonb := '[]'; v_deal uuid; n_moved int := 0; v_as date; res jsonb;
begin
  perform app.require_role(p_org, 'admin');
  if not exists (select 1 from app.kd_stock where org_id = p_org) then raise exception 'VALIDATION: 还没导入金蝶即时库存，先把「即时库存」那份 Excel 拖进来'; end if;
  select max(as_of) into v_as from app.kd_stock where org_id = p_org;

  n_prod := app.kd_new_products(p_org);   -- ① 没有的编码建物料
  -- 采购行里当时没编码的，现在补上
  update app.po_lines l set product_id = p.id from app.purchase_orders o, app.kd_lines k, app.products p
  where l.po_id = o.id and o.org_id = p_org and l.product_id is null and k.org_id = p_org and k.kind = 'po' and k.doc_no = o.po_no
    and upper(k.extra->>'model') = l.model and p.org_id = p_org and p.code = k.code;

  -- ② 批次：美元批次没锁汇率的，按入库那个月的汇率锁上；没填每片运费的，按采购单的预估物流费 ÷ 整单片数
  update app.product_batches b set pay_rate = app.usd_xof_at(p_org, b.ordered_on)
  where b.org_id = p_org and b.currency = 'USD' and b.pay_rate is null;
  get diagnostics n_rate = row_count;
  update app.product_batches b set note = '【进价异常】单价超过 1,000 美元，照金蝶原样导入，要核对 · ' || coalesce(b.note, '')
  where b.org_id = p_org and b.currency = 'USD' and b.unit_price > 1000 and coalesce(b.note, '') not like '【进价异常】%';
  with f as (select doc_no, max((extra->>'freight')::numeric) fr, sum(qty) pcs from app.kd_lines where org_id = p_org and kind = 'po' group by doc_no)
  update app.product_batches b set freight_xof = round(f.fr / f.pcs * b.pay_rate)
  from f where b.org_id = p_org and b.po_no = f.doc_no and b.freight_xof is null and b.currency = 'USD' and b.pay_rate > 0 and f.fr > 0 and f.pcs > 0;
  get diagnostics n_fr = row_count;

  -- ③ 库存 = 金蝶即时库存
  drop table if exists _kd_target; drop table if exists _kd_diff;
  create temp table _kd_target on commit drop as
  select p.id as product_id, w.id as warehouse_id, sum(k.qty)::int as q
  from app.kd_stock k
  join lateral (select id from app.products p where p.org_id = p_org and (p.code = k.code or p.kingdee_code = k.code) order by (p.code = k.code) desc limit 1) p on true
  join app.warehouses w on w.org_id = p_org and upper(w.code) = app.kd_wh(k.wh)
  where k.org_id = p_org group by 1, 2;
  select coalesce(jsonb_agg(jsonb_build_object('code', code, 'wh', wh, 'qty', qty, 'why', '仓库认不出')), '[]') into v_bad
  from app.kd_stock k where k.org_id = p_org and not exists (select 1 from app.warehouses w where w.org_id = p_org and upper(w.code) = app.kd_wh(k.wh));
  insert into app.stock_items (warehouse_id, product_id) select warehouse_id, product_id from _kd_target on conflict (warehouse_id, product_id) do nothing;
  create temp table _kd_diff on commit drop as
  select s.id, coalesce(t.q, 0) - s.qty_on_hand as d, s.qty_reserved, coalesce(t.q, 0) as q
  from app.stock_items s join app.warehouses w on w.id = s.warehouse_id and w.org_id = p_org
  left join _kd_target t on t.warehouse_id = s.warehouse_id and t.product_id = s.product_id
  where coalesce(t.q, 0) <> s.qty_on_hand;
  select v_bad || coalesce(jsonb_agg(jsonb_build_object('code', p.code, 'wh', w.code, 'qty', x.q, 'why', '比已预占 ' || x.qty_reserved || ' 还少，没动')), '[]') into v_bad
  from _kd_diff x join app.stock_items s on s.id = x.id join app.products p on p.id = s.product_id join app.warehouses w on w.id = s.warehouse_id where x.q < x.qty_reserved;
  delete from _kd_diff where q < qty_reserved;
  update app.stock_items s set qty_on_hand = x.q from _kd_diff x where x.id = s.id;
  insert into app.stock_moves (stock_item_id, qty, reason, ref_type, ref_id, by_user) select id, d, 'opening', 'kingdee', null, app.uid() from _kd_diff;
  get diagnostics n_moved = row_count;

  -- ④ 金蝶上线前就有的货（库存比今年所有入库加起来还多的那部分）→ 「期初估价」批次，按最近一次进价估
  delete from app.product_batches where org_id = p_org and po_no = '期初估价';
  for r in
    with oh as (select s.product_id, sum(s.qty_on_hand) q from app.stock_items s join app.warehouses w on w.id = s.warehouse_id and w.org_id = p_org and w.kind in ('local', 'fob') group by 1),
    bs as (select product_id, sum(qty) q from app.product_batches where org_id = p_org group by 1)
    select oh.product_id, (oh.q - bs.q)::int as extra, lb.currency, lb.unit_price, lb.pay_rate, lb.freight_xof
    from oh join bs on bs.product_id = oh.product_id
    join lateral (select * from app.product_batches b where b.product_id = oh.product_id order by b.ordered_on desc nulls last, b.created_at desc limit 1) lb on true
    where oh.q > bs.q
  loop
    insert into app.product_batches (org_id, product_id, po_no, ordered_on, qty, currency, unit_price, freight_xof, pay_rate, source, note, created_by)
    values (p_org, r.product_id, '期初估价', date '2025-12-31', r.extra, r.currency, r.unit_price, r.freight_xof, r.pay_rate, 'kingdee',
      '期初估价：金蝶上线前就有的货，没有采购单，按最近一次进价估', app.uid());
    n_est := n_est + 1;
  end loop;

  -- ⑤ 销售订单的未收金额 → 客户期初欠款（没被收款冲过的旧期初先拿掉再建；冲过的留着不动）
  select coalesce(jsonb_agg(d.biz_no), '[]') into v_keep from app.deals d
  where d.org_id = p_org and d.kind = 'opening' and d.note like '金蝶期初%' and exists (select 1 from app.receipt_allocations a where a.deal_id = d.id);
  delete from app.ar_entries e using app.deals d where e.deal_id = d.id and d.org_id = p_org and d.kind = 'opening' and d.note like '金蝶期初%'
    and not exists (select 1 from app.receipt_allocations a where a.deal_id = d.id);
  delete from app.deals d where d.org_id = p_org and d.kind = 'opening' and d.note like '金蝶期初%'
    and not exists (select 1 from app.receipt_allocations a where a.deal_id = d.id);
  for r in
    select k.doc_no, max(k.party_code) pc, max(k.party_name) pn, min(k.d) d, max((k.extra->>'unpaid')::numeric) u
    from app.kd_lines k where k.org_id = p_org and k.kind = 'so' group by k.doc_no having max((k.extra->>'unpaid')::numeric) > 0 order by min(k.d), k.doc_no
  loop
    continue when exists (select 1 from app.deals where org_id = p_org and biz_no = r.doc_no);
    select id into v_deal from app.customers where org_id = p_org and code = upper(trim(r.pc));
    if v_deal is null then v_nocust := v_nocust || jsonb_build_array(jsonb_build_object('so', r.doc_no, 'code', r.pc, 'name', r.pn, 'amount', r.u)); continue; end if;
    insert into app.deals (org_id, kind, biz_no, customer_id, currency, status, note, created_by, opened_on)
    values (p_org, 'opening', r.doc_no, v_deal, 'XOF', 'shipped', '金蝶期初 · 销售订单未收', app.uid(), r.d) returning id into v_deal;
    insert into app.ar_entries (org_id, customer_id, currency, kind, amount, deal_id, note, at)
    select p_org, customer_id, 'XOF', 'opening', r.u, id, r.doc_no, coalesce(r.d::timestamptz, now()) from app.deals where id = v_deal;
    n_open := n_open + 1; t_open := t_open + r.u;
  end loop;

  res := jsonb_build_object('at', now(), 'as_of', v_as, 'new_products', n_prod, 'rates_locked', n_rate, 'freight_filled', n_fr,
    'stock_rows_changed', n_moved, 'stock_total', (select coalesce(sum(s.qty_on_hand), 0) from app.stock_items s join app.warehouses w on w.id = s.warehouse_id where w.org_id = p_org),
    'stock_by_wh', (select jsonb_object_agg(code, q) from (select w.code, sum(s.qty_on_hand) q from app.stock_items s join app.warehouses w on w.id = s.warehouse_id where w.org_id = p_org group by w.code) x),
    'file_total', (select sum(qty) from app.kd_stock where org_id = p_org),
    'est_batches', n_est, 'est_qty', (select coalesce(sum(qty), 0) from app.product_batches where org_id = p_org and po_no = '期初估价'),
    'no_cost_codes', (select count(*) from (select s.product_id from app.stock_items s join app.warehouses w on w.id = s.warehouse_id and w.org_id = p_org and w.kind in ('local', 'fob')
        group by 1 having sum(s.qty_on_hand) > 0 and not exists (select 1 from app.product_batches b where b.product_id = s.product_id)) x),
    'no_cost_qty', (select coalesce(sum(q), 0) from (select sum(s.qty_on_hand) q from app.stock_items s join app.warehouses w on w.id = s.warehouse_id and w.org_id = p_org and w.kind in ('local', 'fob')
        group by s.product_id having sum(s.qty_on_hand) > 0 and not exists (select 1 from app.product_batches b where b.product_id = s.product_id)) x),
    'opening_n', n_open, 'opening_total', t_open, 'opening_kept', v_keep, 'no_customer', v_nocust, 'bad', v_bad);
  insert into app.org_settings (org_id, key, value, updated_by) values (p_org, 'kd_cutover_last', res - 'bad' - 'no_customer', app.uid())
  on conflict (org_id, key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();
  perform app.audit(p_org, 'kd_apply', 'stock_items', null, res - 'bad' - 'no_customer');
  return res;
end $$;

-- ── 金蝶历史单据清单（一张单一行）──
create or replace function app.kd_docs(p_org uuid, p_kind text)
returns table (doc_no text, d date, party_code text, party_name text, src_no text, n int, qty numeric, amount numeric, unpaid numeric, wh text)
language sql stable security definer set search_path = app, public as $$
  select k.doc_no, min(k.d), max(k.party_code), max(k.party_name), max(k.src_no), count(*)::int, sum(k.qty), sum(k.amount),
    max((k.extra->>'unpaid')::numeric), string_agg(distinct app.kd_wh(k.wh), ' ')
  from app.kd_lines k where k.org_id = p_org and k.kind = p_kind and app.has_role_txt(p_org, array['finance'])
  group by k.doc_no $$;

-- ── 入库单确认成本（下推入库以后：进价 + 汇率 + 运费分摊 → 这批货的采购成本）──
create table if not exists app.po_receipt_costs (
  receipt_id uuid primary key references app.po_receipts(id) on delete cascade,
  org_id uuid not null references app.orgs(id),
  detail jsonb not null, set_by uuid, set_at timestamptz not null default now());
alter table app.po_receipt_costs enable row level security;
create policy po_receipt_costs_read on app.po_receipt_costs for select using (app.has_role_txt(org_id, array['admin', 'cn_finance']));
grant select on app.po_receipt_costs to authenticated;

-- 这张入库单每一行：编码 / 片数 / 采购单上的进价（只中方 / 国内财务）
create or replace function app.grn_cost_lines(p_receipt uuid)
returns table (line_id uuid, product_id uuid, code text, model text, qty int, unit_price numeric, currency text)
language sql stable security definer set search_path = app, public as $$
  select l.id, l.product_id, p.code, coalesce(p.model, l.model), (coalesce((x->>'local_qty')::int, 0) + coalesce((x->>'fob_qty')::int, 0)), l.unit_price, coalesce(l.currency, 'USD')
  from app.po_receipts g, jsonb_array_elements(g.lines) x
  join app.po_lines l on l.id = (x->>'line_id')::uuid left join app.products p on p.id = l.product_id
  where g.id = p_receipt and app.has_role_txt(g.org_id, array['admin', 'cn_finance']) $$;

-- p: { rate, freight_total, freight_cur: 'USD' | 'XOF', lines: [{ line_id, unit_price, freight_xof }] }
--   freight_xof 每片运费（西法）：前端先按片数平摊好，人可以逐行改或统一填一个固定数；这里照单全收，存成批次。
create or replace function app.grn_set_cost(p_receipt uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare g app.po_receipts; po app.purchase_orders; x jsonb; r record; v_rate numeric; n int := 0; v_b uuid; v_price numeric; v_fr numeric; v_val numeric := 0; v_frt numeric := 0; v_pcs int := 0;
begin
  select * into g from app.po_receipts where id = p_receipt;
  if g.id is null then raise exception 'NOT_FOUND: 入库单不存在'; end if;
  perform app.require_role(g.org_id, 'admin');
  select * into po from app.purchase_orders where id = g.po_id;
  v_rate := nullif(p->>'rate', '')::numeric;
  if coalesce(v_rate, 0) <= 0 then raise exception 'VALIDATION: 汇率要填（1 美元 = 多少西法）'; end if;
  for r in select * from app.grn_cost_lines(p_receipt) loop
    continue when r.qty <= 0 or r.product_id is null;
    select e into x from jsonb_array_elements(coalesce(p->'lines', '[]')) e where (e->>'line_id')::uuid = r.line_id limit 1;
    v_price := coalesce(nullif(x->>'unit_price', '')::numeric, r.unit_price);
    if v_price is null then raise exception 'VALIDATION: % 没有进价，先填上', r.model; end if;
    v_fr := coalesce(nullif(x->>'freight_xof', '')::numeric, 0);
    if v_fr < 0 or v_price < 0 then raise exception 'VALIDATION: 进价 / 运费不能是负数'; end if;
    select id into v_b from app.product_batches where receipt_id = p_receipt and product_id = r.product_id limit 1;
    if v_b is null then
      insert into app.product_batches (org_id, product_id, po_no, ordered_on, qty, currency, unit_price, freight_xof, pay_rate, source, note, created_by, receipt_id)
      values (g.org_id, r.product_id, po.po_no, g.created_at::date, r.qty, r.currency, v_price, v_fr, case when r.currency = 'XOF' then null else v_rate end, 'manual', '入库单 ' || g.grn_no, app.uid(), p_receipt);
    else
      update app.product_batches set qty = r.qty, currency = r.currency, unit_price = v_price, freight_xof = v_fr, pay_rate = case when r.currency = 'XOF' then null else v_rate end where id = v_b;
    end if;
    n := n + 1; v_pcs := v_pcs + r.qty; v_frt := v_frt + v_fr * r.qty;
    v_val := v_val + r.qty * (case when r.currency = 'XOF' then v_price else v_price * v_rate end + v_fr);
  end loop;
  if n = 0 then raise exception 'VALIDATION: 这张入库单没有能算成本的行'; end if;
  insert into app.po_receipt_costs (receipt_id, org_id, detail, set_by)
  values (p_receipt, g.org_id, jsonb_build_object('rate', v_rate, 'freight_total', p->'freight_total', 'freight_cur', p->'freight_cur', 'pcs', v_pcs, 'freight_xof', round(v_frt), 'cost_xof', round(v_val), 'lines', n), app.uid())
  on conflict (receipt_id) do update set detail = excluded.detail, set_by = excluded.set_by, set_at = now();
  perform app.audit(g.org_id, 'grn_set_cost', 'po_receipts', p_receipt, jsonb_build_object('grn', g.grn_no, 'po', po.po_no, 'rate', v_rate, 'pcs', v_pcs, 'freight_xof', round(v_frt), 'cost_xof', round(v_val)));
  return jsonb_build_object('lines', n, 'pcs', v_pcs, 'freight_xof', round(v_frt), 'cost_xof', round(v_val));
end $$;

-- 还没确认成本的入库单（中方待办）
create or replace function app.grn_cost_todo(p_org uuid) returns int language sql stable security definer set search_path = app, public as $$
  select case when app.has_role_txt(p_org, array['admin']) then
    (select count(*)::int from app.po_receipts g where g.org_id = p_org and not exists (select 1 from app.po_receipt_costs c where c.receipt_id = g.id)) else 0 end $$;

alter function app.kd_apply(uuid) set statement_timeout = '300s';
alter function app.kd_cutover_wipe(uuid, text) set statement_timeout = '300s';
alter function app.kd_new_products(uuid) set statement_timeout = '300s';

do $$
declare fn text;
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    foreach fn in array array['app.kd_stock_load(uuid, date, jsonb)', 'app.kd_wh(text)', 'app.usd_xof_at(uuid, date)', 'app.kd_cutover_preview(uuid)', 'app.kd_cutover_wipe(uuid, text)',
      'app.kd_apply(uuid)', 'app.kd_new_products(uuid)', 'app.kd_docs(uuid, text)', 'app.grn_cost_lines(uuid)', 'app.grn_set_cost(uuid, jsonb)', 'app.grn_cost_todo(uuid)',
      'app.import_purchase_orders(uuid, jsonb)', 'app.import_product_batches(uuid, jsonb)'] loop
      execute format('revoke all on function %s from public', fn);
      execute format('grant execute on function %s to authenticated', fn);
    end loop;
  end if;
end $$;
