-- 0174（12-21 Frank，待改 647）：到货一条链 —— 派人提货 → 提货（对接人 / 垫付）→ 下推送货单（Yango）→ 收货（每批点箱数 + 照片 + 放哪）
--   → 付运费（自动生成流水，分类按「自动记账规则」）→ 入库（必须先有标准箱单）→ 入库确认成本（每片总物流成本中方手填、必填）→ 箱单发仓管。
-- 另外：自动记账规则（改要解锁 + 确认，留痕）、单笔流水改分类、FOB 借本地库存（调拨）/ 到货先还、订单分 本地 / FOB。
-- 只加不删：新表、新列、新函数；pay_ship_freight 换成按规则分类（行为不变，默认分类和以前一样）。

-- ───────── 1 表 ─────────
create table if not exists app.arrivals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.orgs(id),
  no text not null,
  status text not null default 'assigned' check (status in ('assigned', 'picking', 'dispatched', 'received', 'paid', 'stocked', 'cancelled')),
  picker_emp uuid references app.employees(id),          -- 提货人（现在是 Roland）
  receiver_emp uuid references app.employees(id),        -- 收货人（Joseph 或指定的人）
  pickup_info text, pickup_files jsonb not null default '[]', pickup_by_phone boolean not null default false,   -- 中方给的提货信息：文字 / 附件 / 只是电话通知
  contact text, contact_phone text, picked_on date,      -- 提货人在物流公司填
  vehicle text, driver_phone text, vehicle_amount numeric, vehicle_shot text, vehicle_payer text, dispatched_at timestamptz,   -- 送货单
  received_at timestamptz,
  fees_done_at timestamptz, fees_done_by uuid, fees_note text,
  stocked_at timestamptz,
  note text, cancel_note text,
  created_by uuid, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (org_id, no));
create index if not exists ix_arrivals_org on app.arrivals (org_id, status);

create table if not exists app.arrival_lots (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.orgs(id),
  arrival_id uuid not null references app.arrivals(id) on delete cascade,
  po_id uuid not null references app.purchase_orders(id),
  boxes_expected int, pcs_expected int,                  -- 派单时：这批应到几箱 / 几片
  boxes_loaded int,                                      -- 提货人：装上车几箱
  boxes_got int, photo text, bin_hint text, got_at timestamptz, got_by uuid,   -- 收货人：实收几箱、一张照片、放在哪
  receipt_id uuid references app.po_receipts(id), stocked_at timestamptz,
  sort int not null default 0,
  unique (arrival_id, po_id));
create index if not exists ix_arrival_lots_po on app.arrival_lots (po_id);
create index if not exists ix_arrival_lots_receipt on app.arrival_lots (receipt_id);

create table if not exists app.arrival_fees (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.orgs(id),
  arrival_id uuid not null references app.arrivals(id) on delete cascade,
  lot_id uuid references app.arrival_lots(id) on delete cascade,     -- 空 = 整车的，按片数分到各批
  kind text not null check (kind in ('intl', 'local', 'handling')),   -- 国际物流费 / 本地物流费（车）/ 搬运·帮忙费（算进本地物流）
  amount numeric not null check (amount > 0), currency text not null default 'XOF', rate numeric, amount_xof numeric not null,
  payer text not null check (payer in ('holder', 'company')),
  holder_emp uuid references app.employees(id), account_id uuid references app.cash_accounts(id), paid_by_emp uuid references app.employees(id),
  status text not null default 'paid' check (status in ('to_pay', 'paid', 'void')),
  payee text, proof text, note text, on_date date not null default current_date,
  move_id uuid references app.cash_moves(id), scene text,
  void_note text, created_by uuid, created_at timestamptz not null default now());
create index if not exists ix_arrival_fees_arr on app.arrival_fees (arrival_id);
create index if not exists ix_arrival_fees_move on app.arrival_fees (move_id);

-- FOB 借本地库存（货没到、拿本地先顶）：LA / 9S → FOB 仓，挂在那个 FOB 项目上；FOB 货到了先还
create table if not exists app.fob_loans (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.orgs(id),
  project_id uuid not null references app.fob_projects(id),
  product_id uuid not null references app.products(id),
  warehouse_id uuid not null references app.warehouses(id),   -- 从哪个本地仓借的（还回这里）
  qty int not null check (qty > 0), returned int not null default 0,
  note text, kd_done boolean not null default false,
  created_by uuid, created_at timestamptz not null default now());
create index if not exists ix_fob_loans_proj on app.fob_loans (project_id);
create table if not exists app.fob_loan_returns (
  id uuid primary key default gen_random_uuid(),
  loan_id uuid not null references app.fob_loans(id) on delete cascade,
  qty int not null check (qty > 0), auto boolean not null default false, receipt_id uuid references app.po_receipts(id),
  note text, kd_done boolean not null default false, created_by uuid, created_at timestamptz not null default now());
create index if not exists ix_fob_loan_returns_loan on app.fob_loan_returns (loan_id);

alter table app.po_boxes add column if not exists weight_kg numeric;
-- 订单分本地 / FOB：金蝶来的人民币期初欠款都是 FOB 单（12-09 认的），订单页只放本地的
alter table app.deals add column if not exists biz_line text not null default 'local';
update app.deals set biz_line = 'fob' where kind = 'opening' and currency::text = 'CNY' and biz_line = 'local';

alter table app.arrivals enable row level security;
alter table app.arrival_lots enable row level security;
alter table app.arrival_fees enable row level security;
alter table app.fob_loans enable row level security;
alter table app.fob_loan_returns enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'app' and tablename = 'arrivals' and policyname = 'read_arr') then
    create policy read_arr on app.arrivals for select using (app.is_member(org_id));
    create policy read_arr_lots on app.arrival_lots for select using (app.is_member(org_id));
    -- 运费金额：中方 / 财务 / 仓库主管，或者这笔是他自己垫的 / 他自己记的
    create policy read_arr_fees on app.arrival_fees for select using (app.is_member(org_id) and (app.has_role(org_id, array['admin', 'finance', 'manager']::app.role_name[])
      or holder_emp = app.current_employee(org_id) or created_by = app.uid()));
    create policy read_fob_loans on app.fob_loans for select using (app.is_member(org_id));
    create policy read_fob_loan_returns on app.fob_loan_returns for select using (exists (select 1 from app.fob_loans l where l.id = loan_id and app.is_member(l.org_id)));
  end if;
end $$;

-- ───────── 2 自动记账规则 ─────────
-- 自动生成的流水按「场景」带分类；默认在这里，中方改过的存 org_settings post_rules（改要解锁 + 确认页，见前端 PostRules）
create or replace function app.post_rule_defaults() returns jsonb language sql immutable as $$
  select '{
    "arr_intl":     {"label": "到货 · 国际物流费", "biz": "备件", "flow": "采购支出", "category": "国际物流费"},
    "arr_local":    {"label": "到货 · 本地物流费（提货车）", "biz": "备件", "flow": "采购支出", "category": "本地物流费"},
    "arr_handling": {"label": "到货 · 搬运 / 帮忙费", "biz": "备件", "flow": "采购支出", "category": "本地物流费"},
    "fob_advance":  {"label": "FOB 代垫运费（向客户收回）", "biz": "备件", "flow": "代垫运费", "category": null},
    "ship_freight": {"label": "发货运费（我们出）", "biz": "备件", "flow": "运营费用", "category": "本地物流费"}
  }'::jsonb $$;

create or replace function app.post_rule(p_org uuid, p_scene text) returns jsonb
language sql stable security definer set search_path = app, public as $$
  select coalesce(app.post_rule_defaults()->p_scene, '{}'::jsonb)
    || coalesce((select value->p_scene from app.org_settings where org_id = p_org and key = 'post_rules'), '{}'::jsonb) $$;

create or replace function app.post_rules(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = app, public as $$
declare d jsonb := app.post_rule_defaults(); k text; o jsonb := '{}';
begin
  if not app.is_member(p_org) then raise exception 'PERMISSION_DENIED'; end if;
  for k in select jsonb_object_keys(d) loop o := o || jsonb_build_object(k, app.post_rule(p_org, k)); end loop;
  return o;
end $$;

create or replace function app.post_rule_set(p_org uuid, p_scene text, p jsonb, p_reason text) returns void
language plpgsql security definer set search_path = app, public as $$
declare v_old jsonb; v_all jsonb; v_new jsonb;
begin
  perform app.require_role(p_org, 'admin');
  if not (app.post_rule_defaults() ? p_scene) then raise exception 'VALIDATION: 没有这个场景'; end if;
  if coalesce(trim(p->>'biz'), '') = '' or coalesce(trim(p->>'flow'), '') = '' then raise exception 'VALIDATION: 业务板块和收支大类都要选'; end if;
  if trim(p->>'flow') = '运营费用' and coalesce(trim(p->>'category'), '') = '' then raise exception 'VALIDATION: 运营费用要选科目'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'VALIDATION: 改规则要写一句为什么'; end if;
  v_old := app.post_rule(p_org, p_scene);
  v_new := jsonb_build_object('biz', trim(p->>'biz'), 'flow', trim(p->>'flow'), 'category', nullif(trim(p->>'category'), ''));
  select value into v_all from app.org_settings where org_id = p_org and key = 'post_rules';
  v_all := coalesce(v_all, '{}') || jsonb_build_object(p_scene, v_new);
  insert into app.org_settings values (p_org, 'post_rules', v_all, app.uid(), now())
  on conflict (org_id, key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();
  perform app.audit(p_org, 'post_rule_set', 'org_settings', null, jsonb_build_object('scene', p_scene, 'label', v_old->>'label', 'old', v_old - 'label', 'new', v_new, 'reason', trim(p_reason)));
end $$;

-- 单笔流水改分类（从「看流水」进去改；留痕）
create or replace function app.move_reclass(p_move uuid, p jsonb) returns void
language plpgsql security definer set search_path = app, public as $$
declare m app.cash_moves;
begin
  select * into m from app.cash_moves where id = p_move for update;
  if m.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(m.org_id, 'finance');
  if coalesce(trim(p->>'biz'), '') = '' or coalesce(trim(p->>'flow'), '') = '' then raise exception 'VALIDATION: 业务板块和收支大类都要选'; end if;
  if trim(p->>'flow') = '运营费用' and coalesce(trim(p->>'category'), '') = '' then raise exception 'VALIDATION: 运营费用要选科目'; end if;
  if coalesce(trim(p->>'reason'), '') = '' then raise exception 'VALIDATION: 写一句为什么改'; end if;
  update app.cash_moves set biz_type = trim(p->>'biz'), flow_class = trim(p->>'flow'), category = nullif(trim(p->>'category'), '') where id = p_move;
  perform app.audit(m.org_id, 'move_reclass', 'cash_moves', p_move, jsonb_build_object('old', jsonb_build_object('biz', m.biz_type, 'flow', m.flow_class, 'category', m.category),
    'new', p - 'reason', 'reason', trim(p->>'reason')));
end $$;

-- 「看流水 ›」：一笔流水的全貌（中方 / 财务；或者这笔是他自己的代付）
create or replace function app.move_peek(p_move uuid) returns jsonb
language plpgsql stable security definer set search_path = app, public as $$
declare m app.cash_moves; a app.cash_accounts; r jsonb;
begin
  select * into m from app.cash_moves where id = p_move;
  if m.id is null then raise exception 'NOT_FOUND: 这笔流水不在了'; end if;
  if not (app.has_role(m.org_id, array['finance']::app.role_name[]) or coalesce(m.staff_id = app.current_employee(m.org_id), false) or m.created_by = app.uid()) then
    raise exception 'PERMISSION_DENIED: 只有中方 / 财务能看这笔流水'; end if;
  select * into a from app.cash_accounts where id = m.account_id;
  select jsonb_build_object('id', m.id, 'kind', m.kind, 'amount', m.amount, 'currency', a.currency, 'account', a.name, 'is_public', a.is_public,
    'on_date', m.on_date, 'status', m.status, 'biz', m.biz_type, 'flow', m.flow_class, 'category', m.category, 'note', m.note, 'ref', m.ref,
    'has_proof', m.proof is not null, 'created_at', m.created_at,
    'created_by', (select coalesce(e.short_name, e.full_name) from app.members mm join app.employees e on e.id = mm.employee_id where mm.user_id = m.created_by and mm.org_id = m.org_id limit 1),
    'staff', (select coalesce(e.short_name, e.full_name) from app.employees e where e.id = m.staff_id),
    'decided_at', m.decided_at, 'decide_note', m.decide_note,
    'arrival', (select jsonb_build_object('id', ar.id, 'no', ar.no, 'kind', f.kind, 'scene', f.scene) from app.arrival_fees f join app.arrivals ar on ar.id = f.arrival_id where f.move_id = m.id limit 1),
    'shipment', (select jsonb_build_object('out_no', s.out_no, 'deal_id', s.deal_id) from app.shipments s where s.freight_move_id = m.id limit 1))
  into r;
  return r;
end $$;
create or replace function app.move_proof(p_move uuid) returns text
language plpgsql stable security definer set search_path = app, public as $$
declare m app.cash_moves;
begin
  select * into m from app.cash_moves where id = p_move;
  if m.id is null then return null; end if;
  if not (app.has_role(m.org_id, array['finance']::app.role_name[]) or coalesce(m.staff_id = app.current_employee(m.org_id), false) or m.created_by = app.uid()) then raise exception 'PERMISSION_DENIED'; end if;
  return m.proof;
end $$;

-- 发货运费（我们出）：分类按规则 'ship_freight'（默认和以前一样：备件 / 运营费用 / 本地物流费）
create or replace function app.pay_ship_freight(p_shipment uuid, p_account uuid, p_amount numeric, p_proof text)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare s app.shipments; d app.deals; a app.cash_accounts; v_mv uuid; r jsonb;
begin
  select * into s from app.shipments where id = p_shipment for update;
  if s.id is null then raise exception 'NOT_FOUND'; end if;
  select * into d from app.deals where id = s.deal_id;
  perform app.require_role(d.org_id, 'finance');
  if coalesce(s.freight_bearer, 'customer') = 'customer' then raise exception 'BAD_STATE: 这批运费是客户出，不用我们付'; end if;
  if s.freight_paid_at is not null then raise exception 'BAD_STATE: 运费已经付过了'; end if;
  select * into a from app.cash_accounts where id = p_account and org_id = d.org_id;
  if a.id is null then raise exception 'VALIDATION: 选从哪个账户付'; end if;
  if coalesce(p_amount, 0) <= 0 then raise exception 'VALIDATION: 金额要大于 0'; end if;
  if coalesce(p_proof, '') = '' then raise exception 'VALIDATION: 要传支付截图'; end if;
  r := app.post_rule(d.org_id, 'ship_freight');
  insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status, category, customer_id, proof, note, created_by, decided_by, decided_at, biz_type, flow_class, ref)
  values (d.org_id, p_account, 'expense', p_amount, current_date, 'approved', r->>'category', d.customer_id, p_proof, '发货运费 ' || s.out_no || ' · ' || d.biz_no, app.uid(), app.uid(), now(), r->>'biz', r->>'flow', 'ship:' || s.id)
  returning id into v_mv;
  update app.shipments set freight_amount = p_amount, freight_account_id = p_account, freight_proof = p_proof, freight_paid_at = now(), freight_paid_by = app.uid(), freight_move_id = v_mv where id = p_shipment;
  perform app.deal_event(d.id, 'freight_paid', jsonb_build_object('out_no', s.out_no, 'amount', p_amount, 'move_id', v_mv));
  return v_mv;
end $$;

-- ───────── 3 到货单 ─────────
create or replace function app.arr_emp_ok(p_org uuid, p_emp uuid) returns boolean language sql stable security definer set search_path = app, public as $$
  select coalesce(p_emp = app.current_employee(p_org), false) $$;

-- 这批（采购单）这次应到几箱 / 几片：有箱单 = 在途的箱；没有 = 采购单上写的箱数 + 没收的片数
create or replace function app.po_left(p_po uuid, out boxes int, out pcs int) language sql stable security definer set search_path = app, public as $$
  select coalesce(nullif((select count(distinct box_no) from app.po_boxes b where b.po_id = p_po and b.status = 'transit'), 0), (select p.boxes from app.purchase_orders p where p.id = p_po))::int,
    coalesce(nullif((select sum(b.qty) from app.po_boxes b where b.po_id = p_po and b.status = 'transit'), 0), (select sum(greatest(l.qty - l.qty_received - l.closed_qty, 0)) from app.po_lines l where l.po_id = p_po))::int $$;

create or replace function app.arrival_create(p_org uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = app, public as $$
declare v_id uuid; x jsonb; po app.purchase_orders; v_pk uuid := nullif(p->>'picker_emp', '')::uuid; v_rc uuid := nullif(p->>'receiver_emp', '')::uuid; n int := 0; v_left record;
begin
  perform app.require_role(p_org, 'admin', 'manager');
  if jsonb_array_length(coalesce(p->'pos', '[]')) = 0 then raise exception 'VALIDATION: 要选提哪几批（采购单）'; end if;
  if v_pk is null or not exists (select 1 from app.employees where id = v_pk and org_id = p_org) then raise exception 'VALIDATION: 要选谁去提货'; end if;
  if v_rc is not null and not exists (select 1 from app.employees where id = v_rc and org_id = p_org) then raise exception 'VALIDATION: 收货人不对'; end if;
  if coalesce(trim(p->>'info'), '') = '' and jsonb_array_length(coalesce(p->'files', '[]')) = 0 and not coalesce((p->>'by_phone')::boolean, false) then
    raise exception 'VALIDATION: 提货信息要给：贴消息、传附件，或者勾「物流公司电话通知」'; end if;
  insert into app.arrivals (org_id, no, picker_emp, receiver_emp, pickup_info, pickup_files, pickup_by_phone, note, created_by)
  values (p_org, app.next_doc_no(p_org, 'ARV'), v_pk, v_rc, nullif(trim(p->>'info'), ''), coalesce(p->'files', '[]'), coalesce((p->>'by_phone')::boolean, false), nullif(trim(p->>'note'), ''), app.uid())
  returning id into v_id;
  for x in select * from jsonb_array_elements(p->'pos') loop
    select * into po from app.purchase_orders where id = (x->>'po_id')::uuid and org_id = p_org;
    if po.id is null then raise exception 'VALIDATION: 采购单不对'; end if;
    if po.status = 'closed' then raise exception 'BAD_STATE: % 已经收完了', po.po_no; end if;
    if exists (select 1 from app.arrival_lots l join app.arrivals a on a.id = l.arrival_id where l.po_id = po.id and l.receipt_id is null and a.status not in ('stocked', 'cancelled')) then
      raise exception 'BAD_STATE: % 已经在另一张到货单里，还没入库', po.po_no; end if;
    select * into v_left from app.po_left(po.id);
    insert into app.arrival_lots (org_id, arrival_id, po_id, boxes_expected, pcs_expected, sort)
    values (p_org, v_id, po.id, coalesce(nullif(x->>'boxes', '')::int, v_left.boxes), v_left.pcs, n);
    n := n + 1;
  end loop;
  perform app.audit(p_org, 'arrival_create', 'arrivals', v_id, p - 'files');
  return v_id;
end $$;

create or replace function app.arrival_get(p_id uuid, out a app.arrivals) language plpgsql stable security definer set search_path = app, public as $$
begin
  select * into a from app.arrivals where id = p_id;
  if a.id is null then raise exception 'NOT_FOUND: 到货单不在了'; end if;
end $$;

-- 提货人在物流公司：对接人 / 电话 / 提货日期（可以先存，随时改）
create or replace function app.arrival_pickup(p_id uuid, p jsonb) returns void
language plpgsql security definer set search_path = app, public as $$
declare a app.arrivals := app.arrival_get(p_id);
begin
  if not (app.arr_emp_ok(a.org_id, a.picker_emp) or app.has_role(a.org_id, array['admin', 'manager']::app.role_name[])) then raise exception 'PERMISSION_DENIED: 只有提货人能填'; end if;
  if a.status not in ('assigned', 'picking') then raise exception 'BAD_STATE: 送货单已经下推了'; end if;
  if coalesce(trim(p->>'contact'), '') = '' then raise exception 'VALIDATION: 写物流公司对接人'; end if;
  update app.arrivals set contact = trim(p->>'contact'), contact_phone = nullif(trim(p->>'contact_phone'), ''), picked_on = coalesce(nullif(p->>'picked_on', '')::date, current_date),
    status = 'picking', updated_at = now() where id = p_id;
  perform app.audit(a.org_id, 'arrival_pickup', 'arrivals', p_id, p);
end $$;

-- 一笔运费 → 生成流水（中方 / 王振宇 / 汪波从公司账户付 = 直接记；提货人垫付 = 记在他的公户上，等中方核对后从他欠公司的钱里减）
create or replace function app.arr_fee_move(f app.arrival_fees, a app.arrivals) returns uuid
language plpgsql security definer set search_path = app, public as $$
declare r jsonb := app.post_rule(a.org_id, f.scene); v_mv uuid; v_note text; v_pos text; s app.cash_settings; acc app.cash_accounts; v_status text;
begin
  select string_agg(po.po_no, ' / ' order by l.sort) into v_pos from app.arrival_lots l join app.purchase_orders po on po.id = l.po_id
    where l.arrival_id = a.id and (f.lot_id is null or l.id = f.lot_id);
  v_note := '到货 ' || a.no || ' · ' || coalesce(v_pos, '') || ' · ' || coalesce(r->>'label', f.kind) || coalesce(' · ' || f.payee, '') || coalesce(' · ' || f.note, '');
  if f.payer = 'holder' then
    v_mv := app.holder_expense(a.org_id, jsonb_build_object('holder_id', f.holder_emp, 'amount', f.amount, 'on', f.on_date, 'note', v_note, 'proof', f.proof));
    update app.cash_moves set biz_type = r->>'biz', flow_class = r->>'flow', category = r->>'category', ref = 'arrival:' || f.id where id = v_mv;
  else
    select * into acc from app.cash_accounts where id = f.account_id;
    insert into app.cash_settings (org_id) values (a.org_id) on conflict do nothing;
    select * into s from app.cash_settings where org_id = a.org_id;
    v_status := case when app.has_role(a.org_id, array['admin']::app.role_name[]) or (f.amount <= s.expense_approval_over and s.expense_approval_over > 0) then 'approved' else 'pending' end;
    insert into app.cash_moves (org_id, account_id, kind, amount, on_date, status, category, proof, note, created_by, biz_type, flow_class, staff_id, ref, decided_by, decided_at)
    values (a.org_id, f.account_id, 'expense', f.amount, f.on_date, v_status, r->>'category', f.proof, v_note, app.uid(), r->>'biz', r->>'flow', f.paid_by_emp, 'arrival:' || f.id,
      case when v_status = 'approved' then app.uid() end, case when v_status = 'approved' then now() end)
    returning id into v_mv;
  end if;
  update app.arrival_fees set move_id = v_mv where id = f.id;
  return v_mv;
end $$;

create or replace function app.arr_scene(p_kind text, p_lot uuid) returns text language sql stable security definer set search_path = app, public as $$
  select case when p_lot is not null and (select po.purpose from app.arrival_lots l join app.purchase_orders po on po.id = l.po_id where l.id = p_lot) = 'fob' then 'fob_advance'
    else 'arr_' || p_kind end $$;

create or replace function app.arrival_fee_add(p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare a app.arrivals := app.arrival_get(p_id); f app.arrival_fees; v_kind text := p->>'kind'; v_payer text := coalesce(nullif(p->>'payer', ''), 'company');
  v_amt numeric := nullif(p->>'amount', '')::numeric; v_lot uuid := nullif(p->>'lot_id', '')::uuid; acc app.cash_accounts; v_rate numeric; v_cur text := 'XOF';
  v_status text := case when coalesce((p->>'to_pay')::boolean, false) then 'to_pay' else 'paid' end; v_holder uuid; v_mv uuid;
begin
  if a.status in ('stocked', 'cancelled') then raise exception 'BAD_STATE: 这张到货单已经入库 / 作废，不能再加运费'; end if;
  if v_kind not in ('intl', 'local', 'handling') then raise exception 'VALIDATION: 选是哪一种：国际物流费 / 本地物流费 / 搬运·帮忙费'; end if;
  if coalesce(v_amt, 0) <= 0 then raise exception 'VALIDATION: 金额要大于 0'; end if;
  if v_lot is not null and not exists (select 1 from app.arrival_lots where id = v_lot and arrival_id = p_id) then raise exception 'VALIDATION: 批次不对'; end if;
  if v_payer = 'holder' then
    v_holder := coalesce(nullif(p->>'holder_emp', '')::uuid, app.current_employee(a.org_id));
    if v_holder is distinct from app.current_employee(a.org_id) then perform app.require_role(a.org_id, 'finance'); end if;
    select * into acc from app.cash_accounts where org_id = a.org_id and active and is_public and holder_employee_id = v_holder order by (kind = 'cash') desc, sort nulls last, name limit 1;
    if acc.id is null then raise exception 'VALIDATION: 他手里没有公司的钱（没有公户），不能记垫付；改成公司付'; end if;
    v_cur := acc.currency; v_status := 'paid';
  else
    -- 送货单那步：提货人登记「车费到了公司付」（应付没付）不用财务权限；真付钱一律财务 / 中方
    if not (v_status = 'to_pay' and app.arr_emp_ok(a.org_id, a.picker_emp)) then perform app.require_role(a.org_id, 'finance'); end if;
    if v_status = 'paid' then
      select * into acc from app.cash_accounts where id = nullif(p->>'account_id', '')::uuid and org_id = a.org_id and active;
      if acc.id is null then raise exception 'VALIDATION: 选从哪个账户付'; end if;
      v_cur := acc.currency;
    else v_cur := coalesce(nullif(p->>'currency', ''), 'XOF'); end if;
  end if;
  if v_status = 'paid' and coalesce(p->>'proof', '') = '' then raise exception 'VALIDATION: 付了的要传凭证（截图 / 收据）'; end if;
  v_rate := case when v_cur = 'XOF' then 1 else coalesce(nullif(p->>'rate', '')::numeric, case when v_cur = 'USD' then app.usd_xof_at(a.org_id, current_date) end) end;
  if coalesce(v_rate, 0) <= 0 then raise exception 'VALIDATION: % 要填汇率（1 % = 多少西法）', v_cur, v_cur; end if;
  insert into app.arrival_fees (org_id, arrival_id, lot_id, kind, amount, currency, rate, amount_xof, payer, holder_emp, account_id, paid_by_emp, status, payee, proof, note, on_date, scene, created_by)
  values (a.org_id, p_id, v_lot, v_kind, v_amt, v_cur, v_rate, round(v_amt * v_rate), v_payer, v_holder, acc.id, coalesce(nullif(p->>'paid_by_emp', '')::uuid, case when v_payer = 'company' then app.current_employee(a.org_id) end),
    v_status, nullif(trim(p->>'payee'), ''), nullif(p->>'proof', ''), nullif(trim(p->>'note'), ''), coalesce(nullif(p->>'on_date', '')::date, current_date), app.arr_scene(v_kind, v_lot), app.uid())
  returning * into f;
  if v_status = 'paid' then v_mv := app.arr_fee_move(f, a); end if;
  update app.arrivals set updated_at = now() where id = p_id;
  perform app.audit(a.org_id, 'arrival_fee_add', 'arrival_fees', f.id, jsonb_build_object('arrival', a.no, 'kind', v_kind, 'amount', v_amt, 'currency', v_cur, 'payer', v_payer, 'status', v_status));
  return jsonb_build_object('fee_id', f.id, 'move_id', v_mv, 'status', v_status);
end $$;

-- 应付没付的（例：Yango 到了公司付）→ 付掉
create or replace function app.arrival_fee_pay(p_fee uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = app, public as $$
declare f app.arrival_fees; a app.arrivals; acc app.cash_accounts; v_rate numeric;
begin
  select * into f from app.arrival_fees where id = p_fee for update;
  if f.id is null then raise exception 'NOT_FOUND'; end if;
  a := app.arrival_get(f.arrival_id);
  perform app.require_role(a.org_id, 'finance');
  if f.status <> 'to_pay' then raise exception 'BAD_STATE: 这笔已经付过 / 作废了'; end if;
  select * into acc from app.cash_accounts where id = nullif(p->>'account_id', '')::uuid and org_id = a.org_id and active;
  if acc.id is null then raise exception 'VALIDATION: 选从哪个账户付'; end if;
  if coalesce(p->>'proof', '') = '' then raise exception 'VALIDATION: 要传付款凭证'; end if;
  v_rate := case when acc.currency = 'XOF' then 1 else coalesce(nullif(p->>'rate', '')::numeric, case when acc.currency = 'USD' then app.usd_xof_at(a.org_id, current_date) end) end;
  if coalesce(v_rate, 0) <= 0 then raise exception 'VALIDATION: 要填汇率'; end if;
  update app.arrival_fees set status = 'paid', account_id = acc.id, currency = acc.currency, rate = v_rate,
    amount = coalesce(nullif(p->>'amount', '')::numeric, amount), amount_xof = round(coalesce(nullif(p->>'amount', '')::numeric, amount) * v_rate),
    proof = p->>'proof', paid_by_emp = coalesce(nullif(p->>'paid_by_emp', '')::uuid, app.current_employee(a.org_id)), on_date = coalesce(nullif(p->>'on_date', '')::date, current_date)
  where id = p_fee returning * into f;
  if f.amount <= 0 then raise exception 'VALIDATION: 金额要大于 0'; end if;
  perform app.audit(a.org_id, 'arrival_fee_pay', 'arrival_fees', p_fee, jsonb_build_object('arrival', a.no, 'amount', f.amount));
  return app.arr_fee_move(f, a);
end $$;

create or replace function app.arrival_fee_void(p_fee uuid, p_note text) returns void
language plpgsql security definer set search_path = app, public as $$
declare f app.arrival_fees; a app.arrivals; m app.cash_moves;
begin
  select * into f from app.arrival_fees where id = p_fee for update;
  if f.id is null then raise exception 'NOT_FOUND'; end if;
  a := app.arrival_get(f.arrival_id);
  perform app.require_role(a.org_id, 'admin');
  if coalesce(trim(p_note), '') = '' then raise exception 'VALIDATION: 写为什么作废'; end if;
  if a.status = 'stocked' then raise exception 'BAD_STATE: 已经入库算过成本了，不能再作废运费'; end if;
  if f.move_id is not null then
    select * into m from app.cash_moves where id = f.move_id;
    if m.status not in ('pending', 'rejected') then raise exception 'BAD_STATE: 这笔钱已经记进账户了。先在资金账户里把那笔流水冲掉，再回来作废'; end if;
    update app.cash_moves set status = 'rejected', decided_by = app.uid(), decided_at = now(), decide_note = '到货运费作废：' || trim(p_note) where id = f.move_id and status = 'pending';
  end if;
  update app.arrival_fees set status = 'void', void_note = trim(p_note) where id = p_fee;
  perform app.audit(a.org_id, 'arrival_fee_void', 'arrival_fees', p_fee, jsonb_build_object('arrival', a.no, 'amount', f.amount, 'note', trim(p_note)));
end $$;

-- 下推送货单：车（Yango 摩托 / 小车 / 货车…）、司机电话、Yango 上要付的钱 + 截图、每批装了几箱
create or replace function app.arrival_dispatch(p_id uuid, p jsonb) returns void
language plpgsql security definer set search_path = app, public as $$
declare a app.arrivals := app.arrival_get(p_id); x jsonb; v_amt numeric := nullif(p->>'amount', '')::numeric; v_payer text := coalesce(nullif(p->>'payer', ''), 'company');
  v_veh text := nullif(trim(p->>'vehicle'), ''); v_self boolean;
begin
  if not (app.arr_emp_ok(a.org_id, a.picker_emp) or app.has_role(a.org_id, array['admin', 'manager']::app.role_name[])) then raise exception 'PERMISSION_DENIED: 只有提货人能下推送货单'; end if;
  if a.status not in ('assigned', 'picking') then raise exception 'BAD_STATE: 送货单已经下推过了'; end if;
  if a.contact is null then raise exception 'VALIDATION: 先填物流公司对接人'; end if;
  if v_veh is null then raise exception 'VALIDATION: 选用什么车送'; end if;
  v_self := v_veh ~ '(自己|自有|带回)';
  if not v_self then
    if coalesce(trim(p->>'driver_phone'), '') = '' then raise exception 'VALIDATION: 写司机电话'; end if;
    if coalesce(v_amt, 0) <= 0 then raise exception 'VALIDATION: 写车费（Yango 上要付多少）'; end if;
    if coalesce(p->>'shot', '') = '' then raise exception 'VALIDATION: 传 Yango 截图（或车费单据）'; end if;
  end if;
  for x in select * from jsonb_array_elements(coalesce(p->'lots', '[]')) loop
    update app.arrival_lots set boxes_loaded = nullif(x->>'boxes', '')::int where id = (x->>'lot_id')::uuid and arrival_id = p_id;
  end loop;
  if exists (select 1 from app.arrival_lots where arrival_id = p_id and boxes_loaded is null) then raise exception 'VALIDATION: 每一批写装了几箱'; end if;
  update app.arrivals set vehicle = v_veh, driver_phone = nullif(trim(p->>'driver_phone'), ''), vehicle_amount = v_amt, vehicle_shot = nullif(p->>'shot', ''),
    vehicle_payer = case when v_self then null else v_payer end, dispatched_at = now(), status = 'dispatched', updated_at = now() where id = p_id;
  if not v_self then
    perform app.arrival_fee_add(p_id, jsonb_build_object('kind', 'local', 'amount', v_amt, 'payer', v_payer, 'to_pay', v_payer = 'company', 'proof', p->>'shot', 'payee', v_veh,
      'note', coalesce('司机 ' || nullif(trim(p->>'driver_phone'), ''), '')));
  end if;
  perform app.audit(a.org_id, 'arrival_dispatch', 'arrivals', p_id, p - 'shot');
end $$;

-- 收货人：每批实收几箱 + 一张照片 + 放在哪
create or replace function app.arrival_receive_lot(p_lot uuid, p jsonb) returns void
language plpgsql security definer set search_path = app, public as $$
declare l app.arrival_lots; a app.arrivals; v_n int := nullif(p->>'boxes', '')::int;
begin
  select * into l from app.arrival_lots where id = p_lot for update;
  if l.id is null then raise exception 'NOT_FOUND'; end if;
  a := app.arrival_get(l.arrival_id);
  if not (app.arr_emp_ok(a.org_id, a.receiver_emp) or app.has_role(a.org_id, array['admin', 'manager', 'picker']::app.role_name[])) then raise exception 'PERMISSION_DENIED: 只有收货人能填'; end if;
  if a.status not in ('dispatched', 'received') then raise exception 'BAD_STATE: 送货单还没下推，货还没在路上'; end if;
  if l.receipt_id is not null then raise exception 'BAD_STATE: 这批已经入库了'; end if;
  if v_n is null or v_n < 0 then raise exception 'VALIDATION: 写实收几箱'; end if;
  if coalesce(p->>'photo', '') = '' then raise exception 'VALIDATION: 这一批拍一张照片'; end if;
  if coalesce(trim(p->>'bin'), '') = '' then raise exception 'VALIDATION: 写放在哪（库位 / 区域）'; end if;
  update app.arrival_lots set boxes_got = v_n, photo = p->>'photo', bin_hint = trim(p->>'bin'), got_at = now(), got_by = app.uid() where id = p_lot;
  if not exists (select 1 from app.arrival_lots where arrival_id = a.id and boxes_got is null) then
    update app.arrivals set status = 'received', received_at = now(), updated_at = now() where id = a.id and status = 'dispatched';
  end if;
  perform app.audit(a.org_id, 'arrival_receive_lot', 'arrival_lots', p_lot, p - 'photo');
end $$;

-- 运费都付完了（中方 / 财务）：收完货才点；还有「应付没付」的不行；一笔都没有要写原因
create or replace function app.arrival_fees_done(p_id uuid, p_note text default null) returns void
language plpgsql security definer set search_path = app, public as $$
declare a app.arrivals := app.arrival_get(p_id);
begin
  perform app.require_role(a.org_id, 'finance');
  if a.status <> 'received' then raise exception 'BAD_STATE: 收完货（每批都点了箱数）才能确认运费'; end if;
  if exists (select 1 from app.arrival_fees where arrival_id = p_id and status = 'to_pay') then raise exception 'VALIDATION: 还有应付没付的运费，先付掉'; end if;
  if not exists (select 1 from app.arrival_fees where arrival_id = p_id and status = 'paid') and coalesce(trim(p_note), '') = '' then
    raise exception 'VALIDATION: 一笔运费都没记 —— 真的没有就写一句原因'; end if;
  update app.arrivals set status = 'paid', fees_done_at = now(), fees_done_by = app.uid(), fees_note = nullif(trim(p_note), ''), updated_at = now() where id = p_id;
  perform app.audit(a.org_id, 'arrival_fees_done', 'arrivals', p_id, jsonb_build_object('note', p_note));
end $$;

-- 各批分到的运费（整车的按片数分；批里再按本地 / FOB 的片数分）
create or replace function app.arrival_alloc(p_id uuid)
returns table (lot_id uuid, po_id uuid, pcs numeric, local_pcs numeric, fob_pcs numeric, intl_fee numeric, local_fee numeric, hand_fee numeric)
language sql stable security definer set search_path = app, public as $$
  with lots as (
    select l.id, l.po_id,
      coalesce((select sum(coalesce((x->>'local_qty')::int, 0) + coalesce((x->>'fob_qty')::int, 0)) from app.po_receipts g, jsonb_array_elements(g.lines) x where g.id = l.receipt_id), l.pcs_expected, 0)::numeric as pcs,
      coalesce((select sum(coalesce((x->>'fob_qty')::int, 0)) from app.po_receipts g, jsonb_array_elements(g.lines) x where g.id = l.receipt_id),
        case po.purpose when 'fob' then l.pcs_expected when 'mixed' then round(l.pcs_expected * coalesce((select sum(fob_qty)::numeric / nullif(sum(qty), 0) from app.po_lines where po_id = l.po_id), 0)) else 0 end, 0)::numeric as fob_pcs
    from app.arrival_lots l join app.purchase_orders po on po.id = l.po_id where l.arrival_id = p_id),
  tot as (select greatest(sum(pcs), 1) as t from lots),
  fees as (select f.lot_id, f.kind, sum(f.amount_xof) as v from app.arrival_fees f where f.arrival_id = p_id and f.status <> 'void' group by 1, 2)
  select l.id, l.po_id, l.pcs, l.pcs - l.fob_pcs, l.fob_pcs,
    coalesce((select sum(v) from fees where kind = 'intl' and fees.lot_id = l.id), 0) + coalesce((select sum(v) from fees where kind = 'intl' and fees.lot_id is null), 0) * l.pcs / tot.t,
    coalesce((select sum(v) from fees where kind = 'local' and fees.lot_id = l.id), 0) + coalesce((select sum(v) from fees where kind = 'local' and fees.lot_id is null), 0) * l.pcs / tot.t,
    coalesce((select sum(v) from fees where kind = 'handling' and fees.lot_id = l.id), 0) + coalesce((select sum(v) from fees where kind = 'handling' and fees.lot_id is null), 0) * l.pcs / tot.t
  from lots l cross join tot $$;

-- 入库单「确认成本」要的：这张入库单是哪张到货单哪一批、付了多少、每片均摊多少（参考）
create or replace function app.arrival_cost(p_receipt uuid) returns jsonb
language plpgsql stable security definer set search_path = app, public as $$
declare l app.arrival_lots; a app.arrivals; r record; v_paid jsonb;
begin
  select * into l from app.arrival_lots where receipt_id = p_receipt;
  if l.id is null then return null; end if;
  select * into a from app.arrivals where id = l.arrival_id;
  if not app.has_role(a.org_id, array['admin', 'cn_finance']::app.role_name[]) then raise exception 'PERMISSION_DENIED'; end if;
  select * into r from app.arrival_alloc(a.id) x where x.lot_id = l.id;
  select coalesce(jsonb_agg(jsonb_build_object('kind', f.kind, 'amount', f.amount, 'currency', f.currency, 'xof', f.amount_xof, 'whole', f.lot_id is null, 'payer', f.payer,
      'payee', f.payee, 'move_id', f.move_id, 'on_date', f.on_date) order by f.created_at), '[]') into v_paid
    from app.arrival_fees f where f.arrival_id = a.id and f.status = 'paid' and (f.lot_id is null or f.lot_id = l.id);
  return jsonb_build_object('arrival_id', a.id, 'arrival_no', a.no, 'lots', (select count(*) from app.arrival_lots where arrival_id = a.id),
    'pcs', r.pcs, 'local_pcs', r.local_pcs, 'fob_pcs', r.fob_pcs, 'intl', round(r.intl_fee), 'local', round(r.local_fee), 'handling', round(r.hand_fee),
    'per_intl', case when r.pcs > 0 then round(r.intl_fee / r.pcs, 1) end, 'per_local', case when r.pcs > 0 then round((r.local_fee + r.hand_fee) / r.pcs, 1) end,
    'fees', v_paid);
end $$;

-- 确认成本（新）：每片总物流成本中方手填、必填（系统算的只当参考）；FOB 的片不摊运费（是替客户垫的）
create or replace function app.grn_set_cost2(p_receipt uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare g app.po_receipts; v_per numeric := nullif(p->>'per_piece', '')::numeric; v_lines jsonb := '[]'; x jsonb; r record; v_res jsonb; v_ref jsonb := app.arrival_cost(p_receipt); v_q int; v_loc int;
begin
  select * into g from app.po_receipts where id = p_receipt;
  if g.id is null then raise exception 'NOT_FOUND: 入库单不存在'; end if;
  perform app.require_role(g.org_id, 'admin');
  if v_per is null or v_per < 0 then raise exception 'VALIDATION: 「每片总物流成本」要你填（西法 / 片），没有运费就填 0'; end if;
  for r in select * from app.grn_cost_lines(p_receipt) loop
    select e into x from jsonb_array_elements(coalesce(p->'lines', '[]')) e where (e->>'line_id')::uuid = r.line_id limit 1;
    select sum(coalesce((y->>'local_qty')::int, 0)), sum(coalesce((y->>'local_qty')::int, 0) + coalesce((y->>'fob_qty')::int, 0)) into v_loc, v_q
      from jsonb_array_elements(g.lines) y where (y->>'line_id')::uuid = r.line_id;
    v_lines := v_lines || jsonb_build_object('line_id', r.line_id, 'unit_price', coalesce(x->>'unit_price', r.unit_price::text),
      'freight_xof', case when coalesce(v_q, 0) > 0 then round(v_per * coalesce(v_loc, 0) / v_q, 2) else 0 end);
  end loop;
  v_res := app.grn_set_cost(p_receipt, jsonb_build_object('rate', p->'rate', 'freight_total', null, 'freight_cur', 'XOF', 'lines', v_lines));
  update app.po_receipt_costs set detail = detail || jsonb_build_object('per_piece', v_per, 'per_piece_ref', case when v_ref is not null then coalesce((v_ref->>'per_intl')::numeric, 0) + coalesce((v_ref->>'per_local')::numeric, 0) end,
      'intl', v_ref->'intl', 'local', v_ref->'local', 'handling', v_ref->'handling', 'arrival_no', v_ref->'arrival_no', 'why', nullif(trim(p->>'why'), ''))
    where receipt_id = p_receipt;
  return v_res || jsonb_build_object('per_piece', v_per);
end $$;

-- 录箱单（标准模板）：只能从这张采购单的行里挑型号；每行合计不能超过采购数；箱号 + 型号不能重复。存 = 把还没到的箱整份换掉
create or replace function app.po_boxes_save(p_po uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = app, public as $$
declare po app.purchase_orders; x jsonb; v_line uuid; n int := 0; bad text;
begin
  select * into po from app.purchase_orders where id = p_po for update;
  if po.id is null then raise exception 'NOT_FOUND: 采购单'; end if;
  perform app.require_role(po.org_id, 'admin', 'manager', 'cn_support', 'sales_manager');
  if jsonb_array_length(coalesce(p->'rows', '[]')) = 0 then raise exception 'VALIDATION: 箱单是空的'; end if;
  for x in select * from jsonb_array_elements(p->'rows') loop
    if coalesce((x->>'box_no')::int, 0) <= 0 then raise exception 'VALIDATION: 箱号要是正整数（第 % 行）', n + 1; end if;
    if coalesce((x->>'qty')::int, 0) <= 0 then raise exception 'VALIDATION: 箱 % 的片数要大于 0', x->>'box_no'; end if;
    if not exists (select 1 from app.po_lines where id = (x->>'line_id')::uuid and po_id = p_po) then raise exception 'VALIDATION: 箱 % 的型号不是这张采购单上的', x->>'box_no'; end if;
    n := n + 1;
  end loop;
  select string_agg(distinct k, ', ') into bad from (select e->>'box_no' as k from jsonb_array_elements(p->'rows') e
    group by e->>'box_no', e->>'line_id' having count(*) > 1) d;
  if bad is not null then raise exception 'VALIDATION: 箱 % 同一个型号写了两次', bad; end if;
  if exists (select 1 from jsonb_array_elements(p->'rows') e join app.po_boxes b on b.po_id = p_po and b.status <> 'transit' and b.box_no = (e->>'box_no')::int) then
    raise exception 'VALIDATION: 有的箱号已经收过了，换一个箱号'; end if;
  select l.model || '（箱单 ' || s.q || ' 片，采购单只剩 ' || (l.qty - l.qty_received - l.closed_qty) || '）' into bad
    from (select (e->>'line_id')::uuid as line_id, sum((e->>'qty')::int) as q from jsonb_array_elements(p->'rows') e group by 1) s
    join app.po_lines l on l.id = s.line_id where s.q > l.qty - l.qty_received - l.closed_qty limit 1;
  if bad is not null then raise exception 'VALIDATION: 箱单比采购单多，查一下是不是写错了：%', bad; end if;
  delete from app.po_boxes where po_id = p_po and status = 'transit';
  for x in select * from jsonb_array_elements(p->'rows') loop
    insert into app.po_boxes (po_id, box_no, po_line_id, qty, weight_kg) values (p_po, (x->>'box_no')::int, (x->>'line_id')::uuid, (x->>'qty')::int, nullif(x->>'weight', '')::numeric);
  end loop;
  update app.purchase_orders set boxes = (select count(distinct box_no) from app.po_boxes where po_id = p_po), updated_at = now() where id = p_po;
  update app.arrival_lots l set boxes_expected = (select count(distinct box_no) from app.po_boxes where po_id = p_po and status = 'transit'),
    pcs_expected = (select sum(qty) from app.po_boxes where po_id = p_po and status = 'transit')
  where l.po_id = p_po and l.receipt_id is null;
  perform app.audit(po.org_id, 'po_boxes_save', 'purchase_orders', p_po, jsonb_build_object('rows', n));
  return jsonb_build_object('rows', n, 'boxes', (select count(distinct box_no) from app.po_boxes where po_id = p_po and status = 'transit'));
end $$;

-- 入库（这一批）：运费确认完 + 有箱单 才行。箱数对得上 = 在途的箱全收；对不上 = 要勾到了哪些箱
create or replace function app.arrival_stock_in(p_lot uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = app, public as $$
declare l app.arrival_lots; a app.arrivals; po app.purchase_orders; v_boxes uuid[]; v_n int; v_rc uuid; r record; f record; v_share numeric; v_fob_note text := ''; ln record; v_left int; v_take int; v_s uuid;
begin
  select * into l from app.arrival_lots where id = p_lot for update;
  if l.id is null then raise exception 'NOT_FOUND'; end if;
  a := app.arrival_get(l.arrival_id);
  perform app.require_role(a.org_id, 'admin', 'manager');
  if a.status not in ('paid', 'stocked') then raise exception 'BAD_STATE: 运费确认完（中方点「运费都付完了」）才能入库'; end if;
  if l.receipt_id is not null then raise exception 'BAD_STATE: 这批已经入库了'; end if;
  select * into po from app.purchase_orders where id = l.po_id;
  if not exists (select 1 from app.po_boxes where po_id = po.id and status = 'transit') then raise exception 'VALIDATION: % 还没有箱单 —— 先「录箱单」（每箱装了什么、几片）', po.po_no; end if;
  select count(distinct box_no) into v_n from app.po_boxes where po_id = po.id and status = 'transit';
  if jsonb_array_length(coalesce(p->'box_nos', '[]')) > 0 then
    select array_agg(b.id) into v_boxes from app.po_boxes b where b.po_id = po.id and b.status = 'transit' and b.box_no in (select (x #>> '{}')::int from jsonb_array_elements(p->'box_nos') x);
    if (select count(distinct (x #>> '{}')::int) from jsonb_array_elements(p->'box_nos') x) <> coalesce(l.boxes_got, -1) then
      raise exception 'VALIDATION: 勾了 % 箱，收货人点的是 % 箱，要一样', (select count(distinct (x #>> '{}')::int) from jsonb_array_elements(p->'box_nos') x), l.boxes_got; end if;
  else
    if coalesce(l.boxes_got, -1) <> v_n then raise exception 'VALIDATION: 收货人点的是 % 箱，箱单在途 % 箱 —— 勾一下到了哪几箱', l.boxes_got, v_n; end if;
    select array_agg(id) into v_boxes from app.po_boxes where po_id = po.id and status = 'transit';
  end if;
  if coalesce(array_length(v_boxes, 1), 0) = 0 then raise exception 'VALIDATION: 没有要入库的箱'; end if;
  v_rc := app.receive_boxes(po.id, v_boxes, coalesce(nullif(p->>'warehouse', ''), 'LA'), l.photo, '到货 ' || a.no || coalesce(' · 放在 ' || l.bin_hint, ''));
  update app.arrival_lots set receipt_id = v_rc, stocked_at = now() where id = p_lot;
  -- FOB 的那部分运费 = 替客户垫的 → 记到 FOB 项目的运费账上（向客户收回），不进我们的成本
  select * into r from app.arrival_alloc(a.id) x where x.lot_id = p_lot;
  if r.fob_pcs > 0 and po.fob_project_id is not null then
    v_share := r.fob_pcs / greatest(r.pcs, 1);
    for f in select fe.kind, fe.move_id, fe.amount_xof, fe.lot_id, fe.payee, fe.proof, fe.on_date from app.arrival_fees fe where fe.arrival_id = a.id and fe.status = 'paid' and (fe.lot_id is null or fe.lot_id = p_lot) loop
      insert into app.fob_fees (org_id, project_id, kind, amount, on_date, payee, proof, note, move_id, created_by)
      values (a.org_id, po.fob_project_id, case f.kind when 'intl' then '国际物流费' when 'local' then '本地物流费（提货车）' else '搬运 / 帮忙费' end,
        round(f.amount_xof * case when f.lot_id is null then r.pcs / greatest((select sum(pcs) from app.arrival_alloc(a.id)), 1) else 1 end * v_share),
        f.on_date, f.payee, f.proof, '到货 ' || a.no || ' · ' || po.po_no, f.move_id, app.uid());
    end loop;
    perform app.fob_event(po.fob_project_id, 'arrival_fee', jsonb_build_object('arrival', a.no, 'po', po.po_no));
  elsif r.fob_pcs > 0 then v_fob_note := 'FOB 的货没挂 FOB 项目，运费没记到客户账上';
  end if;
  -- FOB 借过本地的货 → 先还回本地
  if po.fob_project_id is not null then
    for ln in select fl.*, (select sum(coalesce((x->>'fob_qty')::int, 0)) from app.po_receipts g, jsonb_array_elements(g.lines) x join app.po_lines pl on pl.id = (x->>'line_id')::uuid
                where g.id = v_rc and pl.product_id = fl.product_id) as got
              from app.fob_loans fl where fl.project_id = po.fob_project_id and fl.returned < fl.qty order by fl.created_at loop
      v_take := least(ln.qty - ln.returned, coalesce(ln.got, 0));
      continue when v_take <= 0;
      perform app.fob_loan_return_core(ln.id, v_take, true, v_rc, '到货 ' || a.no || ' 自动还');
    end loop;
  end if;
  if not exists (select 1 from app.arrival_lots where arrival_id = a.id and receipt_id is null) then
    update app.arrivals set status = 'stocked', stocked_at = now(), updated_at = now() where id = a.id;
  end if;
  perform app.audit(a.org_id, 'arrival_stock_in', 'arrival_lots', p_lot, jsonb_build_object('arrival', a.no, 'po', po.po_no, 'receipt', v_rc, 'warn', nullif(v_fob_note, '')));
  return v_rc;
end $$;

create or replace function app.arrival_cancel(p_id uuid, p_note text) returns void
language plpgsql security definer set search_path = app, public as $$
declare a app.arrivals := app.arrival_get(p_id);
begin
  perform app.require_role(a.org_id, 'admin');
  if coalesce(trim(p_note), '') = '' then raise exception 'VALIDATION: 写为什么作废'; end if;
  if exists (select 1 from app.arrival_lots where arrival_id = p_id and receipt_id is not null) then raise exception 'BAD_STATE: 已经有批次入库了，不能作废'; end if;
  if exists (select 1 from app.arrival_fees f join app.cash_moves m on m.id = f.move_id where f.arrival_id = p_id and f.status = 'paid' and m.status not in ('pending', 'rejected')) then
    raise exception 'BAD_STATE: 已经付了运费、记进账户了 —— 先把运费一笔笔作废'; end if;
  update app.cash_moves set status = 'rejected', decided_by = app.uid(), decided_at = now(), decide_note = '到货单作废：' || trim(p_note)
    where id in (select move_id from app.arrival_fees where arrival_id = p_id) and status = 'pending';
  update app.arrival_fees set status = 'void', void_note = '到货单作废' where arrival_id = p_id and status <> 'void';
  update app.arrivals set status = 'cancelled', cancel_note = trim(p_note), updated_at = now() where id = p_id;
  perform app.audit(a.org_id, 'arrival_cancel', 'arrivals', p_id, jsonb_build_object('note', trim(p_note)));
end $$;

-- 改提货人 / 收货人（派错人）
create or replace function app.arrival_people(p_id uuid, p jsonb) returns void
language plpgsql security definer set search_path = app, public as $$
declare a app.arrivals := app.arrival_get(p_id);
begin
  perform app.require_role(a.org_id, 'admin', 'manager');
  update app.arrivals set picker_emp = coalesce(nullif(p->>'picker_emp', '')::uuid, picker_emp), receiver_emp = case when p ? 'receiver_emp' then nullif(p->>'receiver_emp', '')::uuid else receiver_emp end,
    updated_at = now() where id = p_id;
  perform app.audit(a.org_id, 'arrival_people', 'arrivals', p_id, p);
end $$;

-- 待办（按人）：提货人 = 去提；收货人 = 在路上到了点数；中方 / 财务 = 付运费；中方 / 仓库主管 = 入库、箱数对不上
create or replace function app.arrival_todo(p_org uuid)
returns table (kind text, arrival_id uuid, no text, info text)
language sql stable security definer set search_path = app, public as $$
  with me as (select app.current_employee(p_org) as e, app.has_role(p_org, array['admin', 'manager']::app.role_name[]) as boss, app.has_role(p_org, array['finance']::app.role_name[]) as fin,
      app.has_role(p_org, array['picker']::app.role_name[]) as wh)
  select 'pick', a.id, a.no, (select string_agg(po.po_no, ' / ') from app.arrival_lots l join app.purchase_orders po on po.id = l.po_id where l.arrival_id = a.id)
    from app.arrivals a, me where a.org_id = p_org and a.status in ('assigned', 'picking') and a.picker_emp = me.e
  union all
  select 'recv', a.id, a.no, coalesce(a.vehicle, '') || coalesce(' · ' || a.driver_phone, '')
    from app.arrivals a, me where a.org_id = p_org and a.status = 'dispatched' and (a.receiver_emp = me.e or (a.receiver_emp is null and (me.wh or me.boss)))
  union all
  select 'pay', a.id, a.no, null from app.arrivals a, me where a.org_id = p_org and a.status = 'received' and me.fin
  union all
  select 'diff', a.id, a.no, po.po_no || '：装车 ' || coalesce(l.boxes_loaded, l.boxes_expected) || ' 箱，实收 ' || l.boxes_got || ' 箱'
    from app.arrival_lots l join app.arrivals a on a.id = l.arrival_id join app.purchase_orders po on po.id = l.po_id, me
    where a.org_id = p_org and me.boss and l.receipt_id is null and a.status not in ('cancelled') and l.boxes_got is not null and l.boxes_got <> coalesce(l.boxes_loaded, l.boxes_expected, l.boxes_got)
  union all
  select 'stock', a.id, a.no, (select count(*) from app.arrival_lots l where l.arrival_id = a.id and l.receipt_id is null) || ' 批'
    from app.arrivals a, me where a.org_id = p_org and a.status = 'paid' and me.boss $$;

-- 推送：派单 → 提货人；送货单 → 收货人；收完货 → 中方（付运费）
create or replace function app.trg_push_arrival() returns trigger
language plpgsql security definer set search_path = app, public as $$
begin
  if tg_op = 'INSERT' and new.picker_emp is not null then
    perform app.push_to(new.org_id, app.push_emp_users(new.org_id, new.picker_emp), app.push_t('去提货', 'Pickup task', 'Enlèvement à faire'), new.no || ' · ' || coalesce(left(new.pickup_info, 120), '物流公司电话通知'), '/#/arrivals');
  elsif tg_op = 'UPDATE' and new.status = 'dispatched' and old.status is distinct from 'dispatched' then
    perform app.push_to(new.org_id, case when new.receiver_emp is not null then app.push_emp_users(new.org_id, new.receiver_emp) else app.push_admins(new.org_id) end,
      app.push_t('货在路上，准备收货', 'Goods on the way', 'Marchandise en route'), new.no || coalesce(' · ' || new.vehicle, '') || coalesce(' · ' || new.driver_phone, ''), '/#/arrivals');
  elsif tg_op = 'UPDATE' and new.status = 'received' and old.status is distinct from 'received' then
    perform app.push_to(new.org_id, app.push_admins(new.org_id), app.push_t('收货完了，付运费', 'Received — pay freight', 'Reçu — payer le transport'), new.no, '/#/arrivals');
  end if;
  return new;
end $$;
create or replace trigger push_arrival after insert or update of status on app.arrivals for each row execute function app.trg_push_arrival();

-- ───────── 4 FOB 借本地库存 / 还 ─────────
create or replace function app.fob_borrow(p_project uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = app, public as $$
declare f app.fob_projects; v_prod uuid := nullif(p->>'product_id', '')::uuid; v_q int := nullif(p->>'qty', '')::int; w app.warehouses; s app.stock_items; v_id uuid;
  v_fob uuid; v_need int; r record; take int;
begin
  select * into f from app.fob_projects where id = p_project;
  if f.id is null then raise exception 'NOT_FOUND: 没有这个 FOB 项目'; end if;
  perform app.require_role(f.org_id, 'admin');
  if v_prod is null or coalesce(v_q, 0) <= 0 then raise exception 'VALIDATION: 选型号、写借几片'; end if;
  select * into w from app.warehouses where org_id = f.org_id and kind = 'local' and upper(code) = upper(coalesce(nullif(p->>'warehouse', ''), 'LA'));
  if w.id is null then raise exception 'VALIDATION: 只能从 LA / 9S 仓借'; end if;
  select * into s from app.stock_items where warehouse_id = w.id and product_id = v_prod for update;
  if s.id is null or s.qty_on_hand - s.qty_reserved < v_q then raise exception 'VALIDATION: % 仓这个型号能动的只有 % 片', w.code, coalesce(s.qty_on_hand - s.qty_reserved, 0); end if;
  if coalesce(trim(p->>'note'), '') = '' then raise exception 'VALIDATION: 写一句为什么借（例：客户急要，FOB 货还在海上）'; end if;
  insert into app.fob_loans (org_id, project_id, product_id, warehouse_id, qty, note, created_by) values (f.org_id, p_project, v_prod, w.id, v_q, trim(p->>'note'), app.uid()) returning id into v_id;
  perform app.move_stock(s.id, -v_q, 'transfer', 'fob_loan', v_id);
  v_fob := app.stock_row(f.org_id, 'fob', v_prod);
  perform app.move_stock(v_fob, v_q, 'transfer', 'fob_loan', v_id);
  -- 库位：先算没上架的，不够再从库位上扣（片数少的先扣）
  select greatest(u.binned - u.on_hand, 0) into v_need from app.v_unbinned u where u.org_id = f.org_id and u.product_id = v_prod;
  for r in select i.bin_id, i.qty from app.bin_items i join app.bins b on b.id = i.bin_id where b.org_id = f.org_id and i.product_id = v_prod and i.qty > 0 order by i.qty, b.code loop
    exit when coalesce(v_need, 0) <= 0;
    take := least(r.qty, v_need);
    perform app.bin_change(r.bin_id, v_prod, -take, 'move_out', v_id, 'FOB ' || f.fob_no || ' 借走');
    v_need := v_need - take;
  end loop;
  perform app.bin_sync_default(f.org_id, v_prod);
  perform app.fob_event(p_project, 'borrow', jsonb_build_object('product_id', v_prod, 'qty', v_q, 'warehouse', w.code, 'loan_id', v_id));
  perform app.audit(f.org_id, 'fob_borrow', 'fob_loans', v_id, p);
  return v_id;
end $$;

create or replace function app.fob_loan_return_core(p_loan uuid, p_qty int, p_auto boolean, p_receipt uuid, p_note text) returns void
language plpgsql security definer set search_path = app, public as $$
declare l app.fob_loans; f app.fob_projects; v_fob uuid; v_loc uuid; v_has int;
begin
  select * into l from app.fob_loans where id = p_loan for update;
  select * into f from app.fob_projects where id = l.project_id;
  if coalesce(p_qty, 0) <= 0 or p_qty > l.qty - l.returned then raise exception 'VALIDATION: 最多还 % 片', l.qty - l.returned; end if;
  v_fob := app.stock_row(l.org_id, 'fob', l.product_id);
  select qty_on_hand - qty_reserved into v_has from app.stock_items where id = v_fob;
  if coalesce(v_has, 0) < p_qty then raise exception 'VALIDATION: FOB 仓这个型号能动的只有 % 片', coalesce(v_has, 0); end if;
  insert into app.stock_items (warehouse_id, product_id) values (l.warehouse_id, l.product_id) on conflict (warehouse_id, product_id) do nothing;
  select id into v_loc from app.stock_items where warehouse_id = l.warehouse_id and product_id = l.product_id;
  perform app.move_stock(v_fob, -p_qty, 'transfer', 'fob_loan_return', p_loan);
  perform app.move_stock(v_loc, p_qty, 'transfer', 'fob_loan_return', p_loan);
  update app.fob_loans set returned = returned + p_qty where id = p_loan;
  insert into app.fob_loan_returns (loan_id, qty, auto, receipt_id, note, created_by) values (p_loan, p_qty, p_auto, p_receipt, p_note, app.uid());
  perform app.fob_event(l.project_id, 'loan_return', jsonb_build_object('loan_id', p_loan, 'qty', p_qty, 'auto', p_auto));
end $$;

create or replace function app.fob_loan_return(p_loan uuid, p_qty int, p_note text) returns void
language plpgsql security definer set search_path = app, public as $$
declare l app.fob_loans;
begin
  select * into l from app.fob_loans where id = p_loan;
  if l.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(l.org_id, 'admin');
  perform app.fob_loan_return_core(p_loan, p_qty, false, null, nullif(trim(p_note), ''));
  perform app.audit(l.org_id, 'fob_loan_return', 'fob_loans', p_loan, jsonb_build_object('qty', p_qty));
end $$;

create or replace function app.fob_loan_kd(p_loan uuid, p_return uuid default null) returns void
language plpgsql security definer set search_path = app, public as $$
declare l app.fob_loans;
begin
  select * into l from app.fob_loans where id = coalesce(p_loan, (select loan_id from app.fob_loan_returns where id = p_return));
  if l.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(l.org_id, 'finance');
  if p_return is not null then update app.fob_loan_returns set kd_done = true where id = p_return; else update app.fob_loans set kd_done = true where id = l.id; end if;
end $$;

-- ───────── 5 找货 / 销售订单：这个型号今天新到、还没上架的在哪一批（看箱单）─────────
create or replace function app.prod_new_in(p_org uuid, p_product uuid)
returns table (receipt_id uuid, grn_no text, po_no text, arrival_no text, arrived_at timestamptz, purpose text, fob_customer text, bin_hint text, boxes jsonb, pcs int)
language sql stable security definer set search_path = app, public as $$
  select g.id, g.grn_no, po.po_no, a.no, g.created_at, po.purpose,
    (select c.name from app.fob_projects f join app.customers c on c.id = f.customer_id where f.id = po.fob_project_id), l.bin_hint,
    jsonb_agg(jsonb_build_object('box_no', b.box_no, 'qty', b.qty) order by b.box_no), sum(b.qty)::int
  from app.po_receipts g join app.purchase_orders po on po.id = g.po_id
  join app.po_boxes b on b.receipt_id = g.id join app.po_lines pl on pl.id = b.po_line_id and pl.product_id = p_product
  left join app.arrival_lots l on l.receipt_id = g.id left join app.arrivals a on a.id = l.arrival_id
  where g.org_id = p_org and app.is_member(p_org) and g.created_at > now() - interval '30 days'
  group by g.id, g.grn_no, po.po_no, a.no, g.created_at, po.purpose, po.fob_project_id, l.bin_hint
  order by g.created_at desc limit 5 $$;

-- ───────── 6 权限 ─────────
revoke all on function app.post_rule_defaults(), app.post_rule(uuid, text), app.post_rules(uuid), app.post_rule_set(uuid, text, jsonb, text), app.move_reclass(uuid, jsonb),
  app.move_peek(uuid), app.move_proof(uuid), app.arr_emp_ok(uuid, uuid), app.po_left(uuid), app.arrival_create(uuid, jsonb), app.arrival_get(uuid), app.arrival_pickup(uuid, jsonb),
  app.arr_fee_move(app.arrival_fees, app.arrivals), app.arr_scene(text, uuid), app.arrival_fee_add(uuid, jsonb), app.arrival_fee_pay(uuid, jsonb), app.arrival_fee_void(uuid, text),
  app.arrival_dispatch(uuid, jsonb), app.arrival_receive_lot(uuid, jsonb), app.arrival_fees_done(uuid, text), app.arrival_alloc(uuid), app.arrival_cost(uuid),
  app.grn_set_cost2(uuid, jsonb), app.po_boxes_save(uuid, jsonb), app.arrival_stock_in(uuid, jsonb), app.arrival_cancel(uuid, text), app.arrival_people(uuid, jsonb),
  app.arrival_todo(uuid), app.trg_push_arrival(), app.fob_borrow(uuid, jsonb), app.fob_loan_return_core(uuid, int, boolean, uuid, text), app.fob_loan_return(uuid, int, text),
  app.fob_loan_kd(uuid, uuid), app.prod_new_in(uuid, uuid) from public;
grant execute on function app.post_rules(uuid), app.post_rule_set(uuid, text, jsonb, text), app.move_reclass(uuid, jsonb), app.move_peek(uuid), app.move_proof(uuid),
  app.po_left(uuid), app.arrival_create(uuid, jsonb), app.arrival_pickup(uuid, jsonb), app.arrival_fee_add(uuid, jsonb), app.arrival_fee_pay(uuid, jsonb), app.arrival_fee_void(uuid, text),
  app.arrival_dispatch(uuid, jsonb), app.arrival_receive_lot(uuid, jsonb), app.arrival_fees_done(uuid, text), app.arrival_cost(uuid),
  app.grn_set_cost2(uuid, jsonb), app.po_boxes_save(uuid, jsonb), app.arrival_stock_in(uuid, jsonb), app.arrival_cancel(uuid, text), app.arrival_people(uuid, jsonb),
  app.arrival_todo(uuid), app.fob_borrow(uuid, jsonb), app.fob_loan_return(uuid, int, text), app.fob_loan_kd(uuid, uuid), app.prod_new_in(uuid, uuid) to authenticated;
grant select on app.arrivals, app.arrival_lots, app.arrival_fees, app.fob_loans, app.fob_loan_returns to authenticated;
