-- 0115 上服务器前的安全收口（319）。浏览器版里所有查询都是超级用户跑的，权限上的洞看不出来；
-- 服务器上每个员工是「authenticated」这个数据库角色，能读什么 / 能调什么由这里说了算。
-- 这一版按「照服务器跑」体检（12-01）的结果逐项补：
--   ① 成本、工资这几列，员工在数据库这一层就读不到（不是界面上藏起来）
--   ② 没开行级权限的表补上；按「拥有者身份」跑的视图补上「必须是本公司员工」
--   ③ 只该被系统内部调用的函数收回执行权
--   ④ 修两个只有在服务器上才会暴露的错：decisions 表忘了授权、变更记录函数写错了列名

-- ───────── ④ 先修错 ─────────
grant select on app.decisions to authenticated;

create or replace function app.change_log(p_org uuid, p_limit int default 500)
returns table (id bigint, at timestamptz, who text, action text, entity text, detail jsonb)
language plpgsql stable security definer set search_path = app, public as $$
#variable_conflict use_column
begin
  perform app.require_role(p_org, 'admin');
  return query select a.id, a.at, coalesce(e.short_name, array_to_string(m.roles::text[], '/'), '系统'), a.action, a.entity, a.detail
    from app.audit_log a left join app.members m on m.user_id = a.user_id and m.org_id = a.org_id left join app.employees e on e.id = m.employee_id
    where a.org_id = p_org order by a.at desc limit p_limit;
end $$;

-- ───────── ② 行级权限 ─────────
alter table app.access_unlocks enable row level security;
drop policy if exists access_unlocks_read on app.access_unlocks;
create policy access_unlocks_read on app.access_unlocks for select to authenticated using (app.is_member(org_id));
alter table app.po_docs enable row level security;
drop policy if exists po_docs_read on app.po_docs;
create policy po_docs_read on app.po_docs for select to authenticated
  using (exists (select 1 from app.purchase_orders p where p.id = po_docs.po_id and app.is_member(p.org_id)));
alter table app.po_eta_log enable row level security;
drop policy if exists po_eta_log_read on app.po_eta_log;
create policy po_eta_log_read on app.po_eta_log for select to authenticated
  using (exists (select 1 from app.purchase_orders p where p.id = po_eta_log.po_id and app.is_member(p.org_id)));

-- 按拥有者身份跑的视图（绕过行级权限）：外面包一层「必须是本公司员工」。列不变，用到它们的函数 / 页面不用改。
-- 守卫只管「员工直接查这张视图」（那时当前数据库角色是 authenticated）；系统内部函数（客户端对账、定时快照…）用拥有者身份读，不受影响。
-- 为什么不改成按调用人身份跑：这些是算出来的欠款 / 库存数，底下的收款明细表只给财务几个岗位看，改了以后销售员看到的欠款会少算冲账、数是错的。
do $$
declare v text; d text;
begin
  foreach v in array array['v_ar_aging','v_cash_holding','v_customer_credit','v_deal_due','v_deal_totals','v_notice_matches','v_replenish','v_unbinned','v_wh_commission'] loop
    if to_regclass('app.' || v) is null then continue; end if;
    d := pg_get_viewdef(('app.' || v)::regclass);
    if d ~ 'is_member\(' then continue; end if;
    if not exists (select 1 from information_schema.columns where table_schema = 'app' and table_name = v and column_name = 'org_id') then
      raise exception '0115: 视图 % 没有 org_id 列，不能自动加守卫', v;
    end if;
    execute format('create or replace view app.%I as select * from (%s) _v where (current_user <> ''authenticated'' or app.is_member(_v.org_id))', v, rtrim(trim(d), ';'));
  end loop;
end $$;

-- 在库批次成本层：员工不能直接读（底下是进货成本）；算价的函数用拥有者身份照样读得到。中方走 v_batch_layers_cn。
revoke select on app.v_batch_layers from authenticated;
create or replace view app.v_batch_layers_cn as
  select b.* from app.v_batch_layers b where app.has_role_txt(b.org_id, array['admin', 'cn_finance']);
grant select on app.v_batch_layers_cn to authenticated;

-- ───────── ① 成本 / 工资列 ─────────
-- 做法：整表的读权限收回，再把「除了这几列以外」的列一列一列授回去。以后这四张表加新列，要在迁移里补一句 grant select (新列)。
create or replace function app._grant_cols_except(p_table text, p_hidden text[]) returns void language plpgsql as $$
declare cols text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols from information_schema.columns
    where table_schema = 'app' and table_name = p_table and not (column_name = any(p_hidden));
  execute format('revoke select on app.%I from authenticated', p_table);
  execute format('grant select (%s) on app.%I to authenticated', cols, p_table);
end $$;
revoke execute on function app._grant_cols_except(text, text[]) from public;
select app._grant_cols_except('products', array['rmb_cost', 'cost_owner', 'cost_updated_at', 'fob_rmb']);
select app._grant_cols_except('shipment_lines', array['unit_cost', 'cost_src']);
select app._grant_cols_except('fob_lines', array['rmb_cost']);
select app._grant_cols_except('employees', array['base_salary', 'incentive_per_piece', 'incentive_rate', 'allowance']);

-- 中方（和有「看成本」权限的岗位）读成本的入口。工资：中方 + 国家经理（和工资页同一条规则）。
create or replace function app.can_see_cost(p_org uuid) returns boolean language sql stable security definer set search_path = app, public as $$
  select app.perm_ok(p_org, 'see_cost', array[]::text[]) or app.has_role_txt(p_org, array['cn_finance', 'cn_business'])
$$;
create or replace function app.can_see_pay(p_org uuid) returns boolean language sql stable security definer set search_path = app, public as $$
  select exists (select 1 from app.members m where m.user_id = app.uid() and m.org_id = p_org and m.active
    and ('admin' = any(m.roles::text[]) or 'country_manager' = any(m.roles::text[])))
$$;
create or replace view app.v_cost_products as
  select p.id as product_id, p.org_id, p.rmb_cost, p.cost_owner, p.cost_updated_at, p.fob_rmb from app.products p where app.can_see_cost(p.org_id);
create or replace view app.v_cost_ship_lines as
  select sl.id as shipment_line_id, s.org_id, sl.unit_cost, sl.cost_src from app.shipment_lines sl join app.shipments s on s.id = sl.shipment_id where app.can_see_cost(s.org_id);
create or replace view app.v_cost_fob_lines as
  select l.id as fob_line_id, f.org_id, l.rmb_cost from app.fob_lines l join app.fob_projects f on f.id = l.project_id where app.can_see_cost(f.org_id);
create or replace view app.v_pay_employees as
  select e.id as employee_id, e.org_id, e.base_salary, e.incentive_per_piece, e.incentive_rate, e.allowance from app.employees e where app.can_see_pay(e.org_id);
grant select on app.v_cost_products, app.v_cost_ship_lines, app.v_cost_fob_lines, app.v_pay_employees to authenticated;

-- 员工报价要用的「这位客户的档位价」：原函数是内部用的（客户端也走它），给员工单独一个带守卫的入口
create or replace function app.tier_price_staff(p_product uuid, p_customer uuid, p_currency text) returns numeric
language sql stable security definer set search_path = app, public as $$
  select case when exists (select 1 from app.customers c where c.id = p_customer and app.is_member(c.org_id))
    then app.tier_price(p_product, p_customer, p_currency) end
$$;

-- ───────── ③ 内部函数收回执行权 ─────────
revoke execute on function app.bin_change(uuid, uuid, integer, text, uuid, text) from public, authenticated;
revoke execute on function app.bin_sync_default(uuid, uuid) from public, authenticated;
revoke execute on function app.directive_items_close(uuid) from public, authenticated;
-- 资金账户余额：改成按调用人身份跑（看得到这个账户的人才算得出余额）
alter function app.account_balance(uuid, date) security invoker;
-- 回款账户：谁打开回款页都会调一次「没有就建默认的三个」——只有中方 / 财务真的建，别人调了什么都不做
create or replace function app.ensure_remit_accounts(p_org uuid) returns void language plpgsql security definer set search_path = app, public as $$
begin
  if app.uid() is not null and not app.has_role(p_org, array['admin', 'finance']::app.role_name[]) then return; end if;
  insert into app.remit_accounts (org_id, name, currency, sort) values
    (p_org, '9S 人民币账户', 'CNY', 1), (p_org, 'LA 人民币账户', 'CNY', 2), (p_org, '9S 香港美金账户', 'USD', 3)
  on conflict (org_id, name) do nothing;
end $$;
-- 触发器函数本来就不能直接调，执行权一并收回，省得体检每次都列出来
do $$ declare r record; begin
  for r in select p.oid::regprocedure::text s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.prorettype = 'trigger'::regtype loop
    execute format('revoke execute on function %s from public', r.s);
  end loop;
end $$;

-- ───────── 前端要用的几个入口 ─────────
-- 一个编码「最贵的到岸成本」（当前成本 vs 在库各批次，按最新汇率）：以前这段算式写在前端查询里，所有岗位的浏览器都拿得到；现在只有能看成本的人查得到行
create or replace view app.v_cost_xof as
  select p.id as product_id, p.org_id,
    greatest(
      case when p.rmb_cost is not null and ps.rmb_per_xof > 0 then round((p.rmb_cost / ps.rmb_per_xof + coalesce(p.freight_xof, 0)) / ps.round_to) * ps.round_to end,
      (select max(round((greatest(case b.currency when 'USD' then b.unit_price * ps.xof_per_usd when 'XOF' then b.unit_price else b.unit_price / ps.rmb_per_xof end,
                                  case when b.currency <> 'XOF' and b.pay_rate > 0 then b.unit_price * b.pay_rate else 0 end) + coalesce(b.freight_xof, p.freight_xof, 0)) / ps.round_to) * ps.round_to)
         from app.v_batch_layers b where b.product_id = p.id and b.in_stock > 0)) as cost_xof
  from app.products p join app.price_settings ps on ps.org_id = p.org_id
  where app.can_see_cost(p.org_id);
grant select on app.v_cost_xof to authenticated;

-- 员工档案整行（员工与工资页用）：本公司的人都能看档案，工资那几列只有中方 / 国家经理看得到数，别人是空的。
-- employees 以后加新列：要重建这张视图（它在建的时候把列定死了）。
do $$
declare cols text;
begin
  select string_agg(case when column_name = any(array['base_salary', 'incentive_per_piece', 'incentive_rate', 'allowance'])
      then format('case when app.can_see_pay(e.org_id) then e.%1$I end as %1$I', column_name) else format('e.%I', column_name) end, ', ' order by ordinal_position)
    into cols from information_schema.columns where table_schema = 'app' and table_name = 'employees';
  execute 'drop view if exists app.v_employees_full';
  execute format('create view app.v_employees_full as select %s from app.employees e where (current_user <> ''authenticated'' or app.is_member(e.org_id))', cols);
end $$;
grant select on app.v_employees_full to authenticated;

-- 销售员 / 销售主管要催自己客户的账：欠款和收款记录以前的行级权限里漏了这两个岗位（服务器上他们看到的欠款会是 0）
drop policy if exists ar_entries_sales_read on app.ar_entries;
create policy ar_entries_sales_read on app.ar_entries for select to authenticated using (app.has_role_txt(org_id, array['sales']));
drop policy if exists receipts_sales_read on app.receipts;
create policy receipts_sales_read on app.receipts for select to authenticated using (app.has_role_txt(org_id, array['sales']));
drop policy if exists receipt_allocations_sales_read on app.receipt_allocations;
create policy receipt_allocations_sales_read on app.receipt_allocations for select to authenticated
  using (exists (select 1 from app.receipts r where r.id = receipt_allocations.receipt_id and app.has_role_txt(r.org_id, array['sales'])));
