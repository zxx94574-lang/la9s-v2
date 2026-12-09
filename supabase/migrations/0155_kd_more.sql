-- 0155：一张金蝶单几百行，一句查询（20 万字）装不下 → 接着加的两个入口（只加不清）：
--   kd_lines_add：同一张单的后半截接在 kd_lines_load 后面；import_po_lines_more：同一张采购单的后半截行
create or replace function app.kd_lines_add(p_org uuid, p_kind text, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare n int;
begin
  perform app.require_role(p_org, 'finance');
  insert into app.kd_lines (org_id, kind, doc_no, src_no, d, party_code, party_name, code, wh, qty, amount, currency, amount_xof, biz, extra, imported_by)
  select p_org, p_kind, r->>'doc_no', nullif(r->>'src_no', ''), nullif(r->>'d', '')::date, nullif(r->>'party_code', ''), nullif(r->>'party_name', ''),
    nullif(r->>'code', ''), nullif(r->>'wh', ''), nullif(r->>'qty', '')::numeric, nullif(r->>'amount', '')::numeric, nullif(r->>'currency', ''),
    nullif(r->>'amount_xof', '')::numeric, nullif(r->>'biz', ''), r->'extra', app.uid()
  from jsonb_array_elements(p_rows) r;
  get diagnostics n = row_count;
  return jsonb_build_object('n', n);
end $$;

create or replace function app.import_po_lines_more(p_org uuid, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare x jsonb; v_po uuid; v_p uuid; n int := 0;
begin
  perform app.require_role(p_org, 'admin');
  for x in select * from jsonb_array_elements(p_rows) loop
    select id into v_po from app.purchase_orders where org_id = p_org and po_no = x->>'po_no';
    continue when v_po is null or exists (select 1 from app.po_receipts where po_id = v_po);
    v_p := null;
    select id into v_p from app.products where org_id = p_org and (code = trim(x->>'code') or kingdee_code = trim(x->>'code')) order by (code = trim(x->>'code')) desc limit 1;
    insert into app.po_lines (po_id, product_id, model, qty, qty_received, unit_price, currency)
    values (v_po, v_p, upper(nullif(trim(x->>'model'),'')), (x->>'qty')::numeric::int, least(coalesce((x->>'qty_received')::numeric, 0), (x->>'qty')::numeric)::int,
      nullif(x->>'unit_price','')::numeric, coalesce(nullif(x->>'currency',''), 'USD'));
    n := n + 1;
  end loop;
  update app.purchase_orders o set status = case when not exists (select 1 from app.po_lines where po_id = o.id and qty_received < qty) then 'closed' else 'open' end
  where o.org_id = p_org and o.po_no in (select distinct r->>'po_no' from jsonb_array_elements(p_rows) r);
  return jsonb_build_object('lines', n);
end $$;

do $$ begin if exists (select 1 from pg_roles where rolname = 'authenticated') then
  revoke all on function app.kd_lines_add(uuid, text, jsonb), app.import_po_lines_more(uuid, jsonb) from public;
  grant execute on function app.kd_lines_add(uuid, text, jsonb), app.import_po_lines_more(uuid, jsonb) to authenticated;
end if; end $$;
