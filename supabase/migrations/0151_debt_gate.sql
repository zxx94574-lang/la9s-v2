-- 0151（待改 593，Frank 12-07 22:29 / 22:38 / 23:18）：欠款按规矩自动拦，例外才找中方
--   以前：客户超账期 / 超额度 / 有欠款不出货 → 报价进「等中方审批」，每张都等人批。
--   现在（debt_gate.mode = 'block'，默认）：这三样不再进审批；报价这一步系统直接拦住不让往下走（不让仓库白找货），
--     客户付清自动放开；客户坚持要 → 员工「申请放行」，中方批了只放这一张。出库时那道闸照旧再查一遍。
--   'approve' = 老做法（进审批）；'remind' = 报价这步只提醒不拦（出库闸照旧）。
--   客户付人民币给国内、钱还在路上：申请里选这个原因 + 截图，中方批时填汇率 → 记一笔「国内代收 · 在路上」（app.cn_collects），
--     出货的闸当它已付；总账不动，中方 / 财务点「到了」才变成正式收款（不进本地账户，和 FOB 国内直付一个做法）。
-- 没动：没编码的型号、申请特价、新客户没定档位 —— 这些要定价，还是中方批。销售员名下欠款那道闸（rep_debt）也没动。

alter table app.deals add column if not exists credit_release_kind text;   -- 'rmb' = 国内代收人民币在路上（连现金客户隔夜那条也放）

create table if not exists app.debt_releases (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.orgs(id),
  deal_id uuid not null references app.deals(id),
  customer_id uuid not null references app.customers(id),
  kind text not null default 'other',            -- rmb / other
  reason text not null,
  promise_on date, promise_amount numeric,
  cny_amount numeric, proof text,
  hold jsonb,                                    -- 申请那一刻系统拦的原因和数（留痕）
  status text not null default 'pending',        -- pending / approved / rejected
  requested_by uuid, requested_at timestamptz not null default now(),
  decided_by uuid, decided_at timestamptz, decide_note text, seen_at timestamptz);
create index if not exists debt_releases_deal on app.debt_releases (deal_id, requested_at desc);
alter table app.debt_releases enable row level security;
drop policy if exists read_own on app.debt_releases;
create policy read_own on app.debt_releases for select using (app.is_member(org_id) and app.sees_deal_id(deal_id));

create table if not exists app.cn_collects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.orgs(id),
  customer_id uuid not null references app.customers(id),
  deal_id uuid references app.deals(id),
  release_id uuid references app.debt_releases(id),
  cny numeric not null check (cny > 0),
  rate numeric not null check (rate > 0),        -- 1 人民币 = 多少 XOF（批的时候锁定）
  xof numeric not null,
  proof text, note text,
  status text not null default 'transit',        -- transit 在路上 / arrived 到了 / void 作废
  created_by uuid, created_at timestamptz not null default now(),
  arrived_cny numeric, arrived_on date, arrived_by uuid, arrived_at timestamptz, receipt_id uuid references app.receipts(id),
  void_note text);
create index if not exists cn_collects_cust on app.cn_collects (customer_id, status);
alter table app.cn_collects enable row level security;
drop policy if exists read_own on app.cn_collects;
create policy read_own on app.cn_collects for select using (app.is_member(org_id) and app.sees_cust_money(org_id, customer_id));

create or replace function app.debt_gate_mode(p_org uuid) returns text
language sql stable security definer set search_path = app, public as $$
  select coalesce((select nullif(value->>'mode', '') from app.org_settings where org_id = p_org and key = 'debt_gate'), 'block')
$$;

-- 这张单现在被欠款规矩拦着吗。codes 空 = 没拦
create or replace function app.debt_hold(p_deal uuid) returns jsonb
language plpgsql stable security definer set search_path = app, public as $$
declare d app.deals; c app.customers; cr app.v_customer_credit; v_other numeric; v_transit numeric; v_cov boolean; v_rel boolean; v_rmb boolean;
  codes text[] := '{}'; v_no text; v_at timestamptz; v_due numeric;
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
  return jsonb_build_object('codes', to_jsonb(codes), 'other', v_other, 'oldest', cr.oldest_days, 'days', c.credit_days, 'limit', c.credit_limit,
    'transit', v_transit, 'covered', v_cov, 'cash_no', v_no, 'cash_due', v_due, 'cash_at', v_at);
end $$;

create or replace function app.debt_hold_text(h jsonb, p_name text) returns text language sql immutable as $$
  select p_name || ' ' || array_to_string(array_remove(array[
    case when h->'codes' ? 'cash' then '是现金客户，' || coalesce(to_char((h->>'cash_at')::timestamptz, 'MM-DD'), '') || ' 出的 ' || coalesce(h->>'cash_no', '') || ' 还差 ' || to_char(coalesce((h->>'cash_due')::numeric, 0), 'FM999,999,999,990') || ' 没结清' end,
    case when h->'codes' ? 'over_days' then '最老的欠款已经 ' || coalesce(h->>'oldest', '?') || ' 天，超过账期 ' || coalesce(h->>'days', '?') || ' 天' end,
    case when h->'codes' ? 'over_limit' then '欠款超过上限 ' || to_char(coalesce((h->>'limit')::numeric, 0), 'FM999,999,999,990') end,
    case when h->'codes' ? 'block_on_debt' then '是「有欠款不出货」客户，还欠 ' || to_char(coalesce((h->>'other')::numeric, 0), 'FM999,999,999,990') end], null), '；')
$$;

-- 报价 → 往下走（确认 / 找货）这一下：被拦着就不让走。所有入口都经过这里（按状态变化拦，不逐个函数改）
create or replace function app.trg_debt_hold() returns trigger language plpgsql security definer set search_path = app, public as $$
declare h jsonb; v_name text;
begin
  if old.status::text <> 'quoted' or new.status::text in ('quoted', 'cancelled') or new.kind <> 'normal' then return new; end if;
  if app.debt_gate_mode(new.org_id) <> 'block' then return new; end if;
  h := app.debt_hold(new.id);
  if jsonb_array_length(h->'codes') = 0 then return new; end if;
  select name into v_name from app.customers where id = new.customer_id;
  raise exception 'CREDIT_BLOCK: %。这张单先不能往下走：先收款（收清自动放开），客户坚持要就在订单上点「申请放行」等中方批', app.debt_hold_text(h, v_name);
end $$;
create or replace trigger debt_hold before update of status on app.deals for each row execute function app.trg_debt_hold();

-- 审批原因：欠款那三样只有老做法（approve）才进审批
create or replace function app.approval_reasons(p_deal uuid)
returns text[] language sql stable security definer set search_path = app, public as $$
  select array_remove(array[
    case when c.status <> 'active' or c.tier is null then '新客户（还没定档位）' end,
    case when m.mode = 'approve' and cr.over_limit then '超欠款上限' end,
    case when m.mode = 'approve' and cr.over_days then '超账期' end,
    case when m.mode = 'approve' and c.block_on_debt and app.debt_other_than(d.id) > 0 then '有欠款不出货客户（还欠 ' || to_char(app.debt_other_than(d.id), 'FM999,999,999,990') || ' XOF）' end,
    case when exists (select 1 from app.deal_lines l where l.deal_id = d.id and l.product_id is null) then '有没编码的型号' end,
    case when exists (select 1 from app.deal_lines l where l.deal_id = d.id and l.requested_price is not null) then '申请特价' end
  ], null)
  from app.deals d join app.customers c on c.id = d.customer_id
  left join app.v_customer_credit cr on cr.customer_id = c.id
  cross join lateral (select app.debt_gate_mode(d.org_id) as mode) m
  where d.id = p_deal
$$;

-- 出库那道闸（0114 原样）+ 两句：人民币在路上批过的 / 在路上的钱够抵欠款的，当已付
create or replace function app.trg_ship_credit_gate() returns trigger language plpgsql security definer set search_path = app, public as $$
declare d app.deals; c app.customers; cr app.v_customer_credit; v_rest numeric; v_due numeric; v_at timestamptz; v_no text; v_transit numeric; v_cov boolean;
begin
  select * into d from app.deals where id = new.deal_id;
  if d.kind <> 'normal' then return new; end if;
  if not coalesce((select (value->>'on')::boolean from app.org_settings where org_id = d.org_id and key = 'credit_gate'), true) then return new; end if;
  select * into c from app.customers where id = d.customer_id;
  select coalesce(sum(x.xof), 0) into v_transit from app.cn_collects x where x.customer_id = d.customer_id and x.status = 'transit';
  v_cov := (d.credit_released_at is not null and d.credit_release_kind = 'rmb')
        or (v_transit > 0 and v_transit >= greatest(coalesce(app.debt_other_than(d.id), 0), 0));
  if v_cov then return new; end if;
  if app.is_cash_customer(c) and coalesce((select (value->>'cash_overnight')::boolean from app.org_settings where org_id = d.org_id and key = 'ar_policy'), true) then
    select t.due, t.first_shipped_at, x.biz_no into v_due, v_at, v_no from app.v_deal_due t join app.deals x on x.id = t.deal_id
      where t.customer_id = d.customer_id and t.due > 0 and t.first_shipped_at::date < current_date order by t.first_shipped_at limit 1;
    if v_no is not null then
      raise exception 'CREDIT_BLOCK: % 是现金客户（没设账期），% 出的 % 还差 % 没结清。现金客户必须当天结清，过夜没结清就不能再出货——先把钱收清。这条不能放行；确实要给账期，请中方先在客户档案里设账期',
        c.name, to_char(v_at, 'MM-DD'), v_no, to_char(v_due, 'FM999,999,999,990');
    end if;
  end if;
  if d.credit_released_at is not null then return new; end if;
  if c.has_agreement then return new; end if;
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

-- 订单页那条黄条要的全部：拦没拦、为什么、申请到哪一步
create or replace function app.debt_gate_state(p_deal uuid) returns jsonb
language plpgsql stable security definer set search_path = app, public as $$
declare d app.deals; h jsonb; r app.debt_releases; v_name text;
begin
  select * into d from app.deals where id = p_deal;
  if d.id is null or not app.sees_deal_id(p_deal) then raise exception 'NOT_FOUND: 订单不存在'; end if;
  h := app.debt_hold(p_deal);
  select name into v_name from app.customers where id = d.customer_id;
  select * into r from app.debt_releases where deal_id = p_deal order by requested_at desc limit 1;
  return jsonb_build_object('mode', app.debt_gate_mode(d.org_id), 'hold', h, 'held', jsonb_array_length(h->'codes') > 0,
    'text', case when jsonb_array_length(h->'codes') > 0 then app.debt_hold_text(h, v_name) end,
    'released', case when d.credit_released_at is not null then jsonb_build_object('at', d.credit_released_at, 'note', d.credit_release_note, 'kind', d.credit_release_kind,
      'by', (select coalesce(e.short_name, e.full_name) from app.members m join app.employees e on e.id = m.employee_id where m.user_id = d.credit_released_by and m.org_id = d.org_id limit 1)) end,
    'req', case when r.id is not null then jsonb_build_object('id', r.id, 'status', r.status, 'kind', r.kind, 'reason', r.reason, 'promise_on', r.promise_on, 'promise_amount', r.promise_amount,
      'cny', r.cny_amount, 'has_proof', r.proof is not null, 'at', r.requested_at, 'decide_note', r.decide_note, 'mine', r.requested_by = app.uid()) end);
end $$;

create or replace function app.debt_release_request(p_deal uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = app, public as $$
declare d app.deals; h jsonb; v_id uuid; v_kind text := coalesce(nullif(p->>'kind', ''), 'other'); v_reason text := nullif(trim(coalesce(p->>'reason', '')), '');
  v_cny numeric := nullif(p->>'cny', '')::numeric;
begin
  select * into d from app.deals where id = p_deal;
  if d.id is null or not app.is_member(d.org_id) or not coalesce(app.sees_deal_id(p_deal), false) then raise exception 'NOT_FOUND: 订单不存在'; end if;
  if d.status::text in ('shipped', 'cancelled') then raise exception 'BAD_STATE: 这张单已经结束了'; end if;
  h := app.debt_hold(p_deal);
  if jsonb_array_length(h->'codes') = 0 then raise exception 'BAD_STATE: 这张单现在没被欠款拦着，不用申请'; end if;
  if exists (select 1 from app.debt_releases where deal_id = p_deal and status = 'pending') then raise exception 'BAD_STATE: 已经申请过了，等中方批'; end if;
  if v_reason is null then raise exception 'VALIDATION: 选一个原因'; end if;
  if v_kind not in ('rmb', 'other') then raise exception 'VALIDATION: 不认识的类型'; end if;
  if v_kind = 'rmb' and (coalesce(v_cny, 0) <= 0 or coalesce(p->>'proof', '') = '') then raise exception 'VALIDATION: 客户付了人民币：填付了多少人民币，并传转账截图'; end if;
  if v_kind <> 'rmb' and h->'codes' ? 'cash' then
    raise exception 'VALIDATION: 现金客户隔夜没结清，这条规矩不能放行（只有「客户已付人民币给国内」可以申请）；确实要给账期，请中方在客户档案里设账期';
  end if;
  insert into app.debt_releases (org_id, deal_id, customer_id, kind, reason, promise_on, promise_amount, cny_amount, proof, hold, requested_by)
  values (d.org_id, p_deal, d.customer_id, v_kind, v_reason, nullif(p->>'promise_on', '')::date, nullif(p->>'promise_amount', '')::numeric, v_cny, nullif(p->>'proof', ''), h, app.uid())
  returning id into v_id;
  perform app.deal_event(p_deal, 'debt_release_requested', jsonb_build_object('kind', v_kind, 'reason', v_reason, 'cny', v_cny));
  return v_id;
end $$;

create or replace function app.debt_release_decide(p_id uuid, p_ok boolean, p_note text default null, p_rate numeric default null) returns void
language plpgsql security definer set search_path = app, public as $$
declare r app.debt_releases; v_note text;
begin
  select * into r from app.debt_releases where id = p_id for update;
  if r.id is null then raise exception 'NOT_FOUND: 申请不存在'; end if;
  perform app.require_role(r.org_id, 'admin');
  if r.status <> 'pending' then raise exception 'BAD_STATE: 这条已经处理过了'; end if;
  if not p_ok then
    if coalesce(trim(p_note), '') = '' then raise exception 'VALIDATION: 不批要写一句原因（员工要拿去跟客户说）'; end if;
    update app.debt_releases set status = 'rejected', decided_by = app.uid(), decided_at = now(), decide_note = trim(p_note), seen_at = null where id = p_id;
    perform app.deal_event(r.deal_id, 'debt_release_rejected', jsonb_build_object('note', p_note));
    return;
  end if;
  if r.kind = 'rmb' then
    if coalesce(p_rate, 0) <= 0 then raise exception 'VALIDATION: 人民币在路上：填汇率（1 人民币 = 多少 XOF），到账时按这个数冲客户的欠款'; end if;
    insert into app.cn_collects (org_id, customer_id, deal_id, release_id, cny, rate, xof, proof, note, created_by)
    values (r.org_id, r.customer_id, r.deal_id, r.id, r.cny_amount, p_rate, round(r.cny_amount * p_rate), r.proof, r.reason, app.uid());
  end if;
  v_note := r.reason || coalesce(' · ' || nullif(trim(p_note), ''), '');
  update app.deals set credit_released_at = now(), credit_released_by = app.uid(), credit_release_note = v_note, credit_release_kind = r.kind,
    debt_released_at = now(), debt_released_by = app.uid(), debt_release_note = v_note where id = r.deal_id;
  update app.debt_releases set status = 'approved', decided_by = app.uid(), decided_at = now(), decide_note = nullif(trim(p_note), ''), seen_at = null where id = p_id;
  perform app.deal_event(r.deal_id, 'debt_release_approved', jsonb_build_object('kind', r.kind, 'reason', r.reason, 'note', p_note, 'rate', p_rate));
end $$;

create or replace function app.debt_release_seen(p_id uuid) returns void
language sql security definer set search_path = app, public as $$
  update app.debt_releases set seen_at = now() where id = p_id and requested_by = app.uid() and status <> 'pending' and app.is_member(org_id)
$$;

-- 提醒：中方看到等批的；申请的人看到批了 / 没批（点「知道了」才消）；中方 / 财务看到人民币在路上超过 N 天还没到的
create or replace function app.debt_release_notes(p_org uuid)
returns table (kind text, id uuid, deal_id uuid, biz_no text, customer_id uuid, customer_name text, reason text, rkind text, status text, cny numeric, at timestamptz, note text, hold_text text, days int)
language sql stable security definer set search_path = app, public as $$
  select 'approve'::text, r.id, r.deal_id, d.biz_no, r.customer_id, c.name, r.reason, r.kind, r.status, r.cny_amount, r.requested_at, null::text, app.debt_hold_text(r.hold, c.name), null::int
  from app.debt_releases r join app.deals d on d.id = r.deal_id join app.customers c on c.id = r.customer_id
  where r.org_id = p_org and r.status = 'pending' and app.has_role(p_org, array['admin']::app.role_name[])
  union all
  select 'result', r.id, r.deal_id, d.biz_no, r.customer_id, c.name, r.reason, r.kind, r.status, r.cny_amount, r.decided_at, r.decide_note, null, null
  from app.debt_releases r join app.deals d on d.id = r.deal_id join app.customers c on c.id = r.customer_id
  where r.org_id = p_org and r.status <> 'pending' and r.seen_at is null and r.requested_by = app.uid() and app.is_member(p_org)
  union all
  select 'transit_late', x.id, x.deal_id, d.biz_no, x.customer_id, c.name, x.note, 'rmb', x.status, x.cny, x.created_at, null, null, (current_date - x.created_at::date)::int
  from app.cn_collects x join app.customers c on c.id = x.customer_id left join app.deals d on d.id = x.deal_id
  where x.org_id = p_org and x.status = 'transit' and app.has_role(p_org, array['admin', 'finance']::app.role_name[])
    and current_date - x.created_at::date >= coalesce((select nullif(value->>'transit_days', '')::int from app.org_settings where org_id = p_org and key = 'debt_gate'), 5)
$$;

create or replace function app.cn_collect_list(p_org uuid)
returns table (id uuid, customer_id uuid, customer_name text, deal_id uuid, biz_no text, cny numeric, rate numeric, xof numeric, status text, note text, created_at timestamptz, days int, arrived_cny numeric, arrived_on date, has_proof boolean)
language sql stable security definer set search_path = app, public as $$
  select x.id, x.customer_id, c.name, x.deal_id, d.biz_no, x.cny, x.rate, x.xof, x.status, x.note, x.created_at, (current_date - x.created_at::date)::int, x.arrived_cny, x.arrived_on, x.proof is not null
  from app.cn_collects x join app.customers c on c.id = x.customer_id left join app.deals d on d.id = x.deal_id
  where x.org_id = p_org and app.has_role_txt(p_org, array['admin', 'finance', 'cn_finance']) and (x.status = 'transit' or x.created_at > now() - interval '60 days')
  order by (x.status = 'transit') desc, x.created_at desc
$$;

-- 到了：变成正式收款（人民币，按批的时候锁定的汇率折成 XOF 冲这位客户最老的欠款；不进本地账户）
create or replace function app.cn_collect_arrive(p_id uuid, p_cny numeric, p_on date, p_proof text default null) returns uuid
language plpgsql security definer set search_path = app, public as $$
declare x app.cn_collects; v_rcv uuid;
begin
  select * into x from app.cn_collects where id = p_id for update;
  if x.id is null then raise exception 'NOT_FOUND: 这笔不存在'; end if;
  perform app.require_role(x.org_id, 'finance');
  if x.status <> 'transit' then raise exception 'BAD_STATE: 这笔已经处理过了'; end if;
  if coalesce(p_cny, 0) <= 0 then raise exception 'VALIDATION: 填实际到了多少人民币'; end if;
  v_rcv := app.record_receipt(x.org_id, x.customer_id, coalesce(p_on, current_date), p_cny, 'CNY', 'other'::app.pay_method, 'XOF', x.rate, 'oldest', '[]'::jsonb,
    coalesce(nullif(p_proof, ''), x.proof), '国内代收人民币（到账）' || coalesce(' · ' || x.note, ''));
  update app.cn_collects set status = 'arrived', arrived_cny = p_cny, arrived_on = coalesce(p_on, current_date), arrived_by = app.uid(), arrived_at = now(), receipt_id = v_rcv where id = p_id;
  perform app.audit(x.org_id, 'cn_collect_arrived', 'cn_collects', p_id, jsonb_build_object('cny', p_cny, 'expected', x.cny, 'rate', x.rate, 'receipt', v_rcv));
  return v_rcv;
end $$;

create or replace function app.cn_collect_void(p_id uuid, p_note text) returns void
language plpgsql security definer set search_path = app, public as $$
declare x app.cn_collects;
begin
  select * into x from app.cn_collects where id = p_id for update;
  if x.id is null then raise exception 'NOT_FOUND: 这笔不存在'; end if;
  perform app.require_role(x.org_id, 'admin');
  if x.status <> 'transit' then raise exception 'BAD_STATE: 这笔已经处理过了'; end if;
  if coalesce(trim(p_note), '') = '' then raise exception 'VALIDATION: 作废要写原因（钱没到 / 登记错了）'; end if;
  update app.cn_collects set status = 'void', void_note = trim(p_note) where id = p_id;
  perform app.audit(x.org_id, 'cn_collect_void', 'cn_collects', p_id, jsonb_build_object('cny', x.cny, 'note', p_note));
end $$;

revoke execute on function app.debt_gate_mode(uuid), app.debt_hold(uuid), app.debt_hold_text(jsonb, text), app.trg_debt_hold(), app.debt_gate_state(uuid),
  app.debt_release_request(uuid, jsonb), app.debt_release_decide(uuid, boolean, text, numeric), app.debt_release_seen(uuid), app.debt_release_notes(uuid),
  app.cn_collect_list(uuid), app.cn_collect_arrive(uuid, numeric, date, text), app.cn_collect_void(uuid, text) from public;
do $$ begin if exists (select 1 from pg_roles where rolname = 'authenticated') then
  grant select on app.debt_releases, app.cn_collects to authenticated;
  grant execute on function app.debt_gate_mode(uuid), app.debt_hold_text(jsonb, text), app.debt_gate_state(uuid),
    app.debt_release_request(uuid, jsonb), app.debt_release_decide(uuid, boolean, text, numeric), app.debt_release_seen(uuid), app.debt_release_notes(uuid),
    app.cn_collect_list(uuid), app.cn_collect_arrive(uuid, numeric, date, text), app.cn_collect_void(uuid, text) to authenticated;
end if; end $$;
