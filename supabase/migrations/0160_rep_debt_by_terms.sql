-- 0160（12-10 Frank「按你的建议先改」）：销售员名下欠款那道闸，只算「按客户自己的规矩已经超期」的欠款
--   以前：销售员名下任何客户有隔天没收回的欠款 → 他名下所有客户都拦，不管那位客户有没有账期。
--         结果：给客户设了 30 天账期也没用，货出去第二天，这个销售员名下所有客户就全停了。
--   现在：现金客户（没设账期也没设上限）= 隔夜没结清才算；设了账期的 = 超过账期天数才算；设了上限的 = 欠款超过上限才算；
--         有协议的大客户（只提醒）不算。没归属销售员的客户照旧不受这道闸影响。
create or replace function app.rep_overdue(p_owner uuid, p_except uuid default null)
returns table (customer_id uuid, customer_name text, deal_id uuid, biz_no text, due numeric, currency text, shipped_on date)
language sql stable security definer set search_path = app, public as $$
  select c.id, c.name, t.deal_id, d.biz_no, t.due, t.currency, t.first_shipped_at::date
  from app.customers c join app.v_deal_due t on t.customer_id = c.id join app.deals d on d.id = t.deal_id
  where p_owner is not null and c.owner_employee_id = p_owner
    and t.due > 0 and t.status <> 'cancelled' and t.first_shipped_at::date < current_date
    and (p_except is null or t.deal_id <> p_except)
    and not coalesce(c.has_agreement, false)
    and (app.is_cash_customer(c)
      or (coalesce(c.credit_days, 0) > 0 and current_date - t.first_shipped_at::date > c.credit_days)
      or (c.credit_limit is not null and coalesce((select cr.over_limit from app.v_customer_credit cr where cr.customer_id = c.id), false)))
  order by t.first_shipped_at
$$;

create or replace function app.rep_debt(p_owner uuid)
returns table (customer_id uuid, customer_name text, deal_id uuid, biz_no text, due numeric, currency text, shipped_on date)
language sql stable security definer set search_path = app, public as $$
  select r.* from app.rep_overdue(p_owner) r
  where exists (select 1 from app.employees e where e.id = p_owner and app.is_member(e.org_id))
$$;

create or replace function app.trg_ship_rep_block() returns trigger language plpgsql security definer set search_path = app, public as $$
declare d app.deals; c app.customers; v_n int; v_who text; v_names text;
begin
  select * into d from app.deals where id = new.deal_id;
  if d.kind <> 'normal' or d.debt_released_at is not null or not app.rep_block_on(d.org_id) then return new; end if;
  select * into c from app.customers where id = d.customer_id;
  if c.owner_employee_id is null then return new; end if;
  select count(distinct r.customer_id), string_agg(distinct r.customer_name, '、') into v_n, v_names from app.rep_overdue(c.owner_employee_id) r;
  if coalesce(v_n, 0) = 0 then return new; end if;
  select coalesce(short_name, full_name) into v_who from app.employees where id = c.owner_employee_id;
  raise exception 'REP_DEBT: 销售员 % 名下还有 % 个客户的货款没收回（%），他名下的客户暂不出货。钱收到并登记后自动放开；客户说已经付了 → 点「申诉」让中方核对；中方也可以对这张单放行。', coalesce(v_who, ''), v_n, left(v_names, 80);
end $$;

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
  -- 销售员名下欠款：只认 debt_released_at；0160 起只算按客户自己的规矩已经超期的
  if d.debt_released_at is null and c.owner_employee_id is not null and app.rep_block_on(d.org_id) then
    select count(distinct r.customer_id), string_agg(distinct r.customer_name, '、'), sum(r.due) into v_rn, v_rnames, v_rdue
    from app.rep_overdue(c.owner_employee_id, d.id) r;
    if coalesce(v_rn, 0) > 0 then
      codes := array_append(codes, 'rep');
      select coalesce(short_name, full_name) into v_rwho from app.employees where id = c.owner_employee_id;
    end if;
  end if;
  return jsonb_build_object('codes', to_jsonb(codes), 'other', v_other, 'oldest', cr.oldest_days, 'days', c.credit_days, 'limit', c.credit_limit,
    'transit', v_transit, 'covered', v_cov, 'cash_no', v_no, 'cash_due', v_due, 'cash_at', v_at,
    'rep_who', v_rwho, 'rep_n', v_rn, 'rep_names', left(v_rnames, 80), 'rep_due', v_rdue);
end $$;

revoke all on function app.rep_overdue(uuid, uuid) from public;
