-- 653（12-29 Frank）：年度月目标 + 结账汇率 + 月度复盘；Wave 提现（转出 + 手续费一次记）；收款后跟客户对账；生活费板块（只中方）

-- ───────── ① 自动记账规则多两个场景 ─────────
create or replace function app.post_rule_defaults() returns jsonb language sql immutable as $$
  select '{
    "arr_intl":     {"label": "到货 · 国际物流费", "biz": "备件", "flow": "采购支出", "category": "国际物流费"},
    "arr_local":    {"label": "到货 · 本地物流费（提货车）", "biz": "备件", "flow": "采购支出", "category": "本地物流费"},
    "arr_handling": {"label": "到货 · 搬运 / 帮忙费", "biz": "备件", "flow": "采购支出", "category": "本地物流费"},
    "fob_advance":  {"label": "FOB 代垫运费（向客户收回）", "biz": "备件", "flow": "代垫运费", "category": null},
    "ship_freight": {"label": "发货运费（我们出）", "biz": "备件", "flow": "运营费用", "category": "本地物流费"},
    "payroll":      {"label": "发工资", "biz": "备件", "flow": "运营费用", "category": "人工成本"},
    "return_refund": {"label": "退货退款给客户", "biz": "备件", "flow": "收客户货款", "category": "退款"},
    "withdraw_fee": {"label": "提现 / 转账手续费", "biz": "备件", "flow": "运营费用", "category": "手续费"},
    "life_expense": {"label": "中方生活费", "biz": "备件", "flow": "运营费用", "category": "生活费"}
  }'::jsonb $$;

-- ───────── ② 年度月目标：{ "2027": { "01": {"local": 西法, "fob": 人民币}, … } } ─────────
create or replace function app.sales_targets_set(p_org uuid, p_year int, p jsonb)
returns void language plpgsql security definer set search_path = app, public as $$
begin
  perform app.require_role(p_org, 'admin');
  if p_year < 2024 or p_year > 2100 or jsonb_typeof(p) <> 'object' then raise exception 'VALIDATION: 年份或目标格式不对'; end if;
  insert into app.org_settings (org_id, key, value) values (p_org, 'sales_targets', jsonb_build_object(p_year::text, p))
  on conflict (org_id, key) do update set value = coalesce(app.org_settings.value, '{}'::jsonb) || jsonb_build_object(p_year::text, p);
  perform app.audit(p_org, 'sales_targets_set', 'org_settings', null, jsonb_build_object('year', p_year, 'targets', p));
end $$;

-- 结账汇率：每个月一组（1 人民币 = ? 西法，1 美元 = ? 西法）。看那个月的数换币种时用它；没填的月用现在的记账汇率
create or replace function app.close_rate_set(p_org uuid, p_month date, p_cny numeric, p_usd numeric)
returns void language plpgsql security definer set search_path = app, public as $$
declare k text := to_char(p_month, 'YYYY-MM');
begin
  perform app.require_role(p_org, 'admin', 'finance');
  if coalesce(p_cny, 0) <= 0 or coalesce(p_usd, 0) <= 0 then raise exception 'VALIDATION: 两个汇率都要填，而且大于 0'; end if;
  insert into app.org_settings (org_id, key, value) values (p_org, 'close_rates', jsonb_build_object(k, jsonb_build_object('cny', p_cny, 'usd', p_usd, 'at', now(), 'by', app.uid())))
  on conflict (org_id, key) do update set value = coalesce(app.org_settings.value, '{}'::jsonb) || jsonb_build_object(k, jsonb_build_object('cny', p_cny, 'usd', p_usd, 'at', now(), 'by', app.uid()));
  perform app.audit(p_org, 'close_rate_set', 'org_settings', null, jsonb_build_object('month', k, 'cny', p_cny, 'usd', p_usd));
end $$;

-- 月度复盘：每个月月初写上个月的（不管达没达标）；数字那一份（facts）是写的时候页面上的数，留底
create table app.month_reviews (
  org_id uuid not null references app.orgs(id), month date not null,
  good text, bad text, issues text, actions text, facts jsonb,
  written_by uuid, written_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  primary key (org_id, month));
alter table app.month_reviews enable row level security;
create policy read_boss on app.month_reviews for select using (app.has_role(org_id, array['admin', 'country_manager', 'finance']::app.role_name[]));

create or replace function app.month_review_save(p_org uuid, p_month date, p jsonb)
returns void language plpgsql security definer set search_path = app, public as $$
declare m date := date_trunc('month', p_month)::date;
begin
  perform app.require_role(p_org, 'admin');
  if m >= date_trunc('month', current_date)::date then raise exception 'VALIDATION: 这个月还没过完，过完再写复盘'; end if;
  if coalesce(trim(p->>'good'), '') = '' and coalesce(trim(p->>'bad'), '') = '' then raise exception 'VALIDATION: 「做得好的」和「没做好的」至少写一条'; end if;
  insert into app.month_reviews (org_id, month, good, bad, issues, actions, facts, written_by)
  values (p_org, m, nullif(trim(p->>'good'), ''), nullif(trim(p->>'bad'), ''), nullif(trim(p->>'issues'), ''), nullif(trim(p->>'actions'), ''), p->'facts', app.uid())
  on conflict (org_id, month) do update set good = excluded.good, bad = excluded.bad, issues = excluded.issues, actions = excluded.actions,
    facts = coalesce(excluded.facts, app.month_reviews.facts), updated_at = now();
  perform app.audit(p_org, 'month_review_save', 'month_reviews', null, jsonb_build_object('month', m));
end $$;

-- 提醒：上个月的复盘还没写（只提醒中方）
create or replace function app.month_review_due(p_org uuid)
returns int language sql stable security definer set search_path = app, public as $$
  select case when app.has_role(p_org, array['admin']::app.role_name[])
    and exists (select 1 from app.shipments s join app.deals d on d.id = s.deal_id where d.org_id = p_org and s.shipped_at < date_trunc('month', current_date))
    and not exists (select 1 from app.month_reviews r where r.org_id = p_org and r.month = (date_trunc('month', current_date) - interval '1 month')::date)
  then 1 else 0 end $$;

-- ───────── ③ 提现：填一次 = 转出 + 转入 + 手续费三笔，同一个 pair_id ─────────
create or replace function app.cash_withdraw(p_org uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare a app.cash_accounts; b app.cash_accounts; v_pair uuid := gen_random_uuid(); v_amt numeric := coalesce(nullif(p->>'amount', '')::numeric, 0);
  v_fee numeric := coalesce(nullif(p->>'fee', '')::numeric, 0); v_on date := coalesce(nullif(p->>'on', '')::date, current_date); r jsonb := app.post_rule(p_org, 'withdraw_fee');
  v_out uuid; v_in uuid; v_f uuid; v_note text := nullif(trim(p->>'note'), '');
begin
  perform app.require_role(p_org, 'admin', 'finance');
  select * into a from app.cash_accounts where id = (p->>'from')::uuid and org_id = p_org;
  select * into b from app.cash_accounts where id = (p->>'to')::uuid and org_id = p_org;
  if a.id is null or b.id is null or a.id = b.id then raise exception 'VALIDATION: 选从哪个账户提、提到哪个账户（两个要不同）'; end if;
  if a.currency <> b.currency then raise exception 'VALIDATION: 两个账户币种不同，换币种请用「回款」'; end if;
  if v_amt <= 0 then raise exception 'VALIDATION: 提多少要大于 0'; end if;
  if v_fee < 0 or v_fee >= v_amt then raise exception 'VALIDATION: 手续费不对（不能为负，也不能比提的钱还多）'; end if;
  if app.month_locked(p_org, v_on) then raise exception 'VALIDATION: % 已经锁账，不能再记这个月的流水', to_char(v_on, 'YYYY-MM'); end if;
  if app.account_balance(a.id, current_date) < v_amt + v_fee then raise exception 'VALIDATION: % 里只有 %，不够提 % + 手续费 %', a.name, app.account_balance(a.id, current_date), v_amt, v_fee; end if;
  insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status, note, proof, created_by, pair_id, biz_type, flow_class)
  values (p_org, a.id, 'transfer_out', v_amt, v_on, 'confirmed', concat_ws(' · ', '提现到 ' || b.name, v_note), nullif(p->>'proof', ''), app.uid(), v_pair, '备件', '账户互转-付款') returning id into v_out;
  insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status, note, created_by, pair_id, biz_type, flow_class, decided_by, decided_at)
  values (p_org, b.id, 'transfer_in', v_amt, v_on, 'confirmed', concat_ws(' · ', '从 ' || a.name || ' 提现', v_note), app.uid(), v_pair, '备件', '账户互转-收款', app.uid(), now()) returning id into v_in;
  if v_fee > 0 then
    insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status, category, note, proof, created_by, pair_id, biz_type, flow_class, decided_by, decided_at, ref)
    values (p_org, a.id, 'expense', v_fee, v_on, 'approved', r->>'category', concat_ws(' · ', '提现手续费（提 ' || v_amt || ' 到 ' || b.name || '）', v_note), nullif(p->>'proof', ''), app.uid(), v_pair,
      coalesce(r->>'biz', '备件'), coalesce(r->>'flow', '运营费用'), app.uid(), now(), 'withdraw:' || v_pair) returning id into v_f;
  end if;
  perform app.audit(p_org, 'cash_withdraw', 'cash_accounts', a.id, jsonb_build_object('to', b.id, 'amount', v_amt, 'fee', v_fee, 'pair', v_pair));
  return jsonb_build_object('pair', v_pair, 'out', v_out, 'in', v_in, 'fee', v_f, 'from_name', a.name, 'to_name', b.name,
    'bal_from', app.account_balance(a.id, current_date), 'bal_to', app.account_balance(b.id, current_date));
end $$;

-- 记完核对：这几笔流水是不是真的在服务器上（手机网络不好时用）
create or replace function app.moves_check(p_org uuid, p_ids uuid[])
returns jsonb language sql stable security definer set search_path = app, public as $$
  select case when not app.is_member(p_org) then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'amount', m.amount, 'currency', a.currency, 'account', a.name,
      'on', m.on_date, 'status', m.status, 'note', m.note, 'flow', m.flow_class, 'category', m.category, 'balance', app.account_balance(a.id, current_date)) order by m.created_at)
    from app.cash_moves m join app.cash_accounts a on a.id = m.account_id where m.org_id = p_org and m.id = any(p_ids)), '[]'::jsonb) end $$;

-- ───────── ④ 收款后跟客户对账：冲完账要客户确认最新余额，没确认 = 这笔没办完 ─────────
alter table app.receipts add column if not exists bal_ok_at timestamptz, add column if not exists bal_ok_by uuid, add column if not exists bal_proof text;

create or replace function app.receipt_balance_ok(p_receipt uuid, p_proof text)
returns void language plpgsql security definer set search_path = app, public as $$
declare r app.receipts;
begin
  select * into r from app.receipts where id = p_receipt for update;
  if r.id is null or not app.is_member(r.org_id) then raise exception 'PERMISSION_DENIED: 没有这笔收款'; end if;
  perform app.require_role(r.org_id, 'admin', 'finance', 'manager', 'sales_manager', 'sales', 'hotline');
  if not coalesce(app.sees_cust_money(r.org_id, r.customer_id), false) then raise exception 'PERMISSION_DENIED: 这位客户的账不归你看'; end if;
  if r.voided_at is not null then raise exception 'BAD_STATE: 这笔收款已经作废'; end if;
  if coalesce(p_proof, '') = '' then raise exception 'VALIDATION: 要传客户确认余额的截图'; end if;
  update app.receipts set bal_ok_at = now(), bal_ok_by = app.uid(), bal_proof = p_proof where id = p_receipt;
  perform app.audit(r.org_id, 'receipt_balance_ok', 'receipts', p_receipt, null);
end $$;

-- 还没跟客户对账的收款（2026-12-29 以后记的才算，老的不追）
create or replace function app.receipt_bal_todo(p_org uuid)
returns table (id uuid, rcv_no text, customer_id uuid, customer_name text, amount numeric, currency text, received_on date)
language sql stable security definer set search_path = app, public as $$
  select r.id, r.rcv_no, r.customer_id, c.name, r.amount, r.currency::text, r.received_on
  from app.receipts r join app.customers c on c.id = r.customer_id
  where r.org_id = p_org and app.is_member(p_org) and r.voided_at is null and r.bal_ok_at is null and r.created_at >= timestamptz '2026-12-29'
    and coalesce(app.sees_cust_money(p_org, r.customer_id), false)
  order by r.received_on $$;

-- ───────── ⑤ 生活费（只中方看得到、记得了）─────────
create table app.life_members (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references app.orgs(id),
  name text not null, employee_id uuid references app.employees(id), monthly_usd numeric(12,2) not null default 0,
  opening_xof numeric(14,2) not null default 0, active boolean not null default true, sort int, created_at timestamptz not null default now());
create table app.life_grants (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references app.orgs(id), member_id uuid not null references app.life_members(id),
  month date not null, usd numeric(12,2) not null, rate numeric(12,4) not null, days_off int not null default 0, days_all int not null,
  amount_xof numeric(14,2) not null, note text, created_by uuid, created_at timestamptz not null default now(), unique (member_id, month));
create table app.life_expenses (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references app.orgs(id), on_date date not null, amount numeric(14,2) not null check (amount > 0),
  what text, payer_id uuid not null references app.life_members(id), account_id uuid references app.cash_accounts(id), move_id uuid references app.cash_moves(id),
  proof text, note text, created_by uuid, created_at timestamptz not null default now(), voided_at timestamptz, void_reason text);
create table app.life_shares (
  expense_id uuid not null references app.life_expenses(id), member_id uuid not null references app.life_members(id), amount numeric(14,2) not null check (amount >= 0),
  primary key (expense_id, member_id));
create table app.life_settles (
  org_id uuid not null references app.orgs(id), month date not null, snapshot jsonb, settled_by uuid, settled_at timestamptz not null default now(), primary key (org_id, month));
create index on app.life_expenses (org_id, on_date);
alter table app.life_members enable row level security; alter table app.life_grants enable row level security; alter table app.life_expenses enable row level security;
alter table app.life_shares enable row level security; alter table app.life_settles enable row level security;
create policy boss_only on app.life_members for select using (app.has_role(org_id, array['admin']::app.role_name[]));
create policy boss_only on app.life_grants for select using (app.has_role(org_id, array['admin']::app.role_name[]));
create policy boss_only on app.life_expenses for select using (app.has_role(org_id, array['admin']::app.role_name[]));
create policy boss_only on app.life_shares for select using (exists (select 1 from app.life_expenses e where e.id = expense_id and app.has_role(e.org_id, array['admin']::app.role_name[])));
create policy boss_only on app.life_settles for select using (app.has_role(org_id, array['admin']::app.role_name[]));

create or replace function app.life_member_save(p_org uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare v_id uuid := nullif(p->>'id', '')::uuid;
begin
  perform app.require_role(p_org, 'admin');
  if coalesce(trim(p->>'name'), '') = '' then raise exception 'VALIDATION: 写名字'; end if;
  if v_id is null then
    insert into app.life_members (org_id, name, employee_id, monthly_usd, opening_xof, sort)
    values (p_org, trim(p->>'name'), nullif(p->>'employee_id', '')::uuid, coalesce(nullif(p->>'monthly_usd', '')::numeric, 0), coalesce(nullif(p->>'opening_xof', '')::numeric, 0),
      (select coalesce(max(sort), 0) + 1 from app.life_members where org_id = p_org)) returning id into v_id;
  else
    update app.life_members set name = trim(p->>'name'), monthly_usd = coalesce(nullif(p->>'monthly_usd', '')::numeric, 0), opening_xof = coalesce(nullif(p->>'opening_xof', '')::numeric, 0),
      active = coalesce((p->>'active')::boolean, true) where id = v_id and org_id = p_org;
  end if;
  perform app.audit(p_org, 'life_member_save', 'life_members', v_id, p - 'id');
  return v_id;
end $$;

-- 这个月发多少：每人 月额美金 × 汇率 ×（当月天数 − 不在的天数）÷ 当月天数；p_rows = [{member_id, days_off, usd?}]。结过的月不能再改
create or replace function app.life_grant_month(p_org uuid, p_month date, p_rate numeric, p_rows jsonb)
returns void language plpgsql security definer set search_path = app, public as $$
declare m date := date_trunc('month', p_month)::date; d int := extract(day from (date_trunc('month', p_month) + interval '1 month' - interval '1 day'))::int; x jsonb; mm app.life_members; v_off int; v_usd numeric;
begin
  perform app.require_role(p_org, 'admin');
  if coalesce(p_rate, 0) <= 0 then raise exception 'VALIDATION: 填这个月的汇率（1 美元 = 多少西法）'; end if;
  if exists (select 1 from app.life_settles where org_id = p_org and month = m) then raise exception 'BAD_STATE: % 已经清算过，不能再改', to_char(m, 'YYYY-MM'); end if;
  for x in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    select * into mm from app.life_members where id = (x->>'member_id')::uuid and org_id = p_org;
    if mm.id is null then raise exception 'VALIDATION: 没有这个人'; end if;
    v_off := least(greatest(coalesce(nullif(x->>'days_off', '')::int, 0), 0), d); v_usd := coalesce(nullif(x->>'usd', '')::numeric, mm.monthly_usd);
    insert into app.life_grants (org_id, member_id, month, usd, rate, days_off, days_all, amount_xof, created_by)
    values (p_org, mm.id, m, v_usd, p_rate, v_off, d, round(v_usd * p_rate * (d - v_off) / d), app.uid())
    on conflict (member_id, month) do update set usd = excluded.usd, rate = excluded.rate, days_off = excluded.days_off, days_all = excluded.days_all, amount_xof = excluded.amount_xof;
  end loop;
  perform app.audit(p_org, 'life_grant_month', 'life_grants', null, jsonb_build_object('month', m, 'rate', p_rate, 'rows', p_rows));
end $$;

-- 记一笔：{on, amount, what, payer_id, account_id?（从公司的哪个账户付的；空 = 他自己的钱垫的）, proof, note, shares: [{member_id, amount}]}
create or replace function app.life_expense_add(p_org uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare v_amt numeric := coalesce(nullif(p->>'amount', '')::numeric, 0); v_on date := coalesce(nullif(p->>'on', '')::date, current_date); v_acc uuid := nullif(p->>'account_id', '')::uuid;
  a app.cash_accounts; v_sum numeric; v_id uuid; v_mv uuid; r jsonb := app.post_rule(p_org, 'life_expense'); pn text;
begin
  perform app.require_role(p_org, 'admin');
  if v_amt <= 0 then raise exception 'VALIDATION: 金额要大于 0'; end if;
  select name into pn from app.life_members where id = (p->>'payer_id')::uuid and org_id = p_org;
  if pn is null then raise exception 'VALIDATION: 选谁付的'; end if;
  select coalesce(sum((s->>'amount')::numeric), 0) into v_sum from jsonb_array_elements(coalesce(p->'shares', '[]'::jsonb)) s;
  if jsonb_array_length(coalesce(p->'shares', '[]'::jsonb)) = 0 then raise exception 'VALIDATION: 选这笔算在谁头上'; end if;
  if abs(v_sum - v_amt) > 1 then raise exception 'VALIDATION: 每个人分的加起来是 %，和总数 % 对不上', v_sum, v_amt; end if;
  if exists (select 1 from app.life_settles where org_id = p_org and month = date_trunc('month', v_on)::date) then raise exception 'BAD_STATE: % 已经清算过，不能再记这个月的', to_char(v_on, 'YYYY-MM'); end if;
  if v_acc is not null then
    select * into a from app.cash_accounts where id = v_acc and org_id = p_org;
    if a.id is null then raise exception 'VALIDATION: 账户不存在'; end if;
    if a.currency <> 'XOF' then raise exception 'VALIDATION: 生活费按西法记，选西法账户'; end if;
    if app.month_locked(p_org, v_on) then raise exception 'VALIDATION: % 已经锁账，不能再记这个月的流水', to_char(v_on, 'YYYY-MM'); end if;
    insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status, category, note, proof, created_by, biz_type, flow_class, decided_by, decided_at)
    values (p_org, v_acc, 'expense', v_amt, v_on, 'approved', r->>'category', concat_ws(' · ', '生活费', nullif(trim(p->>'what'), ''), pn || ' 付'), nullif(p->>'proof', ''), app.uid(),
      coalesce(r->>'biz', '备件'), coalesce(r->>'flow', '运营费用'), app.uid(), now()) returning id into v_mv;
  end if;
  insert into app.life_expenses (org_id, on_date, amount, what, payer_id, account_id, move_id, proof, note, created_by)
  values (p_org, v_on, v_amt, nullif(trim(p->>'what'), ''), (p->>'payer_id')::uuid, v_acc, v_mv, nullif(p->>'proof', ''), nullif(trim(p->>'note'), ''), app.uid()) returning id into v_id;
  if v_mv is not null then update app.cash_moves set ref = 'life:' || v_id where id = v_mv; end if;
  insert into app.life_shares (expense_id, member_id, amount)
  select v_id, (s->>'member_id')::uuid, (s->>'amount')::numeric from jsonb_array_elements(p->'shares') s
  where exists (select 1 from app.life_members lm where lm.id = (s->>'member_id')::uuid and lm.org_id = p_org);
  if (select count(*) from app.life_shares where expense_id = v_id) <> jsonb_array_length(p->'shares') then raise exception 'VALIDATION: 分摊里有不认识的人'; end if;
  perform app.audit(p_org, 'life_expense_add', 'life_expenses', v_id, jsonb_build_object('amount', v_amt, 'account', v_acc));
  return jsonb_build_object('id', v_id, 'move', v_mv);
end $$;

create or replace function app.life_expense_void(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = app, public as $$
declare e app.life_expenses;
begin
  select * into e from app.life_expenses where id = p_id for update;
  if e.id is null then raise exception 'VALIDATION: 没有这一笔'; end if;
  perform app.require_role(e.org_id, 'admin');
  if e.voided_at is not null then return; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'VALIDATION: 写一下为什么作废'; end if;
  if exists (select 1 from app.life_settles where org_id = e.org_id and month = date_trunc('month', e.on_date)::date) then raise exception 'BAD_STATE: 这个月已经清算过，不能再作废'; end if;
  update app.life_expenses set voided_at = now(), void_reason = trim(p_reason) where id = p_id;
  if e.move_id is not null then update app.cash_moves set status = 'rejected', decide_note = '生活费作废：' || trim(p_reason), decided_by = app.uid(), decided_at = now() where id = e.move_id; end if;
  perform app.audit(e.org_id, 'life_expense_void', 'life_expenses', p_id, jsonb_build_object('reason', p_reason));
end $$;

-- 一个月的全貌：每人 月初结余 / 本月发 / 本月花 / 垫付 / 月末结余 + 明细
create or replace function app.life_board(p_org uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = app, public as $$
declare m date := date_trunc('month', p_month)::date; n date := (date_trunc('month', p_month) + interval '1 month')::date; v jsonb;
begin
  perform app.require_role(p_org, 'admin');
  select jsonb_build_object(
    'month', m, 'settled', (select to_jsonb(s) from app.life_settles s where s.org_id = p_org and s.month = m),
    'rate', (select max(g.rate) from app.life_grants g where g.org_id = p_org and g.month = m),
    'members', coalesce((select jsonb_agg(jsonb_build_object('id', lm.id, 'name', lm.name, 'monthly_usd', lm.monthly_usd, 'opening_xof', lm.opening_xof, 'active', lm.active,
        'before', lm.opening_xof
          + coalesce((select sum(g.amount_xof) from app.life_grants g where g.member_id = lm.id and g.month < m), 0)
          - coalesce((select sum(s.amount) from app.life_shares s join app.life_expenses e on e.id = s.expense_id where s.member_id = lm.id and e.voided_at is null and e.on_date < m), 0)
          + coalesce((select sum(e.amount) from app.life_expenses e where e.payer_id = lm.id and e.account_id is null and e.voided_at is null and e.on_date < m), 0),
        'grant', (select to_jsonb(g) from app.life_grants g where g.member_id = lm.id and g.month = m),
        'spent', coalesce((select sum(s.amount) from app.life_shares s join app.life_expenses e on e.id = s.expense_id where s.member_id = lm.id and e.voided_at is null and e.on_date >= m and e.on_date < n), 0),
        'own', coalesce((select sum(e.amount) from app.life_expenses e where e.payer_id = lm.id and e.account_id is null and e.voided_at is null and e.on_date >= m and e.on_date < n), 0)) order by lm.sort, lm.created_at)
      from app.life_members lm where lm.org_id = p_org), '[]'::jsonb),
    'expenses', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'on', e.on_date, 'amount', e.amount, 'what', e.what, 'payer_id', e.payer_id, 'account_id', e.account_id,
        'account', (select a.name from app.cash_accounts a where a.id = e.account_id), 'has_proof', e.proof is not null, 'note', e.note, 'voided', e.voided_at is not null, 'void_reason', e.void_reason,
        'shares', (select jsonb_agg(jsonb_build_object('member_id', s.member_id, 'amount', s.amount)) from app.life_shares s where s.expense_id = e.id)) order by e.on_date desc, e.created_at desc)
      from app.life_expenses e where e.org_id = p_org and e.on_date >= m and e.on_date < n), '[]'::jsonb)) into v;
  return v;
end $$;

create or replace function app.life_proof(p_id uuid)
returns text language sql stable security definer set search_path = app, public as $$
  select e.proof from app.life_expenses e where e.id = p_id and app.has_role(e.org_id, array['admin']::app.role_name[]) $$;

-- 月底清算：把这个月每人的数留底，之后这个月不能再改
create or replace function app.life_settle(p_org uuid, p_month date)
returns void language plpgsql security definer set search_path = app, public as $$
declare m date := date_trunc('month', p_month)::date;
begin
  perform app.require_role(p_org, 'admin');
  if exists (select 1 from app.life_settles where org_id = p_org and month = m) then raise exception 'BAD_STATE: 这个月已经清算过'; end if;
  insert into app.life_settles (org_id, month, snapshot, settled_by) values (p_org, m, app.life_board(p_org, m)->'members', app.uid());
  perform app.audit(p_org, 'life_settle', 'life_settles', null, jsonb_build_object('month', m));
end $$;

-- ⚠ 以下几句只在仓库迁移里（本机 / 测试用）；服务器上的收回在 supabase/server/0011
revoke all on function app.sales_targets_set(uuid, int, jsonb), app.close_rate_set(uuid, date, numeric, numeric), app.month_review_save(uuid, date, jsonb), app.month_review_due(uuid),
  app.cash_withdraw(uuid, jsonb), app.moves_check(uuid, uuid[]), app.receipt_balance_ok(uuid, text), app.receipt_bal_todo(uuid), app.life_member_save(uuid, jsonb),
  app.life_grant_month(uuid, date, numeric, jsonb), app.life_expense_add(uuid, jsonb), app.life_expense_void(uuid, text), app.life_board(uuid, date), app.life_proof(uuid), app.life_settle(uuid, date) from public;
grant execute on function app.sales_targets_set(uuid, int, jsonb), app.close_rate_set(uuid, date, numeric, numeric), app.month_review_save(uuid, date, jsonb), app.month_review_due(uuid),
  app.cash_withdraw(uuid, jsonb), app.moves_check(uuid, uuid[]), app.receipt_balance_ok(uuid, text), app.receipt_bal_todo(uuid), app.life_member_save(uuid, jsonb),
  app.life_grant_month(uuid, date, numeric, jsonb), app.life_expense_add(uuid, jsonb), app.life_expense_void(uuid, text), app.life_board(uuid, date), app.life_proof(uuid), app.life_settle(uuid, date) to authenticated;
grant select on app.month_reviews, app.life_members, app.life_grants, app.life_expenses, app.life_shares, app.life_settles to authenticated;
