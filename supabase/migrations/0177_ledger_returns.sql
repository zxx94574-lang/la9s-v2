-- 0177 凡是钱动了就要有流水 + 退货整条走完（Frank 12-22 23:25）
-- 一、流水：发工资写流水；认领的到账带上分类；确认到账必须有账户；FOB 收款能作废；「钱动了没流水」清单 cash_gaps
-- 二、退货：确认后多付的钱怎么处理（抵下一单 / 退钱）；不认的货要还给客户；确认错了能撤回；上线前（金蝶）卖的货也能退
-- 只加不删：没有一行旧数据被改写。

-- ───────────────────────── 一、流水 ─────────────────────────
create or replace function app.post_rule_defaults() returns jsonb language sql immutable as $$
  select '{
    "arr_intl":     {"label": "到货 · 国际物流费", "biz": "备件", "flow": "采购支出", "category": "国际物流费"},
    "arr_local":    {"label": "到货 · 本地物流费（提货车）", "biz": "备件", "flow": "采购支出", "category": "本地物流费"},
    "arr_handling": {"label": "到货 · 搬运 / 帮忙费", "biz": "备件", "flow": "采购支出", "category": "本地物流费"},
    "fob_advance":  {"label": "FOB 代垫运费（向客户收回）", "biz": "备件", "flow": "代垫运费", "category": null},
    "ship_freight": {"label": "发货运费（我们出）", "biz": "备件", "flow": "运营费用", "category": "本地物流费"},
    "payroll":      {"label": "发工资", "biz": "备件", "flow": "运营费用", "category": "人工成本"},
    "return_refund": {"label": "退货退款给客户", "biz": "备件", "flow": "收客户货款", "category": "退款"}
  }'::jsonb $$;

alter table app.payroll_months add column if not exists move_ids uuid[];

-- 工资从哪几个账户付的：p_pays = [{account_id, amount, proof?, note?}] 新记一笔；或 [{move_id}] = 流水里已经记过，勾上就行。加起来必须等于实发合计。
create or replace function app.payroll_post(p_org uuid, p_month date, p_pays jsonb)
returns uuid[] language plpgsql security definer set search_path = app, public as $$
declare m date := date_trunc('month', p_month)::date; h app.payroll_months; v_net numeric; v_sum numeric := 0; x jsonb; a app.cash_accounts; mv app.cash_moves; r jsonb; v_ids uuid[] := '{}'; v_id uuid; v_ref text;
begin
  perform app.require_role(p_org, 'admin');
  select * into h from app.payroll_months where org_id = p_org and month = m for update;
  if h.month is null or h.status <> 'paid' then raise exception 'BAD_STATE: 这个月工资还没确认发放'; end if;
  if coalesce(array_length(h.move_ids, 1), 0) > 0 then raise exception 'BAD_STATE: 这个月的工资流水已经记过了'; end if;
  select round(coalesce(sum(net), 0)) into v_net from app.payroll where org_id = p_org and month = m;
  v_ref := 'payroll:' || to_char(m, 'YYYY-MM'); r := app.post_rule(p_org, 'payroll');
  for x in select * from jsonb_array_elements(coalesce(p_pays, '[]'::jsonb)) loop
    if nullif(x->>'move_id', '') is not null then
      select * into mv from app.cash_moves where id = (x->>'move_id')::uuid and org_id = p_org and kind = 'expense' and status = 'approved' for update;
      if mv.id is null then raise exception 'NOT_FOUND: 勾的那笔流水不存在或没生效'; end if;
      if coalesce(mv.ref, '') like '%payroll:%' then raise exception 'BAD_STATE: 这笔流水已经算在别的月份工资里了'; end if;
      select * into a from app.cash_accounts where id = mv.account_id;
      if a.currency <> 'XOF' then raise exception 'VALIDATION: 工资按西法发，% 是 %', a.name, a.currency; end if;
      update app.cash_moves set ref = concat_ws(' · ', nullif(ref, ''), v_ref) where id = mv.id;
      v_ids := v_ids || mv.id; v_sum := v_sum + mv.amount;
    else
      continue when coalesce(nullif(x->>'amount', '')::numeric, 0) = 0;
      if (x->>'amount')::numeric < 0 then raise exception 'VALIDATION: 金额要大于 0'; end if;
      select * into a from app.cash_accounts where id = nullif(x->>'account_id', '')::uuid and org_id = p_org and active;
      if a.id is null then raise exception 'VALIDATION: 选从哪个账户发'; end if;
      if a.currency <> 'XOF' then raise exception 'VALIDATION: 工资按西法发，% 是 %', a.name, a.currency; end if;
      insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status, category, proof, note, created_by, decided_by, decided_at, biz_type, flow_class, ref)
      values (p_org, a.id, 'expense', (x->>'amount')::numeric, coalesce(h.paid_on, current_date), 'approved', r->>'category', nullif(x->>'proof', ''),
        concat_ws(' · ', to_char(m, 'YYYY-MM') || ' 工资', nullif(trim(x->>'note'), '')), app.uid(), app.uid(), now(), r->>'biz', r->>'flow', v_ref) returning id into v_id;
      v_ids := v_ids || v_id; v_sum := v_sum + (x->>'amount')::numeric;
    end if;
  end loop;
  if abs(v_sum - v_net) >= 1 then raise exception 'VALIDATION: 付的钱加起来 % ，实发合计是 % ，差 %', to_char(v_sum, 'FM999,999,999,990'), to_char(v_net, 'FM999,999,999,990'), to_char(v_net - v_sum, 'FM999,999,999,990'); end if;
  update app.payroll_months set move_ids = v_ids where org_id = p_org and month = m;
  perform app.audit(p_org, 'payroll_post', 'payroll_months', null, jsonb_build_object('month', m, 'amount', v_sum, 'moves', to_jsonb(v_ids)));
  return v_ids;
end $$;

create or replace function app.payroll_confirm2(p_org uuid, p_month date, p_paid_on date, p_ack boolean, p_pays jsonb)
returns void language plpgsql security definer set search_path = app, public as $$
begin
  perform app.require_role(p_org, 'admin');
  perform app.payroll_confirm(p_org, p_month, p_paid_on, p_ack);
  perform app.payroll_post(p_org, p_month, p_pays);
end $$;

-- 撤回确认：我们自动记的那几笔一起作废，勾上的老流水放回原样
create or replace function app.payroll_unconfirm(p_org uuid, p_month date, p_reason text)
returns void language plpgsql security definer set search_path = app, public as $$
declare m date := date_trunc('month', p_month)::date; h app.payroll_months; v_ref text := 'payroll:' || to_char(date_trunc('month', p_month), 'YYYY-MM');
begin
  perform app.require_role(p_org, 'admin');
  if coalesce(trim(p_reason),'') = '' then raise exception 'VALIDATION: 要写撤回原因'; end if;
  select * into h from app.payroll_months where org_id = p_org and month = m for update;
  if h.month is null then raise exception 'NOT_FOUND'; end if;
  if h.status <> 'paid' then raise exception 'BAD_STATE: 这个月不是已确认发放'; end if;
  update app.cash_moves set status = 'rejected', decide_note = '工资撤回确认：' || trim(p_reason) where id = any(coalesce(h.move_ids, '{}')) and ref = v_ref;
  update app.cash_moves set ref = nullif(replace(ref, ' · ' || v_ref, ''), '') where id = any(coalesce(h.move_ids, '{}')) and ref <> v_ref;
  update app.payroll_months set status = 'draft', reopen_count = reopen_count + 1, last_confirmed_at = coalesce(paid_on::timestamptz, now()),
    last_reopen_reason = trim(p_reason), last_reopen_at = now(), paid_on = null, paid_by = null, approved_by = null, approved_at = null, move_ids = null
  where org_id = p_org and month = m;
  update app.payroll set status = 'draft', paid_on = null where org_id = p_org and month = m;
  perform app.audit(p_org, 'payroll_unconfirm', 'payroll_months', null, jsonb_build_object('month', m, 'reason', trim(p_reason), 'was_paid_on', h.paid_on));
end $$;

-- 认领到账：分类一起带上（以前认领出来的流水「业务类别 / 收支大类」是空的）
create or replace function app.claim_deposit(p_move uuid, p_customer uuid, p_mode text default 'oldest', p_targets jsonb default '[]',
  p_notice uuid default null, p_account_currency text default null, p_rate numeric default 1)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare m app.cash_moves; a app.cash_accounts; v_rcv uuid; v_method app.pay_method;
begin
  select * into m from app.cash_moves where id = p_move for update;
  perform app.require_role(m.org_id, 'admin');
  if m.kind <> 'deposit' or m.status <> 'unclaimed' then raise exception 'BAD_STATE: 这笔到账已经处理过了'; end if;
  select * into a from app.cash_accounts where id = m.account_id;
  v_method := case a.kind when 'bank' then 'bank' when 'cash' then 'cash' when 'wave' then 'wave' when 'orange' then 'orange' else 'other' end;
  v_rcv := app.record_receipt(m.org_id, p_customer, m.on_date, m.amount, a.currency, v_method, p_account_currency, p_rate, p_mode, p_targets,
    m.proof, concat_ws(' · ', '公户到账认领 ' || a.name, m.payer, m.ref));
  update app.cash_moves set status = 'claimed', customer_id = p_customer, receipt_id = v_rcv, notice_id = p_notice,
    biz_type = coalesce(biz_type, '备件'), flow_class = coalesce(flow_class, '收客户货款'),
    decided_by = app.uid(), decided_at = now() where id = p_move;
  if p_notice is not null then update app.payment_notices set status = 'matched', move_id = p_move where id = p_notice and status = 'open'; end if;
  perform app.audit(m.org_id, 'claim_deposit', 'cash_moves', p_move, jsonb_build_object('customer', p_customer, 'receipt', v_rcv));
  return v_rcv;
end $$;

-- 确认到账：没写收进哪个账户的不能确认（以前会悄悄跳过，钱到了却没有流水）。国内直收的不进本地账户，照旧。
create or replace function app.verify_receipt(p_receipt uuid, p_note text default null)
returns void language plpgsql security definer set search_path = app, public as $$
declare r app.receipts;
begin
  select * into r from app.receipts where id = p_receipt for update;
  if r.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(r.org_id, 'finance');
  if r.voided_at is not null then raise exception 'BAD_STATE: 这笔收款已撤销'; end if;
  if r.verify_status = 'verified' then raise exception 'BAD_STATE: 已经确认到账了'; end if;
  if r.collector_employee_id is not null and r.handed_at is null then raise exception 'BAD_STATE: 员工代收的钱还没交到公司，交了再确认'; end if;
  if r.created_by = app.uid() and not app.has_role(r.org_id, array['admin']::app.role_name[]) then raise exception 'FORBIDDEN: 登记收款的人不能自己确认到账，请中方或另一位财务确认'; end if;
  if r.collector_employee_id is null and r.account_id is null
     and not exists (select 1 from app.cash_moves m where m.receipt_id = r.id and m.kind = 'deposit')
     and not exists (select 1 from app.cn_collects c where c.receipt_id = r.id) then
    raise exception 'VALIDATION: 这笔收款没写收进哪个账户，确认了也没有流水。先选账户，再确认到账';
  end if;
  update app.receipts set verify_status = 'verified', verified_at = now(), verified_by = app.uid(), verify_note = nullif(p_note,'') where id = p_receipt;
  if r.collector_employee_id is null then perform app.receipt_to_account(r, r.account_id); end if;
  perform app.audit(r.org_id, 'verify_receipt', 'receipts', p_receipt, jsonb_build_object('note', p_note));
end $$;

-- 补账户：已经确认到账却没流水的，补上账户 = 同时补流水；还没确认的只记账户
create or replace function app.receipt_set_account(p_receipt uuid, p_account uuid)
returns void language plpgsql security definer set search_path = app, public as $$
declare r app.receipts; a app.cash_accounts;
begin
  select * into r from app.receipts where id = p_receipt for update;
  if r.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(r.org_id, 'admin', 'finance');
  if r.voided_at is not null then raise exception 'BAD_STATE: 这笔收款已撤销'; end if;
  if exists (select 1 from app.cash_moves m where m.receipt_id = r.id and m.kind = 'deposit') then raise exception 'BAD_STATE: 这笔收款已经有流水了，不用补'; end if;
  select * into a from app.cash_accounts where id = p_account and org_id = r.org_id and active;
  if a.id is null then raise exception 'VALIDATION: 选收进哪个账户'; end if;
  if a.currency <> r.currency then raise exception 'VALIDATION: 收的是 %，% 是 % 账户', r.currency, a.name, a.currency; end if;
  update app.receipts set account_id = a.id where id = r.id returning * into r;
  if r.verify_status = 'verified' then perform app.receipt_to_account(r, a.id); end if;
  perform app.audit(r.org_id, 'receipt_set_account', 'receipts', r.id, jsonb_build_object('account', a.name));
end $$;

-- FOB 收款 / 收运费记错了：作废（写原因），流水一起撤，单子的已收跟着减。金蝶录过的不让动。
alter table app.fob_payments add column if not exists voided_at timestamptz, add column if not exists voided_by uuid, add column if not exists void_reason text;
alter table app.fob_fee_pays add column if not exists voided_at timestamptz, add column if not exists voided_by uuid, add column if not exists void_reason text;

create or replace function app.fob_payment_void(p_payment uuid, p_reason text)
returns void language plpgsql security definer set search_path = app, public as $$
declare y app.fob_payments; f app.fob_projects;
begin
  select * into y from app.fob_payments where id = p_payment for update;
  if y.id is null then raise exception 'NOT_FOUND'; end if;
  select * into f from app.fob_projects where id = y.project_id;
  perform app.require_role(f.org_id, 'admin');
  if coalesce(trim(p_reason), '') = '' then raise exception 'VALIDATION: 写清楚为什么作废'; end if;
  if y.voided_at is not null then raise exception 'BAD_STATE: 已经作废过了'; end if;
  if y.kd_no is not null then raise exception 'BAD_STATE: 这笔已经录进金蝶（%），先在金蝶改掉', y.kd_no; end if;
  if exists (select 1 from app.fob_direct_pays d where d.payment_id = y.id) then raise exception 'BAD_STATE: 这笔是客户直接付给国内的，要国内先核对，不在这里作废'; end if;
  update app.fob_payments set voided_at = now(), voided_by = app.uid(), void_reason = trim(p_reason) where id = y.id;
  update app.cash_moves set status = 'rejected', kind = case when kind = 'deposit' then 'expense' else kind end, category = coalesce(category, '作废'), decide_note = 'FOB 收款作废：' || trim(p_reason) where id = y.move_id;
  update app.fob_projects set status = 'shipped' where id = f.id and status = 'closed';
  perform app.fob_event(f.id, 'payment_void', jsonb_build_object('amount', y.amount, 'reason', trim(p_reason)));
end $$;
create or replace function app.fob_fee_pay_void(p_pay uuid, p_reason text)
returns void language plpgsql security definer set search_path = app, public as $$
declare y app.fob_fee_pays;
begin
  select * into y from app.fob_fee_pays where id = p_pay for update;
  if y.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(y.org_id, 'admin');
  if coalesce(trim(p_reason), '') = '' then raise exception 'VALIDATION: 写清楚为什么作废'; end if;
  if y.status <> 'active' then raise exception 'BAD_STATE: 已经作废过了'; end if;
  update app.fob_fee_pays set status = 'void', voided_at = now(), voided_by = app.uid(), void_reason = trim(p_reason) where id = y.id;
  update app.cash_moves set status = 'rejected', kind = case when kind = 'deposit' then 'expense' else kind end, category = coalesce(category, '作废'), decide_note = 'FOB 收运费作废：' || trim(p_reason) where id = y.move_id;
  perform app.fob_event(y.project_id, 'fee_payment_void', jsonb_build_object('amount', y.amount, 'reason', trim(p_reason)));
end $$;

-- 所有「FOB 已收多少」的地方都跳过作废的（在现有定义上只加一个条件，别的一个字不动）
do $do$
declare n text; s text; o text;
begin
  foreach n in array array['app.v_fob', 'app.v_kingdee_all'] loop
    s := pg_get_viewdef(n::regclass, true); o := s;
    if n = 'app.v_fob' then s := replace(s, 'WHERE x.project_id = p.id)', 'WHERE x.project_id = p.id AND x.voided_at IS NULL)');
    else s := regexp_replace(s, '(FROM app\.fob_payments x\s+JOIN app\.fob_projects f_?\d* ON f_?\d*\.id = x\.project_id\s+JOIN app\.customers c_?\d* ON c_?\d*\.id = f_?\d*\.customer_id)', '\1 WHERE x.voided_at IS NULL'); end if;
    if s = o then raise exception '% 没改到', n; end if;
    execute 'create or replace view ' || n || ' with (security_invoker = true) as ' || s;
  end loop;
  s := pg_get_functiondef('app.fob_money(uuid)'::regprocedure); o := s;
  s := replace(s, 'where fp.project_id = f.id)', 'where fp.project_id = f.id and fp.voided_at is null)');
  if s = o then raise exception 'fob_money 没改到'; end if; execute s;
  s := pg_get_functiondef('app.fob_plan_due(uuid)'::regprocedure); o := s;
  s := replace(s, 'from app.fob_payments where project_id = f.id)', 'from app.fob_payments where project_id = f.id and voided_at is null)');
  if s = o then raise exception 'fob_plan_due 没改到'; end if; execute s;
end $do$;

-- 钱动了却没有流水的，全列出来（正常应该是 0 条）
create or replace function app.cash_gaps(p_org uuid)
returns table (kind text, ref_id uuid, no text, who text, amount numeric, currency text, on_date date, project_id uuid)
language sql stable security definer set search_path = app, public as $$
  select * from (
    select 'payroll'::text, null::uuid, to_char(h.month, 'YYYY-MM'), '全体'::text, (select sum(p.net) from app.payroll p where p.org_id = h.org_id and p.month = h.month), 'XOF'::text, h.paid_on, null::uuid
      from app.payroll_months h where h.org_id = p_org and h.status = 'paid' and coalesce(array_length(h.move_ids, 1), 0) = 0
    union all
    select 'receipt', r.id, r.rcv_no, c.name, r.amount, r.currency, r.received_on, null
      from app.receipts r join app.customers c on c.id = r.customer_id
      where r.org_id = p_org and r.voided_at is null and r.collector_employee_id is null and (r.verify_status = 'verified' or r.account_id is null)
        and not exists (select 1 from app.cash_moves m where m.receipt_id = r.id and m.kind = 'deposit')
        and not exists (select 1 from app.cn_collects x where x.receipt_id = r.id)
    union all
    select 'receipt', r.id, r.rcv_no, c.name, r.amount, r.currency, r.received_on, null
      from app.receipts r join app.customers c on c.id = r.customer_id
      where r.org_id = p_org and r.voided_at is null and r.collector_employee_id is not null and r.handed_at is not null
        and not exists (select 1 from app.cash_moves m where m.receipt_id = r.id and m.kind = 'deposit')
    union all
    select 'fob', y.id, f.fob_no, c.name, y.amount, f.currency, y.on_date, f.id
      from app.fob_payments y join app.fob_projects f on f.id = y.project_id join app.customers c on c.id = f.customer_id
      where f.org_id = p_org and y.voided_at is null and y.move_id is null and not exists (select 1 from app.fob_direct_pays d where d.payment_id = y.id)
  ) g where app.has_role(p_org, array['admin', 'finance']::app.role_name[]) $$;

-- FOB 老收款（0105 之前登记的）补账户 = 补流水
create or replace function app.fob_payment_set_account(p_payment uuid, p_account uuid)
returns void language plpgsql security definer set search_path = app, public as $$
declare y app.fob_payments; f app.fob_projects; a app.cash_accounts; v_mv uuid;
begin
  select * into y from app.fob_payments where id = p_payment for update;
  if y.id is null then raise exception 'NOT_FOUND'; end if;
  select * into f from app.fob_projects where id = y.project_id;
  perform app.require_role(f.org_id, 'admin', 'finance');
  if y.voided_at is not null or y.move_id is not null then raise exception 'BAD_STATE: 这笔不用补'; end if;
  if exists (select 1 from app.fob_direct_pays d where d.payment_id = y.id) then raise exception 'BAD_STATE: 客户直接付给国内的，不进本地账户'; end if;
  select * into a from app.cash_accounts where id = p_account and org_id = f.org_id and active;
  if a.id is null then raise exception 'VALIDATION: 选收进哪个账户'; end if;
  if a.currency <> f.currency then raise exception 'VALIDATION: 收的是 %，% 是 % 账户', f.currency, a.name, a.currency; end if;
  insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status, customer_id, proof, note, created_by, biz_type, flow_class)
  values (f.org_id, a.id, 'deposit', y.amount, y.on_date, 'claimed', f.customer_id, y.proof, f.fob_no || ' ' || case y.kind when 'deposit' then '订金' when 'balance' then '尾款' else '收款' end || '（补流水）', app.uid(), '备件', '收客户货款') returning id into v_mv;
  update app.fob_payments set account_id = a.id, move_id = v_mv where id = y.id;
  perform app.fob_event(f.id, 'payment_account', jsonb_build_object('amount', y.amount, 'account', a.name));
end $$;

-- ───────────────────────── 二、退货走完整条 ─────────────────────────
alter table app.returns add column if not exists credit_amount numeric,          -- 确认后变成「客户多付」的那部分
  add column if not exists settle text check (settle in ('offset', 'refund')),    -- 多付的怎么办：抵下一单 / 退钱
  add column if not exists settle_at timestamptz, add column if not exists settle_by uuid, add column if not exists settle_note text, add column if not exists refund_move_id uuid,
  add column if not exists back_need boolean not null default false,               -- 不认的货：要还给客户
  add column if not exists back_at timestamptz, add column if not exists back_by uuid, add column if not exists back_how text, add column if not exists back_photo text, add column if not exists back_note text,
  add column if not exists old_sale boolean not null default false,                -- 上线前（金蝶）卖的货
  add column if not exists undo_note text;

create or replace function app.return_credit_left(r app.returns) returns numeric
language sql stable security definer set search_path = app, public as $$
  select case when r.status <> 'approved' then 0
    when r.old_sale then greatest(0, -coalesce((select t.due from app.v_deal_due t where t.deal_id = r.deal_id), 0))
    else least(coalesce(r.credit_amount, 0), coalesce((select sum(o.unallocated) from app.v_receipt_open o join app.deals d on d.id = r.deal_id
      where o.customer_id = r.customer_id and o.account_currency = d.currency and o.unallocated > 0), 0)) end $$;

-- 旧货退回来的钱去抵他现在的欠款：最老的先抵。两边各记一笔「调整」，一正一负，总账不变。
create or replace function app.old_return_spread(p_customer uuid, p_currency text)
returns numeric language plpgsql security definer set search_path = app, public as $$
declare o record; t record; v_left numeric; v_cut numeric; v_all numeric := 0;
begin
  for o in select r.id, r.org_id, r.rt_no, r.deal_id, app.return_credit_left(r) as left_ from app.returns r join app.deals d on d.id = r.deal_id
           where r.customer_id = p_customer and r.old_sale and r.status = 'approved' and d.currency = p_currency order by r.decided_at loop
    v_left := o.left_;
    for t in select x.deal_id, x.due from app.v_deal_due x where x.customer_id = p_customer and x.currency = p_currency and x.due > 0 and x.status <> 'cancelled' and x.deal_id <> o.deal_id
             order by x.first_shipped_at nulls last, x.deal_id loop
      exit when v_left <= 0;
      v_cut := least(v_left, t.due);
      insert into app.ar_entries (org_id, customer_id, currency, kind, amount, deal_id, ref_id, note) values
        (o.org_id, p_customer, p_currency, 'adjust', -v_cut, t.deal_id, o.id, '旧货退货抵扣 ' || o.rt_no),
        (o.org_id, p_customer, p_currency, 'adjust', v_cut, o.deal_id, o.id, '旧货退货抵扣 ' || o.rt_no);
      v_left := v_left - v_cut; v_all := v_all + v_cut;
    end loop;
  end loop;
  return v_all;
end $$;

-- 「单子未收不能是负数」那道守门放过旧货退货的单子（负数 = 还没用掉的退款）
create or replace function app.trg_ar_no_negative_due() returns trigger language plpgsql security definer set search_path = app, public as $$
declare v_due numeric;
begin
  if new.deal_id is null or new.amount >= 0 then return new; end if;
  if exists (select 1 from app.returns r where r.deal_id = new.deal_id and r.old_sale) then return new; end if;   -- 0177：旧货退货的单子本来就是「我们欠他」
  perform app.release_overallocation(new.deal_id);
  select due into v_due from app.v_deal_due where deal_id = new.deal_id;
  if coalesce(v_due, 0) >= 0 then return new; end if;
  if new.kind = 'adjust' then
    raise exception 'VALIDATION: 少收的金额超过了这张单剩下的货款（最多还能少收 %）', to_char(-new.amount + v_due, 'FM999,999,999,990.##');
  end if;
  insert into app.ar_entries (org_id, customer_id, currency, kind, amount, deal_id, ref_id, note)
  values (new.org_id, new.customer_id, new.currency, 'adjust', -v_due, new.deal_id, new.ref_id, '冲回多出的调整（撤销出库 / 退货后，以前少收的调整额超过了剩下的货款）');
  perform app.deal_event(new.deal_id, 'adjust_reversed', jsonb_build_object('amount', -v_due));
  return new;
end $$;

-- 以后每次出货，手里还有旧货退款没用完的，自动抵
create or replace function app.trg_old_return_spread() returns trigger language plpgsql security definer set search_path = app, public as $$
begin
  if exists (select 1 from app.returns r where r.customer_id = new.customer_id and r.old_sale and r.status = 'approved') then
    perform app.old_return_spread(new.customer_id, new.currency);
  end if;
  return null;
end $$;
create or replace trigger old_return_spread after insert on app.ar_entries for each row when (new.kind = 'shipment') execute function app.trg_old_return_spread();

-- 中方定：确认 → 记下多付了多少；不认 → 货要还给客户
create or replace function app.decide_return(p_return uuid, p_approve boolean, p_note text)
returns void language plpgsql security definer set search_path = app, public as $$
declare r app.returns; v_cur text; v_was numeric; v_now numeric;
begin
  select * into r from app.returns where id = p_return;
  if r.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(r.org_id, 'admin');
  if not p_approve and coalesce(trim(p_note),'') = '' then raise exception 'VALIDATION: 驳回要写原因'; end if;
  select currency into v_cur from app.deals where id = r.deal_id;
  select coalesce(sum(unallocated), 0) into v_was from app.v_receipt_open where customer_id = r.customer_id and account_currency = v_cur;
  update app.returns set decide_note = nullif(trim(coalesce(p_note,'')),'') where id = p_return;
  perform app.decide_return(p_return, p_approve);
  if not p_approve then
    update app.returns set back_need = true where id = p_return;
  elsif r.old_sale then
    perform app.old_return_spread(r.customer_id, v_cur);
    update app.returns x set credit_amount = app.return_credit_left(x) where x.id = p_return;
  else
    select coalesce(sum(unallocated), 0) into v_now from app.v_receipt_open where customer_id = r.customer_id and account_currency = v_cur;
    update app.returns set credit_amount = greatest(0, v_now - v_was) where id = p_return;
  end if;
  if nullif(trim(coalesce(p_note,'')),'') is not null then
    perform app.deal_event(r.deal_id, case when p_approve then 'return_exception' else 'return_rejected' end, jsonb_build_object('rt_no', r.rt_no, 'note', trim(p_note)));
  end if;
end $$;

-- 多付的钱：抵（先抵他别的欠款，剩的留着自动抵下一单）/ 退钱（从哪个账户、凭证，自动出流水）
create or replace function app.return_settle(p_return uuid, p_how text, p jsonb default '{}')
returns numeric language plpgsql security definer set search_path = app, public as $$
declare r app.returns; d app.deals; v_left numeric; v_amt numeric; a app.cash_accounts; v_mv uuid; k jsonb; v_done numeric := 0;
begin
  select * into r from app.returns where id = p_return for update;
  if r.id is null then raise exception 'NOT_FOUND'; end if;
  if p_how = 'refund' then perform app.require_role(r.org_id, 'admin'); else perform app.require_role(r.org_id, 'admin', 'finance'); end if;
  if r.status <> 'approved' then raise exception 'BAD_STATE: 中方确认了才处理钱'; end if;
  if r.settle = 'refund' then raise exception 'BAD_STATE: 这张退货已经退过钱了'; end if;
  select * into d from app.deals where id = r.deal_id;
  v_left := app.return_credit_left(r);
  if p_how = 'offset' then
    v_done := case when r.old_sale then app.old_return_spread(r.customer_id, d.currency) else app.apply_prepayments(r.customer_id, d.currency) end;
  elsif p_how = 'refund' then
    v_amt := coalesce(nullif(p->>'amount', '')::numeric, v_left);
    if v_amt <= 0 then raise exception 'VALIDATION: 金额要大于 0'; end if;
    if v_amt > v_left then raise exception 'VALIDATION: 这张退货最多能退 % %（别的已经抵了欠款）', to_char(v_left, 'FM999,999,999,990.##'), d.currency; end if;
    if coalesce(p->>'proof', '') = '' then raise exception 'VALIDATION: 退钱要传凭证（现金也要拍照）'; end if;
    select * into a from app.cash_accounts where id = nullif(p->>'account_id', '')::uuid and org_id = r.org_id and active;
    if a.id is null then raise exception 'VALIDATION: 选从哪个账户退'; end if;
    if a.currency <> d.currency then raise exception 'VALIDATION: 这单是 %，% 是 % 账户', d.currency, a.name, a.currency; end if;
    k := app.post_rule(r.org_id, 'return_refund');
    if r.old_sale then
      insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status, category, customer_id, proof, note, created_by, decided_by, decided_at, biz_type, flow_class)
      values (r.org_id, a.id, 'expense', v_amt, coalesce(nullif(p->>'on', '')::date, current_date), 'approved', '退款', r.customer_id, p->>'proof', '', app.uid(), app.uid(), now(), '备件', '收客户货款') returning id into v_mv;
      insert into app.ar_entries (org_id, customer_id, currency, kind, amount, deal_id, ref_id, note) values (r.org_id, r.customer_id, d.currency, 'adjust', v_amt, r.deal_id, v_mv, '退款：' || r.rt_no);
    else
      v_mv := app.refund_customer(r.customer_id, a.id, v_amt, coalesce(nullif(p->>'on', '')::date, current_date), r.rt_no, p->>'proof');
    end if;
    update app.cash_moves set biz_type = k->>'biz', flow_class = k->>'flow', category = coalesce(k->>'category', '退款'), ref = 'return:' || r.id, note = '退货退款 ' || r.rt_no || ' · ' || d.biz_no where id = v_mv;
    v_done := v_amt;
  else raise exception 'VALIDATION: 选抵下一单还是退钱'; end if;
  update app.returns set settle = p_how, settle_at = now(), settle_by = app.uid(), settle_note = nullif(trim(p->>'note'), ''), refund_move_id = v_mv where id = r.id;
  perform app.deal_event(r.deal_id, 'return_settled', jsonb_build_object('rt_no', r.rt_no, 'how', p_how, 'amount', case when p_how = 'refund' then v_amt else v_left end, 'used_now', v_done));
  return v_done;
end $$;

-- 不认的货还回去了（或客户不要了）
create or replace function app.return_given_back(p_return uuid, p_how text, p_photo text, p_note text default null)
returns void language plpgsql security definer set search_path = app, public as $$
declare r app.returns;
begin
  select * into r from app.returns where id = p_return for update;
  if r.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(r.org_id, 'hotline', 'manager', 'sales_manager');
  if r.status <> 'rejected' then raise exception 'BAD_STATE: 只有不认的退货才要把货还给客户'; end if;
  if r.back_at is not null then raise exception 'BAD_STATE: 已经记过了'; end if;
  if coalesce(p_how, '') not in ('back', 'unwanted') then raise exception 'VALIDATION: 选还给客户了，还是客户不要了'; end if;
  if coalesce(p_photo, '') = '' then raise exception 'VALIDATION: 要有照片 / 截图（交接照片，或客户说不要了的截图）'; end if;
  update app.returns set back_at = now(), back_by = app.uid(), back_how = p_how, back_photo = p_photo, back_note = nullif(trim(p_note), '') where id = r.id;
  perform app.deal_event(r.deal_id, 'return_given_back', jsonb_build_object('rt_no', r.rt_no, 'how', p_how, 'note', nullif(trim(p_note), '')));
end $$;

-- 确认错了：撤回（还没检货、还没退钱才行）。库存、账、订单上的已退数量全部倒回去，单子回到「等中方确认」
create or replace function app.return_undo(p_return uuid, p_reason text)
returns void language plpgsql security definer set search_path = app, public as $$
declare r app.returns; d app.deals; rl app.return_lines;
begin
  select * into r from app.returns where id = p_return for update;
  if r.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(r.org_id, 'admin');
  if coalesce(trim(p_reason), '') = '' then raise exception 'VALIDATION: 写清楚为什么撤回'; end if;
  if r.status <> 'approved' then raise exception 'BAD_STATE: 只有已确认的退货能撤回'; end if;
  if r.settle = 'refund' then raise exception 'BAD_STATE: 钱已经退给客户了，撤不回'; end if;
  if exists (select 1 from app.return_lines x where x.return_id = r.id and x.qty_good + x.qty_scrap > 0) then raise exception 'BAD_STATE: 货已经检过、进了仓，撤不回'; end if;
  if app._shop_on(r.customer_id) then raise exception 'BAD_STATE: 这位客户开了店铺库存，他店里已经跟着减了，撤不回；要改请另开单'; end if;
  select * into d from app.deals where id = r.deal_id for update;
  for rl in select * from app.return_lines where return_id = r.id loop
    update app.deal_lines set qty_returned = qty_returned - rl.qty where id = rl.deal_line_id;
    perform app.move_stock(rl.pending_stock_item_id, -rl.qty, 'return_undo', 'return', r.id);
  end loop;
  update app.returns set status = 'requested', decided_at = null, decided_by = null, credit_amount = null, settle = null, settle_at = null, settle_by = null, undo_note = trim(p_reason) where id = r.id;
  insert into app.ar_entries (org_id, customer_id, currency, kind, amount, deal_id, ref_id, note) values (r.org_id, r.customer_id, d.currency, 'return', r.amount, r.deal_id, r.id, '撤回退货确认 ' || r.rt_no || '：' || trim(p_reason));
  if r.old_sale then   -- 抵出去的也倒回来
    insert into app.ar_entries (org_id, customer_id, currency, kind, amount, deal_id, ref_id, note)
    select r.org_id, r.customer_id, d.currency, 'adjust', -sum(e.amount), e.deal_id, r.id, '撤回退货抵扣 ' || r.rt_no from app.ar_entries e where e.ref_id = r.id and e.kind = 'adjust' group by e.deal_id having sum(e.amount) <> 0;
  else perform app.apply_prepayments(r.customer_id, d.currency); end if;
  perform app.deal_event(r.deal_id, 'return_undone', jsonb_build_object('rt_no', r.rt_no, 'reason', trim(p_reason)));
end $$;

-- 上线前卖的货：客户在金蝶买过什么、还能退几片、当时什么价
create or replace function app.old_sales(p_customer uuid)
returns table (code text, product_id uuid, model text, category text, sold numeric, returned numeric, can_return numeric, price numeric, last_doc text, last_on date, wh text)
language plpgsql stable security definer set search_path = app, public as $$
#variable_conflict use_column
declare c app.customers;
begin
  select * into c from app.customers where id = p_customer;
  if c.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(c.org_id, 'hotline', 'manager', 'sales_manager', 'finance');
  return query
  with k as (select l.* from app.kd_lines l where l.org_id = c.org_id and l.party_code = c.code and l.kind in ('out', 'ret') and coalesce(l.currency, 'XOF') = 'XOF' and coalesce(app.kd_wh(l.wh), 'LA') <> 'FOB'),
    s as (select k.code, sum(k.qty) filter (where k.kind = 'out') as sold, sum(abs(k.qty)) filter (where k.kind = 'ret') as ret from k group by k.code),
    la as (select distinct on (k.code) k.code, k.doc_no, k.d, k.wh, case when k.qty > 0 then round(k.amount / k.qty, 2) else 0 end as price from k where k.kind = 'out' and k.qty > 0 order by k.code, k.d desc, k.doc_no desc),
    o as (select p.code, sum(rl.qty) as q from app.returns r join app.return_lines rl on rl.return_id = r.id join app.deal_lines dl on dl.id = rl.deal_line_id join app.products p on p.id = dl.product_id
          where r.customer_id = c.id and r.old_sale and r.status in ('requested', 'approved') group by p.code)
  select s.code, p.id, p.model, cat.name, s.sold, coalesce(s.ret, 0) + coalesce(o.q, 0), greatest(0, s.sold - coalesce(s.ret, 0) - coalesce(o.q, 0)), la.price, la.doc_no, la.d, coalesce(app.kd_wh(la.wh), 'LA')
  from s join app.products p on p.org_id = c.org_id and p.code = s.code left join app.categories cat on cat.id = p.category_id join la on la.code = s.code left join o on o.code = s.code
  where s.sold - coalesce(s.ret, 0) - coalesce(o.q, 0) > 0 order by la.d desc, p.model;
end $$;

-- 登记旧货退货：价格一律按金蝶最后一次卖给他的价（不能手填），后面流程和普通退货一模一样
create or replace function app.request_old_return(p_customer uuid, p_reason_type app.return_reason, p_reason text, p_lines jsonb, p_received_at timestamptz, p_photo text)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare c app.customers; v_deal uuid; v_ret uuid; v_no text; x jsonb; s record; v_wh uuid; v_item uuid; v_line uuid; i int := 0; v_q int; v_amt numeric := 0;
begin
  select * into c from app.customers where id = p_customer;
  if c.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(c.org_id, 'hotline', 'manager');
  if coalesce(p_photo,'') = '' then raise exception 'VALIDATION: 收到退货要拍实物照片（少量要能看清片数，多量拍整体）'; end if;
  if p_received_at is null then raise exception 'VALIDATION: 填收到退货的时间'; end if;
  if p_received_at > now() + interval '1 hour' then raise exception 'VALIDATION: 接收时间不能在将来'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'VALIDATION: 写退货原因'; end if;
  if coalesce(jsonb_array_length(p_lines), 0) = 0 then raise exception 'VALIDATION: 选退的什么、退几片'; end if;
  perform 1 from app.customers where id = c.id for update;
  v_no := app.next_doc_no(c.org_id, 'RT');
  insert into app.deals (org_id, kind, biz_no, customer_id, currency, status, note, created_by, opened_on)
  values (c.org_id, 'opening', 'OLD-' || v_no, c.id, 'XOF', 'shipped', '上线前卖的货退回', app.uid(), p_received_at::date) returning id into v_deal;
  insert into app.returns (org_id, rt_no, deal_id, customer_id, reason_type, reason, requested_by, old_sale)
  values (c.org_id, v_no, v_deal, c.id, p_reason_type, p_reason, app.uid(), true) returning id into v_ret;
  for x in select * from jsonb_array_elements(p_lines) loop
    v_q := (x->>'qty')::int; i := i + 1;
    if coalesce(v_q, 0) <= 0 then raise exception 'VALIDATION: 数量要大于 0'; end if;
    select * into s from app.old_sales(c.id) o where o.code = x->>'code';
    if s.code is null then raise exception 'VALIDATION: 金蝶里没有这位客户买过 % 的记录（或已经退完）', x->>'code'; end if;
    if v_q > s.can_return then raise exception 'VALIDATION: % 最多还能退 % 片', s.model, s.can_return; end if;
    select id into v_wh from app.warehouses where org_id = c.org_id and code = s.wh;
    if v_wh is null then select id into v_wh from app.warehouses where org_id = c.org_id and kind = 'local' order by code limit 1; end if;
    insert into app.stock_items (warehouse_id, product_id) values (v_wh, s.product_id) on conflict (warehouse_id, product_id) do nothing;
    select id into v_item from app.stock_items where warehouse_id = v_wh and product_id = s.product_id;
    insert into app.deal_lines (deal_id, seq, product_id, qty_req, stock_item_id, qty_supply, qty_shipped, unit_price, note)
    values (v_deal, i, s.product_id, v_q, v_item, v_q, v_q, s.price, '金蝶 ' || s.last_doc || ' · ' || s.last_on) returning id into v_line;
    insert into app.return_lines (return_id, deal_line_id, qty, unit_price) values (v_ret, v_line, v_q, s.price);
    v_amt := v_amt + round(v_q * s.price, 2);
  end loop;
  update app.returns set amount = v_amt, received_at = p_received_at, received_photo = p_photo where id = v_ret;
  perform app.deal_event(v_deal, 'return_requested', jsonb_build_object('return', v_ret, 'old_sale', true));
  return v_ret;
end $$;

-- 没走完的退货：多两种「等人」——多付的钱等处理、不认的货等还给客户
do $do$
declare c text;
begin
  select string_agg('r.' || quote_ident(a.column_name), ', ' order by a.ordinal_position) into c from information_schema.columns a
   where a.table_schema = 'app' and a.table_name = 'v_open_returns' and a.column_name not in ('biz_no', 'customer_name', 'pending', 'exc');
  execute 'create or replace view app.v_open_returns with (security_invoker = true) as select ' || c || $v$, d.biz_no, c.name as customer_name,
  case when r.status = 'rejected' then 'giveback'
       when r.status = 'requested' and r.reconciled_at is null and not app.return_is_exc(r) then 'reconcile'
       when r.status = 'requested' then 'decide'
       when r.status = 'approved' and r.reconciled_at is null then 'reconcile'
       when exists (select 1 from app.return_lines rl where rl.return_id = r.id and coalesce(rl.qty_good,0) + coalesce(rl.qty_scrap,0) < rl.qty) then 'inspect'
       else 'settle' end as pending,
  app.return_is_exc(r) as exc, r.credit_amount, r.settle, r.back_need, r.old_sale
from app.returns r join app.deals d on d.id = r.deal_id join app.customers c on c.id = r.customer_id
where r.status = 'requested'
   or (r.status = 'rejected' and r.back_need and r.back_at is null)
   or (r.status = 'approved' and (r.reconciled_at is null
       or exists (select 1 from app.return_lines rl where rl.return_id = r.id and coalesce(rl.qty_good,0) + coalesce(rl.qty_scrap,0) < rl.qty)
       or (r.settle is null and coalesce(r.credit_amount, 0) > 0 and app.return_credit_left(r) > 0)))$v$;
end $do$;

revoke all on function app.payroll_post(uuid, date, jsonb), app.payroll_confirm2(uuid, date, date, boolean, jsonb), app.receipt_set_account(uuid, uuid), app.fob_payment_void(uuid, text), app.fob_fee_pay_void(uuid, text),
  app.cash_gaps(uuid), app.fob_payment_set_account(uuid, uuid), app.return_credit_left(app.returns), app.old_return_spread(uuid, text), app.trg_old_return_spread(), app.return_settle(uuid, text, jsonb),
  app.return_given_back(uuid, text, text, text), app.return_undo(uuid, text), app.old_sales(uuid), app.request_old_return(uuid, app.return_reason, text, jsonb, timestamptz, text) from public;
grant execute on function app.payroll_post(uuid, date, jsonb), app.payroll_confirm2(uuid, date, date, boolean, jsonb), app.receipt_set_account(uuid, uuid), app.fob_payment_void(uuid, text), app.fob_fee_pay_void(uuid, text),
  app.cash_gaps(uuid), app.fob_payment_set_account(uuid, uuid), app.return_credit_left(app.returns), app.return_settle(uuid, text, jsonb),
  app.return_given_back(uuid, text, text, text), app.return_undo(uuid, text), app.old_sales(uuid), app.request_old_return(uuid, app.return_reason, text, jsonb, timestamptz, text) to authenticated;
