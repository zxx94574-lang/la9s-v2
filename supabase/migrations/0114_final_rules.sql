-- 0114 最终版前收口（Frank 11-30 23:17「事情都定好了，直接改」）
-- ① 547 没设账期 = 现金客户：当天结清；过夜还有没结清的（差 1 块也算）→ 红、紧急、这位客户不再出货（底线，中方也不能放行）
-- ② 审批：中方（Frank / 汪波）任何一个定了就生效，另一个收到知会 → 没单独设过的类型默认从「自己定」改成「知会」
-- ③ 盘点差异池：全公司一个池子；出「实物有、金蝶没有」的货时，金蝶那边扣谁：同货 → 同品牌同种类 → 别的品牌同种类 → 别的种类

create or replace function app.is_cash_customer(c app.customers) returns boolean language sql immutable as $$
  select coalesce(c.credit_days, 0) = 0 and c.credit_limit is null
$$;
create or replace function app.prod_brand(p app.products) returns text language sql immutable as $$
  select coalesce(nullif(upper(trim(p.brand)), ''), upper(substring(p.model from '^[A-Za-z]+')), '')
$$;

create or replace function app.trg_ship_credit_gate() returns trigger language plpgsql security definer set search_path = app, public as $$
declare d app.deals; c app.customers; cr app.v_customer_credit; v_rest numeric; v_due numeric; v_at timestamptz; v_no text;
begin
  select * into d from app.deals where id = new.deal_id;
  if d.kind <> 'normal' then return new; end if;
  if not coalesce((select (value->>'on')::boolean from app.org_settings where org_id = d.org_id and key = 'credit_gate'), true) then return new; end if;
  select * into c from app.customers where id = d.customer_id;
  -- 547 底线：没设账期 = 现金客户，当天结清。过了夜还有没结清的单（差 1 块也算）→ 这位客户一片都不出，中方也不能放行；收清才放开
  if app.is_cash_customer(c) and coalesce((select (value->>'cash_overnight')::boolean from app.org_settings where org_id = d.org_id and key = 'ar_policy'), true) then
    select t.due, t.first_shipped_at, x.biz_no into v_due, v_at, v_no from app.v_deal_due t join app.deals x on x.id = t.deal_id
      where t.customer_id = d.customer_id and t.due > 0 and t.first_shipped_at::date < current_date order by t.first_shipped_at limit 1;
    if v_no is not null then
      raise exception 'CREDIT_BLOCK: % 是现金客户（没设账期），% 出的 % 还差 % 没结清。现金客户必须当天结清，过夜没结清就不能再出货——先把钱收清。这条不能放行；确实要给账期，请中方先在客户档案里设账期',
        c.name, to_char(v_at, 'MM-DD'), v_no, to_char(v_due, 'FM999,999,999,990');
    end if;
  end if;
  if d.credit_released_at is not null then return new; end if;
  if c.has_agreement then return new; end if;   -- 协议客户：界面上照样提醒，不拦
  select * into cr from app.v_customer_credit where customer_id = d.customer_id;
  select coalesce(sum((l.qty_supply - l.qty_shipped) * coalesce(l.unit_price, 0)), 0) into v_rest from app.deal_lines l where l.deal_id = d.id and l.qty_supply > l.qty_shipped;
  if d.currency <> 'XOF' then v_rest := v_rest * coalesce(d.fx_rate, 0); end if;
  if c.credit_limit is not null and coalesce(cr.balance, 0) + v_rest > c.credit_limit and not (d.approval = 'approved' and '超欠款上限' = any(d.approval_reasons)) then
    raise exception 'CREDIT_BLOCK: % 出了这张单就超欠款上限（现在欠 %，这张单 %，上限 %）：先收款，或请中方在订单上放行', c.name,
      to_char(coalesce(cr.balance, 0), 'FM999,999,999,990'), to_char(v_rest, 'FM999,999,999,990'), to_char(c.credit_limit, 'FM999,999,999,990');
  end if;
  if coalesce(cr.over_days, false) and not (d.approval = 'approved' and '超账期' = any(d.approval_reasons)) then
    raise exception 'CREDIT_BLOCK: % 最老的欠款已经 % 天，超过账期 % 天：先收款，或请中方在订单上放行', c.name, cr.oldest_days, c.credit_days;
  end if;
  return new;
end $$;

create or replace function app.ar_open_items(p_org uuid)
returns table (kind text, customer_id uuid, code text, name text, owner_id uuid, owner text, deal_id uuid, biz_no text, ref text, amount numeric, since date, days int)
language plpgsql stable security definer set search_path = app, public as $$
#variable_conflict use_column
declare v_pol jsonb; v_uns int; v_unv int;
begin
  perform app.require_role(p_org, 'admin', 'finance', 'manager', 'sales_manager', 'country_manager', 'hotline', 'sales');
  select value into v_pol from app.org_settings where org_id = p_org and key = 'ar_policy';
  v_uns := greatest(0, coalesce((v_pol->>'unsigned_days')::int, 2));
  v_unv := greatest(0, coalesce((v_pol->>'unverified_days')::int, 2));
  return query
  with x as (
    -- 退货收了，还没跟客户对清（没确认的，或老流程里确认了没对的）
    select 'return_recon'::text as kind, r.customer_id, r.deal_id, r.rt_no as ref, r.amount,
           (case when app.return_is_exc(r) then r.decided_at else r.requested_at end)::date as since
      from app.returns r where r.org_id = p_org and r.reconciled_at is null
        and (r.status = 'approved' or (r.status = 'requested' and not app.return_is_exc(r)))
    union all   -- 跟客户对清了（或原则上不认的），等中方确认；中方没确认，单子不关、账不减
    select 'return_wait', r.customer_id, r.deal_id, r.rt_no, r.amount, coalesce(r.reconciled_at, r.requested_at)::date
      from app.returns r where r.org_id = p_org and r.status = 'requested' and (r.reconciled_at is not null or app.return_is_exc(r))
    union all   -- 确认了，货还在待检仓没检完
    select 'return_inspect', r.customer_id, r.deal_id, r.rt_no, r.amount, r.decided_at::date
      from app.returns r where r.org_id = p_org and r.status = 'approved'
        and exists (select 1 from app.return_lines rl where rl.return_id = r.id and rl.qty - rl.qty_good - rl.qty_scrap > 0)
    union all   -- 客户说收到的不对，还没处理
    select 'disc_open', d.customer_id, x.deal_id, null, x.amount, x.reported_at::date
      from app.receipt_discrepancies x join app.deals d on d.id = x.deal_id where x.org_id = p_org and x.status = 'open'
    union all   -- 货出了超过 N 天，还没跟客户确认数量（没签收的不能对账）
    select 'unsigned', d.customer_id, s.deal_id, s.out_no, s.amount, s.shipped_at::date
      from app.shipments s join app.deals d on d.id = s.deal_id
      where s.org_id = p_org and s.voided_at is null and s.customer_received_at is null and s.shipped_at < now() - make_interval(days => v_uns) and d.kind in ('normal', 'fob')
    union all   -- 收了钱超过 N 天还没确认到账
    select 'receipt_unverified', r.customer_id, null::uuid, r.rcv_no, r.converted, r.received_on
      from app.receipts r where r.org_id = p_org and r.voided_at is null and r.verify_status = 'pending' and r.received_on < current_date - v_unv
    union all   -- 客户多付 / 预付的钱挂着没用掉（要么抵下一单，要么退给客户）
    select 'prepaid', o.customer_id, null::uuid, null, sum(o.unallocated), min(o.received_on)
      from app.v_receipt_open o where o.org_id = p_org and o.unallocated > 0 and o.account_currency = 'XOF' group by o.customer_id
    union all   -- 现结客户（没设账期）过夜没结清：只要有，就是红的、紧急
    select 'cash_overdue', t.customer_id, null::uuid, null, sum(t.due), min(t.first_shipped_at)::date
      from app.v_deal_due t join app.customers c on c.id = t.customer_id
      where t.org_id = p_org and t.due > 0 and t.first_shipped_at::date < current_date and app.is_cash_customer(c)
        and coalesce((v_pol->>'cash_overnight')::boolean, true) group by t.customer_id
    union all   -- 有欠款，但这个月还没发过对账
    select 'no_statement', b.customer_id, null::uuid, null, b.balance,
      coalesce((select max(st.as_of) from app.ar_statements st where st.customer_id = b.customer_id),
               (select min(t.first_shipped_at)::date from app.v_deal_due t where t.customer_id = b.customer_id and t.due > 0))
      from app.v_customer_balance b where b.org_id = p_org and b.currency = 'XOF' and b.balance > 0
        and not exists (select 1 from app.ar_statements st where st.customer_id = b.customer_id and st.as_of >= date_trunc('month', current_date)::date)
  )
  select x.kind, x.customer_id, c.code, c.name, c.owner_employee_id, coalesce(e.short_name, e.full_name), x.deal_id, d.biz_no, x.ref, x.amount, x.since,
    greatest(0, current_date - coalesce(x.since, current_date))::int
  from x join app.customers c on c.id = x.customer_id left join app.employees e on e.id = c.owner_employee_id left join app.deals d on d.id = x.deal_id
  order by (x.kind = 'cash_overdue') desc, 12 desc, x.amount desc nulls last;
end $$;

create or replace function app.decision_mode(p_org uuid, p_kind text) returns jsonb language sql stable security definer set search_path = app, public as $$
  select coalesce((select value->p_kind from app.org_settings where org_id = p_org and key = 'approval_modes'), '{"mode":"notify"}'::jsonb);
$$;

create or replace function app.trg_ship_bins() returns trigger language plpgsql security definer set search_path = app, public as $$
declare v_org uuid; v_kind app.wh_kind; v_prod uuid; left_ int; r record; take int; m record; g text; v_pick text; v_cat uuid; v_brand text;
begin
  if new.reason <> 'ship' or new.qty >= 0 then return new; end if;
  select w.org_id, w.kind, s.product_id into v_org, v_kind, v_prod from app.stock_items s join app.warehouses w on w.id = s.warehouse_id where s.id = new.stock_item_id;
  if v_kind <> 'local' then return new; end if;
  select x.category_id, app.prod_brand(x) into v_cat, v_brand from app.products x where x.id = v_prod;
  if new.ref_id is not null then
    select l.pick_bin into v_pick from app.shipments x join app.deal_lines l on l.deal_id = x.deal_id where x.id = new.ref_id and l.product_id = v_prod and l.pick_bin is not null limit 1;
  end if;
  left_ := -new.qty;
  for r in select i.bin_id, i.qty from app.bin_items i join app.bins b on b.id = i.bin_id where b.org_id = v_org and i.product_id = v_prod and i.qty > 0
           order by (b.code = v_pick) desc, i.qty, b.code loop
    exit when left_ <= 0;
    take := least(r.qty, left_);
    perform app.bin_change(r.bin_id, v_prod, -take, 'ship', new.ref_id, null);
    left_ := left_ - take;
  end loop;
  perform app.bin_sync_default(v_org, v_prod);
  left_ := -new.qty;
  for m in select * from app.stock_pool where org_id = v_org and product_id = v_prod and side = '-' and qty_left > 0 order by created_at for update loop
    exit when left_ <= 0;
    g := m.grp;
    -- 0114：池子是全公司一个。先用同一种货（编码甄别里定的同货）→ 同品牌同种类 → 别的品牌同种类 → 别的种类
    for r in select sp.* from app.stock_pool sp join app.products kp on kp.id = sp.product_id
             where sp.org_id = v_org and sp.side = '+' and sp.qty_left > 0
             order by (sp.grp = g) desc, (kp.category_id = v_cat and app.prod_brand(kp) = v_brand) desc, (kp.category_id = v_cat) desc, sp.created_at for update of sp loop
      exit when left_ <= 0 or m.qty_left <= 0;
      take := least(left_, m.qty_left, r.qty_left);
      update app.stock_pool set qty_left = qty_left - take where id = r.id;
      update app.stock_pool set qty_left = qty_left - take where id = m.id;
      m.qty_left := m.qty_left - take;
      insert into app.pool_uses (org_id, move_id, ship_product, kd_product, qty) values (v_org, new.id, v_prod, r.product_id, take);
      left_ := left_ - take;
    end loop;
  end loop;
  return new;
end $$;

create or replace function app.count_preview(p_count uuid)
returns table (product_id uuid, grp text, sys_qty int, actual_qty int, diff int, pool_plus int, pool_minus int, loss int, gain int)
language plpgsql stable security definer set search_path = app, public as $$
#variable_conflict use_column
declare v_org uuid;
begin
  select org_id into v_org from app.counts where id = p_count;
  if v_org is null or not app.is_member(v_org) then raise exception 'PERMISSION_DENIED'; end if;
  return query
  with sys as (select s.product_id, sum(s.qty_on_hand)::int q from app.stock_items s join app.warehouses w on w.id = s.warehouse_id where w.org_id = v_org and w.kind = 'local' group by s.product_id),
  act as (select l.product_id, sum(l.qty)::int q from app.count_lines l where l.count_id = p_count group by l.product_id),
  base as (select coalesce(s.product_id, a.product_id) pid, coalesce(s.q, 0) sq, coalesce(a.q, 0) aq from sys s full join act a on a.product_id = s.product_id where coalesce(s.q, 0) <> 0 or coalesce(a.q, 0) <> 0),
  d as (select pid, app.prod_group(pid) g, sq, aq, sq - aq dd from base),
  gm as (select g, least(sum(greatest(dd, 0)), sum(greatest(-dd, 0))) m from d group by g),
  r as (select d.*, gm.m,
      coalesce(sum(greatest(d.dd, 0)) over (partition by d.g order by greatest(d.dd, 0) desc, d.pid rows between unbounded preceding and 1 preceding), 0) cp,
      coalesce(sum(greatest(-d.dd, 0)) over (partition by d.g order by greatest(-d.dd, 0) desc, d.pid rows between unbounded preceding and 1 preceding), 0) cn
    from d join gm on gm.g = d.g),
  -- 第一轮：同一种货里一多一少先对上（原来就有）
  r1 as (select pid, g, sq, aq, dd,
      least(greatest(dd, 0), greatest(m - cp, 0)) pp, least(greatest(-dd, 0), greatest(m - cn, 0)) pm,
      greatest(dd, 0) - least(greatest(dd, 0), greatest(m - cp, 0)) ls, greatest(-dd, 0) - least(greatest(-dd, 0), greatest(m - cn, 0)) gn from r),
  -- 第二轮（0114）：剩下的「系统有、实物没有」和「实物有、系统没有」全公司放一个池子再对一次，对得上的进池，对不上的才算盘亏 / 盘盈
  tt as (select least(coalesce(sum(ls), 0), coalesce(sum(gn), 0)) m2 from r1),
  r2 as (select r1.*, tt.m2,
      coalesce(sum(ls) over (order by ls desc, pid rows between unbounded preceding and 1 preceding), 0) c1,
      coalesce(sum(gn) over (order by gn desc, pid rows between unbounded preceding and 1 preceding), 0) c2 from r1, tt)
  select pid, g, sq, aq, dd,
    (pp + least(ls, greatest(m2 - c1, 0)))::int, (pm + least(gn, greatest(m2 - c2, 0)))::int,
    (ls - least(ls, greatest(m2 - c1, 0)))::int, (gn - least(gn, greatest(m2 - c2, 0)))::int
  from r2 order by g, pid;
end $$;
