-- 0150（待改 555，Frank 12-03 23:16「订单 / 收款 / 应收也按岗位分人看」，12-07 夜做）
-- 订单 0128 已经收窄了；这里把钱那一半补上：收款、客户总账、应收、催账。
-- 规矩和客户档案一样（0122）：销售员 / 回收员只看自己客户的；销售主管 / 回收主管看自己的 + 手下那一类的人的 + 没归属的；别的岗位（中方、国家经理、财务、热线、仓库主管…）照旧看全部。
-- 只收「能看到什么」，不动「谁能记收款 / 谁能批」——那些函数里的岗位检查一个没改。
-- 系统自己算账用的（出库闸、欠款拦截、应收恒等式…）都按拥有者身份跑，不受这里影响。

-- 这位客户的钱我看不看得到：我的客户（my_cust），或者我自己建的 / 我经手的单是这位客户的（不然手上这张单欠多少都看不到）
create or replace function app.sees_cust_money(p_org uuid, p_cust uuid) returns boolean
language sql stable security definer set search_path = app, public as $$
  select not app.cust_scoped(p_org)
    or coalesce(app.my_cust(p_org, p_cust), false)
    or exists (select 1 from app.deals d where d.org_id = p_org and d.customer_id = p_cust
         and (d.created_by = app.uid() or coalesce(app.current_employee(p_org) in (d.owner_employee_id, d.picker_employee_id, d.pick_assignee_employee_id), false)))
$$;
revoke execute on function app.sees_cust_money(uuid, uuid) from public;
do $$ begin if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function app.sees_cust_money(uuid, uuid) to authenticated; end if; end $$;

-- 表：销售那条读权限加上「我的客户」
alter policy receipts_sales_read on app.receipts using (app.has_role_txt(org_id, array['sales']) and app.sees_cust_money(org_id, customer_id));
alter policy ar_entries_sales_read on app.ar_entries using (app.has_role_txt(org_id, array['sales']) and app.sees_cust_money(org_id, customer_id));
alter policy receipt_allocations_sales_read on app.receipt_allocations using (exists (select 1 from app.receipts r
  where r.id = receipt_allocations.receipt_id and app.has_role_txt(r.org_id, array['sales']) and app.sees_cust_money(r.org_id, r.customer_id)));
alter policy read_own on app.payment_notices using (app.is_member(org_id) and app.sees_cust_money(org_id, customer_id));
alter policy read_own on app.ar_statements using (app.is_member(org_id) and app.sees_cust_money(org_id, customer_id));
alter policy read_own on app.ar_collections using (app.is_member(org_id) and app.sees_cust_money(org_id, customer_id));

-- 视图（按拥有者身份跑的，0115 包过一层「必须是本公司的」）：在那一层上再加一句
--   按单的（v_deal_totals → v_deal_due）：看得到这张单，就看得到这张单的钱
--   按客户的（v_ar_aging / v_customer_credit）：看得到这位客户的钱才有
do $$
declare v record; d text; d2 text;
begin
  for v in select * from (values
      ('v_deal_totals', '(NOT app.deal_scoped(org_id) OR app.sees_deal_id(deal_id))'),
      ('v_ar_aging', 'app.sees_cust_money(org_id, customer_id)'),
      ('v_customer_credit', 'app.sees_cust_money(org_id, customer_id)')) t(name, extra)
  loop
    d := pg_get_viewdef(('app.' || v.name)::regclass);
    d2 := regexp_replace(d, 'OR app\.is_member\(org_id\)\);?\s*$', 'OR (app.is_member(org_id) AND ' || v.extra || '))');
    if d2 = d then raise exception '0150: % 的守卫没认出来', v.name; end if;
    execute format('create or replace view app.%I as %s', v.name, d2);
  end loop;
end $$;

-- 应收看板 / 没了结的事：原函数改名留着（只给系统自己用），外面套一层按客户过滤
alter function app.ar_board(uuid) rename to ar_board_all;
alter function app.ar_open_items(uuid) rename to ar_open_items_all;
revoke execute on function app.ar_board_all(uuid), app.ar_open_items_all(uuid) from public;
do $$ begin if exists (select 1 from pg_roles where rolname = 'authenticated') then
  revoke execute on function app.ar_board_all(uuid), app.ar_open_items_all(uuid) from authenticated; end if; end $$;

create function app.ar_board(p_org uuid)
returns table (id uuid, code text, name text, city text, country text, tier app.customer_tier, owner_id uuid, owner text, whatsapp_group text,
  hq_filing text, hq_filed_on date, credit_limit numeric, credit_days integer, has_agreement boolean, agreement_basis text,
  total numeric, paid numeric, returned numeric, due numeric, deals jsonb, last_statement date, last_statement_status text,
  last_confirmed date, last_collect date, promise_on date, promise_amount numeric)
language sql stable security definer set search_path = app, public as $$
  select * from app.ar_board_all(p_org) x where app.sees_cust_money(p_org, x.id)
$$;
create function app.ar_open_items(p_org uuid)
returns table (kind text, customer_id uuid, code text, name text, owner_id uuid, owner text, deal_id uuid, biz_no text, ref text, amount numeric, since date, days integer)
language sql stable security definer set search_path = app, public as $$
  select * from app.ar_open_items_all(p_org) x where app.sees_cust_money(p_org, x.customer_id)
$$;
revoke execute on function app.ar_board(uuid), app.ar_open_items(uuid) from public;
do $$ begin if exists (select 1 from pg_roles where rolname = 'authenticated') then
  grant execute on function app.ar_board(uuid), app.ar_open_items(uuid) to authenticated; end if; end $$;

-- 对账恒等式检查：以前是本公司的人都能查全部客户
create or replace function app.ledger_check(p_org uuid)
returns table (customer_id uuid, customer_name text, currency text, balance numeric, due_sum numeric, unallocated numeric, diff numeric)
language sql stable security definer set search_path = app, public as $$
  with b as (select e.customer_id, e.currency, sum(e.amount) as balance from app.ar_entries e where e.org_id = p_org group by 1, 2),
       du as (select t.customer_id, t.currency, sum(t.due) as due_sum from app.v_deal_due t where t.org_id = p_org group by 1, 2),
       u as (select o.customer_id, o.account_currency as currency, sum(o.unallocated) as unallocated from app.v_receipt_open o where o.org_id = p_org group by 1, 2),
       k as (select customer_id, currency from b union select customer_id, currency from du union select customer_id, currency from u)
  select k.customer_id, c.name, k.currency, coalesce(b.balance, 0), coalesce(du.due_sum, 0), coalesce(u.unallocated, 0),
         coalesce(b.balance, 0) - (coalesce(du.due_sum, 0) - coalesce(u.unallocated, 0))
  from k join app.customers c on c.id = k.customer_id
  left join b on b.customer_id = k.customer_id and b.currency = k.currency
  left join du on du.customer_id = k.customer_id and du.currency = k.currency
  left join u on u.customer_id = k.customer_id and u.currency = k.currency
  where app.is_member(p_org) and app.sees_cust_money(p_org, k.customer_id)
    and abs(coalesce(b.balance, 0) - (coalesce(du.due_sum, 0) - coalesce(u.unallocated, 0))) >= 0.01
$$;
