-- 0137 (Frank 12-06, 待改 580): 订单号改成金蝶销售订单的格式 CISO + 年月日 + 三位流水 (例 CISO261207001),
-- 导入金蝶时「单据编号」直接用系统的号. 老单号 (CI-261205-01) 不动; 报价 / 找货 / 销售单 / 出库单照旧跟在订单号后面 (-Q / -P / -O / -S1).
create or replace function app.next_doc_no(p_org uuid, p_type text)
returns text language plpgsql security definer set search_path = app, public as $$
declare v_period text; v_no int; v_prefix text;
begin
  select doc_prefix into v_prefix from app.orgs where id = p_org;
  if p_type = 'BIZ' then
    v_period := to_char(now() at time zone 'UTC', 'YYMMDD');
    insert into app.doc_counters as c (org_id, doc_type, period, last_no) values (p_org, 'ORD', v_period, 1)
    on conflict (org_id, doc_type, period) do update set last_no = c.last_no + 1 returning last_no into v_no;
    return v_prefix || 'SO' || v_period || lpad(v_no::text, 3, '0');
  end if;
  v_period := to_char(now() at time zone 'UTC', 'YYMM');
  insert into app.doc_counters as c (org_id, doc_type, period, last_no) values (p_org, p_type, v_period, 1)
  on conflict (org_id, doc_type, period) do update set last_no = c.last_no + 1 returning last_no into v_no;
  return p_type || '-' || v_prefix || '-' || v_period || '-' || lpad(v_no::text, 4, '0');
end $$;
revoke all on function app.next_doc_no(uuid, text) from public;
