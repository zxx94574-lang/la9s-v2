-- 0132 Roland 过路账 + 持有人代付 + 员工借款（Frank 12-04，待改 564）
-- 做法 A：客户付到公户（Roland 的银行 / Wave / 现金）→ 客户账当下就冲，钱记在持有人头上；他只交现金：中方确认收到的那一刻，公司现金账户同时进一笔。
--        看账面时：公司现金账面 = 实际在手 + 在持有人手里的。持有人代付的钱：他自己记，财务核对选分类后才从他欠的里减。
-- 只加列 / 加表 / 加函数；老流水不动。

-- 1) 公户交款：中方确认收到 → 同币种的公司现金账户进一笔（成对，pair_id 相同）
create or replace function app.decide_move(p_move uuid, p_ok boolean, p_note text default null)
returns text language plpgsql security definer set search_path = app, public as $$
declare m app.cash_moves; a app.cash_accounts; v_status text; v_cash uuid; v_pair uuid;
begin
  select * into m from app.cash_moves where id = p_move for update;
  perform app.require_role(m.org_id, 'admin');
  if m.status <> 'pending' then raise exception 'BAD_STATE: 这一笔已经处理过了'; end if;
  if not p_ok and coalesce(trim(p_note),'') = '' then raise exception 'VALIDATION: 不同意要写原因'; end if;
  v_status := case when not p_ok then 'rejected' when m.kind = 'handover' then 'confirmed' else 'approved' end;
  update app.cash_moves set status = v_status, decided_by = app.uid(), decided_at = now(), decide_note = p_note where id = p_move;
  if v_status = 'confirmed' then
    select * into a from app.cash_accounts where id = m.account_id;
    if a.is_public then
      select id into v_cash from app.cash_accounts where org_id = m.org_id and active and not is_public and kind = 'cash' and currency = a.currency order by sort nulls last, name limit 1;
      if v_cash is not null then
        v_pair := gen_random_uuid();
        update app.cash_moves set pair_id = v_pair, flow_class = coalesce(flow_class, '公户交回') where id = p_move;
        insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status, proof, note, created_by, decided_by, decided_at, pair_id, flow_class)
        values (m.org_id, v_cash, 'transfer_in', m.amount, m.on_date, 'confirmed', m.proof, concat_ws(' · ', a.name || ' 交回现金', m.note), m.created_by, app.uid(), now(), v_pair, '公户交回');
      end if;
    end if;
  end if;
  perform app.audit(m.org_id, 'decide_move', 'cash_moves', p_move, jsonb_build_object('status', v_status));
  return v_status;
end $$;

-- 2) 持有人自己记代付（手机上：金额 / 日期 / 事项 / 凭证；不选账户、不选分类）
create or replace function app.holder_expense(p_org uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare me uuid := app.current_employee(p_org); v_holder uuid := coalesce(nullif(p->>'holder_id', '')::uuid, app.current_employee(p_org)); a app.cash_accounts; v_id uuid; v_amt numeric := (p->>'amount')::numeric;
begin
  if not app.is_member(p_org) then raise exception 'FORBIDDEN'; end if;
  if v_holder is distinct from me then perform app.require_role(p_org, 'finance'); end if;   -- 财务可以替他补记
  select * into a from app.cash_accounts where org_id = p_org and active and is_public and holder_employee_id = v_holder
    order by (kind = 'cash') desc, sort nulls last, name limit 1;
  if a.id is null then raise exception 'FORBIDDEN: 只有手里拿着公司钱的人（公户持有人）才能记代付'; end if;
  if v_amt is null or v_amt <= 0 then raise exception 'VALIDATION: 金额要大于 0'; end if;
  if coalesce(trim(p->>'note'), '') = '' then raise exception 'VALIDATION: 写清楚这笔钱花在哪'; end if;
  if coalesce(p->>'proof', '') = '' then raise exception 'VALIDATION: 没有凭证不能记'; end if;
  insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status, proof, note, created_by, staff_id)
  values (p_org, a.id, 'expense', v_amt, coalesce((p->>'on')::date, current_date), 'pending', p->>'proof', trim(p->>'note'), app.uid(), v_holder) returning id into v_id;
  perform app.audit(p_org, 'holder_expense', 'cash_moves', v_id, jsonb_build_object('amount', v_amt));
  return v_id;
end $$;

-- 财务核对持有人的代付：选好分类 = 生效（从他欠公司的钱里减）；不认 = 写原因
create or replace function app.verify_holder_expense(p_move uuid, p_ok boolean, p jsonb default '{}')
returns text language plpgsql security definer set search_path = app, public as $$
declare m app.cash_moves; a app.cash_accounts; v_biz text := nullif(trim(p->>'biz'), ''); v_flow text := nullif(trim(p->>'flow'), ''); v_cat text := nullif(trim(p->>'category'), '');
begin
  select * into m from app.cash_moves where id = p_move for update;
  select * into a from app.cash_accounts where id = m.account_id;
  perform app.require_role(m.org_id, 'finance');
  if m.kind <> 'expense' or not coalesce(a.is_public, false) then raise exception 'BAD_STATE: 这不是持有人代付的支出'; end if;
  if m.status <> 'pending' then raise exception 'BAD_STATE: 这一笔已经处理过了'; end if;
  if m.created_by = app.uid() and not app.has_role(m.org_id, array['admin']::app.role_name[]) then raise exception 'FORBIDDEN: 自己记的代付不能自己核对'; end if;
  if not p_ok then
    if coalesce(trim(p->>'note'), '') = '' then raise exception 'VALIDATION: 不认要写原因'; end if;
    update app.cash_moves set status = 'rejected', decided_by = app.uid(), decided_at = now(), decide_note = trim(p->>'note') where id = p_move;
    return 'rejected';
  end if;
  if v_biz is null or v_flow is null then raise exception 'VALIDATION: 要选业务板块和收支大类'; end if;
  if v_flow = '运营费用' and v_cat is null then raise exception 'VALIDATION: 运营费用要选科目'; end if;
  update app.cash_moves set status = 'approved', biz_type = v_biz, flow_class = v_flow, category = v_cat, decided_by = app.uid(), decided_at = now(), decide_note = nullif(trim(p->>'note'), '') where id = p_move;
  perform app.audit(m.org_id, 'verify_holder_expense', 'cash_moves', p_move, jsonb_build_object('biz', v_biz, 'flow', v_flow, 'category', v_cat));
  return 'approved';
end $$;

-- 3) 员工借款：借出（公司账户真的出一笔，不算费用）/ 交现金还 / 工资里扣
create table if not exists app.staff_loans (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.orgs(id),
  employee_id uuid not null references app.employees(id),
  kind text not null check (kind in ('lend', 'repay_cash', 'repay_payroll')),
  amount numeric not null check (amount > 0),          -- 一律正数；lend 记加，repay_* 记减
  on_date date not null default current_date,
  move_id uuid references app.cash_moves(id),
  payroll_month date,
  note text,
  created_by uuid, created_at timestamptz not null default now()
);
alter table app.staff_loans enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'app' and tablename = 'staff_loans' and policyname = 'read_loans') then
    create policy read_loans on app.staff_loans for select using (app.is_member(org_id) and (app.has_role(org_id, array['admin', 'finance']::app.role_name[]) or employee_id = app.current_employee(org_id)));
  end if;
end $$;

create or replace function app.loan_balance(p_emp uuid) returns numeric language sql stable security definer set search_path = app, public as $$
  select coalesce(sum(case when kind = 'lend' then amount else -amount end), 0) from app.staff_loans where employee_id = p_emp
$$;

create or replace function app.lend_staff(p_emp uuid, p_account uuid, p_amount numeric, p_on date, p_proof text, p_note text default null)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare a app.cash_accounts; e app.employees; v_move uuid; v_id uuid;
begin
  select * into a from app.cash_accounts where id = p_account; select * into e from app.employees where id = p_emp;
  if a.id is null or e.id is null or e.org_id <> a.org_id then raise exception 'VALIDATION: 账户或员工不对'; end if;
  perform app.require_role(a.org_id, 'admin');     -- 借钱给员工只有中方能定
  if a.is_public then raise exception 'VALIDATION: 借款要从公司自己的账户出'; end if;
  if coalesce(p_amount, 0) <= 0 then raise exception 'VALIDATION: 金额要大于 0'; end if;
  if coalesce(p_proof, '') = '' then raise exception 'VALIDATION: 借款要有凭证（借条 / 转账截图）'; end if;
  insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status, proof, note, created_by, decided_by, decided_at, flow_class, staff_id)
  values (a.org_id, p_account, 'expense', p_amount, coalesce(p_on, current_date), 'approved', p_proof, concat_ws(' · ', '借给 ' || e.short_name, p_note), app.uid(), app.uid(), now(), '员工借款', p_emp) returning id into v_move;
  insert into app.staff_loans (org_id, employee_id, kind, amount, on_date, move_id, note, created_by)
  values (a.org_id, p_emp, 'lend', p_amount, coalesce(p_on, current_date), v_move, p_note, app.uid()) returning id into v_id;
  perform app.audit(a.org_id, 'lend_staff', 'staff_loans', v_id, jsonb_build_object('employee', p_emp, 'amount', p_amount));
  return v_id;
end $$;

create or replace function app.repay_staff_cash(p_emp uuid, p_account uuid, p_amount numeric, p_on date, p_proof text, p_note text default null)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare a app.cash_accounts; e app.employees; v_move uuid; v_id uuid; v_bal numeric;
begin
  select * into a from app.cash_accounts where id = p_account; select * into e from app.employees where id = p_emp;
  if a.id is null or e.id is null or e.org_id <> a.org_id then raise exception 'VALIDATION: 账户或员工不对'; end if;
  perform app.require_role(a.org_id, 'finance');
  if a.is_public then raise exception 'VALIDATION: 还款要进公司自己的账户'; end if;
  v_bal := app.loan_balance(p_emp);
  if coalesce(p_amount, 0) <= 0 then raise exception 'VALIDATION: 金额要大于 0'; end if;
  if p_amount > v_bal then raise exception 'VALIDATION: 他现在只欠借款 %，还不了 %', v_bal, p_amount; end if;
  if coalesce(p_proof, '') = '' then raise exception 'VALIDATION: 还款要有凭证'; end if;
  insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status, payer, proof, note, created_by, flow_class, staff_id)
  values (a.org_id, p_account, 'deposit', p_amount, coalesce(p_on, current_date), 'other_income', e.short_name, p_proof, concat_ws(' · ', e.short_name || ' 还借款', p_note), app.uid(), '员工还款', p_emp) returning id into v_move;
  insert into app.staff_loans (org_id, employee_id, kind, amount, on_date, move_id, note, created_by)
  values (a.org_id, p_emp, 'repay_cash', p_amount, coalesce(p_on, current_date), v_move, p_note, app.uid()) returning id into v_id;
  perform app.audit(a.org_id, 'repay_staff_cash', 'staff_loans', v_id, jsonb_build_object('employee', p_emp, 'amount', p_amount));
  return v_id;
end $$;

-- 工资里扣：这个月工资表里他那一行的「扣款」加这么多、实发少这么多；公司账户不另记流水
create or replace function app.repay_staff_payroll(p_org uuid, p_month date, p_emp uuid, p_amount numeric, p_note text default null)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare v_id uuid; v_bal numeric; m date := date_trunc('month', p_month)::date; n int;
begin
  perform app.require_role(p_org, 'admin');
  v_bal := app.loan_balance(p_emp);
  if coalesce(p_amount, 0) <= 0 then raise exception 'VALIDATION: 金额要大于 0'; end if;
  if p_amount > v_bal then raise exception 'VALIDATION: 他现在只欠借款 %，扣不了 %', v_bal, p_amount; end if;
  update app.payroll set deduction = coalesce(deduction, 0) + p_amount, net = coalesce(net, 0) - p_amount
    where org_id = p_org and month = m and employee_id = p_emp;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'VALIDATION: % 的工资表里还没有他这一行，先开工资表', to_char(m, 'YYYY-MM'); end if;
  insert into app.staff_loans (org_id, employee_id, kind, amount, on_date, payroll_month, note, created_by)
  values (p_org, p_emp, 'repay_payroll', p_amount, current_date, m, coalesce(p_note, to_char(m, 'YYYY-MM') || ' 工资里扣'), app.uid()) returning id into v_id;
  perform app.audit(p_org, 'repay_staff_payroll', 'staff_loans', v_id, jsonb_build_object('employee', p_emp, 'amount', p_amount, 'month', m));
  return v_id;
end $$;

revoke all on function app.holder_expense(uuid, jsonb), app.verify_holder_expense(uuid, boolean, jsonb), app.loan_balance(uuid),
  app.lend_staff(uuid, uuid, numeric, date, text, text), app.repay_staff_cash(uuid, uuid, numeric, date, text, text), app.repay_staff_payroll(uuid, date, uuid, numeric, text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on app.staff_loans to authenticated;
    grant execute on function app.holder_expense(uuid, jsonb), app.verify_holder_expense(uuid, boolean, jsonb), app.loan_balance(uuid),
      app.lend_staff(uuid, uuid, numeric, date, text, text), app.repay_staff_cash(uuid, uuid, numeric, date, text, text), app.repay_staff_payroll(uuid, date, uuid, numeric, text) to authenticated;
  end if;
end $$;
