-- 0161（12-10 Frank，待改 602 / 604 / 605 / 599 / 600）：新客户两道关 + 询单谁建的都能下推 + 市场可以现场加 + 拜访改电话要核实
--
-- 规矩（Frank 15:18 原话要点）：
--   ① 员工建潜客、下推询单：档位是 Repair shop / Retail shop → 直接成报价，不用评；其他档（Wholesale、S）→ 不能直接推，要审批，审批要提醒到人。
--      员工选不了 S（S 只有中方给）。
--   ② Repair / Retail 一路不卡，但新客户第一次出货那一刻要有人批准。
--   ③ 谁来批可调：现在 = 中方；以后能交给销售主管 / 国家经理（两道关各设各的，org_settings new_cust_gate）。
-- 老客户（已经是正式客户、或档位中方早定过的）不受这两道关影响。

-- ───── 设置：谁来批、首单关开不开 ─────
-- new_cust_gate = { quote_by: [岗位…], ship_by: [岗位…], ship: true }；中方永远能批（has_role_txt 里 admin 恒真）
create or replace function app.gate_roles(p_org uuid, p_which text) returns text[]
language sql stable security definer set search_path = app, public as $$
  select coalesce((select array(select jsonb_array_elements_text(case when jsonb_typeof(value -> (p_which || '_by')) = 'array' then value -> (p_which || '_by') else '[]'::jsonb end))
    from app.org_settings where org_id = p_org and key = 'new_cust_gate'), '{}'::text[])   -- p_which = quote / ship → 读 quote_by / ship_by
$$;
create or replace function app.gate_can(p_org uuid, p_which text) returns boolean
language sql stable security definer set search_path = app, public as $$
  select app.has_role_txt(p_org, array['admin'] || app.gate_roles(p_org, p_which))
$$;

-- ───── 客户：员工建档时选的档位 ─────
alter table app.customers add column if not exists tier_wanted app.customer_tier;   -- 员工想给的档（Wholesale / S），批之前先按 Repair 价

-- 员工建客户：选 Repair / Retail = 直接生效（不用评，首次出货要批）；选 Wholesale / S 或没选 = 先按 Repair、等批（记下想要的档）
-- 下推询单 / 审批通过时由函数自己改档：set_config('app.tier_ok','1', true) 放行
create or replace function app.guard_customer_tier() returns trigger language plpgsql security definer set search_path = app, public as $$
begin
  if current_setting('app.tier_ok', true) = '1' then return new; end if;
  if app.uid() is null or exists (select 1 from app.members m where m.user_id = app.uid() and m.org_id = new.org_id and m.active and 'admin' = any(m.roles)) then
    if tg_op = 'INSERT' and new.tier is not null and new.tier_confirmed_at is null then new.tier_confirmed_at := now(); new.tier_confirmed_by := app.uid(); end if;
    return new;                                   -- 系统导入 / 中方: 放行 (带了档位就算定过)
  end if;
  if tg_op = 'INSERT' then
    if new.tier in ('REPAIR', 'RETAIL') then
      new.tier_confirmed_at := now(); new.tier_confirmed_by := null;   -- 员工选的，不算中方确认过（拿货量和档位对不上照样提醒中方）
      new.tier_note := coalesce(new.tier_note, '员工建档时选的 · Repair / Retail 不用评（新客户第一次出货要批）');
    else
      new.tier_wanted := case when new.tier in ('WHOLESALE', 'S') then new.tier end;
      new.tier := 'REPAIR'; new.tier_confirmed_at := null;    -- 批之前先按最贵档
    end if;
  elsif new.tier is distinct from old.tier then
    raise exception 'PERMISSION_DENIED: 客户档位只有中方能定';
  end if;
  return new;
end $$;

-- 报价审批里的「新客户」：档位已经定了（员工选的 Repair / Retail，或审批通过）的潜客不再算
create or replace function app.approval_reasons(p_deal uuid)
returns text[] language sql stable security definer set search_path = app, public as $$
  select array_remove(array[
    case when c.tier is null or (c.status <> 'active' and c.tier_confirmed_at is null) then '新客户（还没定档位）' end,
    case when m.mode = 'approve' and cr.over_limit then '超欠款上限' end,
    case when m.mode = 'approve' and cr.over_days then '超账期' end,
    case when m.mode = 'approve' and c.block_on_debt and app.debt_other_than(d.id) > 0 then '有欠款不出货客户（还欠 ' || to_char(app.debt_other_than(d.id), 'FM999,999,999,990') || ' XOF）' end,
    case when m.nocode = 'approve' and exists (select 1 from app.deal_lines l where l.deal_id = d.id and l.product_id is null) then '有没编码的型号' end,
    case when exists (select 1 from app.deal_lines l where l.deal_id = d.id and l.requested_price is not null) then '申请特价' end
  ], null)
  from app.deals d join app.customers c on c.id = d.customer_id
  left join app.v_customer_credit cr on cr.customer_id = c.id
  cross join lateral (select app.debt_gate_mode(d.org_id) as mode,
    coalesce((select nullif(value->>'nocode', '') from app.org_settings where org_id = d.org_id and key = 'debt_gate'), 'pass') as nocode) m
  where d.id = p_deal
$$;

-- 中方批报价：潜客只要档位定了就能批（以前必须先转正式）
create or replace function app.approve_quote(p_deal uuid, p_ok boolean, p_note text default null, p_prices jsonb default '[]')
returns text language plpgsql security definer set search_path = app, public as $$
declare d app.deals; c app.customers; x jsonb; v_ids uuid[];
begin
  select * into d from app.deals where id = p_deal for update;
  perform app.require_role(d.org_id, 'admin');
  if d.status <> 'quoted' then raise exception 'BAD_STATE: 只有报价阶段要审批'; end if;
  if not p_ok then
    if coalesce(trim(p_note),'') = '' then raise exception 'VALIDATION: 不批要写原因'; end if;
    update app.deals set approval = 'rejected', approved_by = app.uid(), approved_at = now(), approval_note = p_note where id = p_deal;
    perform app.deal_event(p_deal, 'quote_rejected', jsonb_build_object('note', p_note));
    return 'rejected';
  end if;
  select * into c from app.customers where id = d.customer_id;
  if c.tier is null or (c.status <> 'active' and c.tier_confirmed_at is null) then raise exception 'VALIDATION: 新客户先「转正式」或定档位，再批'; end if;
  select array_agg(id) into v_ids from app.deal_lines where deal_id = p_deal;
  update app.deal_lines l set unit_price = coalesce(app.tier_price(l.product_id, d.customer_id, d.currency), l.unit_price)
  where l.deal_id = p_deal and not l.price_manual and l.product_id is not null;
  for x in select * from jsonb_array_elements(coalesce(p_prices, '[]')) loop
    perform app.set_line_price((x->>'line_id')::uuid, (x->>'price')::numeric, coalesce(nullif(p_note,''), '审批特价'));
  end loop;
  update app.deals set approval = 'approved', approval_reasons = app.approval_reasons(p_deal), approved_by = app.uid(), approved_at = now(), approval_note = p_note where id = p_deal;
  perform app.deal_event(p_deal, 'quote_approved', jsonb_build_object('note', p_note, 'special', jsonb_array_length(coalesce(p_prices, '[]'))));
  return 'approved';
end $$;

-- ───── ① 询单下推 ─────
alter table app.inquiries add column if not exists push_req_at timestamptz, add column if not exists push_req_by uuid,
  add column if not exists push_req_tier app.customer_tier, add column if not exists push_req_note text,
  add column if not exists push_dec_at timestamptz, add column if not exists push_dec_by uuid, add column if not exists push_dec_ok boolean,
  add column if not exists push_dec_note text, add column if not exists push_dec_seen_at timestamptz;

-- 转成报价的本体（原 inquiry_convert 去掉岗位检查）：谁能调由外面两个函数管
create or replace function app.inquiry_convert_core(p_inq uuid, p_prices jsonb default '[]')
returns uuid language plpgsql security definer set search_path = app, public as $$
declare q app.inquiries; c app.customers; d app.deals; x jsonb; v_lines jsonb := '[]'; l record; i int := 0; pr jsonb;
begin
  select * into q from app.inquiries where id = p_inq for update;
  if q.id is null then raise exception 'NOT_FOUND: 询单不存在'; end if;
  if not app.is_member(q.org_id) then raise exception 'FORBIDDEN'; end if;
  if q.status not in ('new', 'contacted') then raise exception 'BAD_STATE: 这张询单已经处理过了'; end if;
  perform set_config('app.tier_ok', '1', true);   -- 游客询单在这里建潜客、按自报等级给默认档（guest_level_tier），员工调用时也要放行
  if q.customer_id is null then
    insert into app.customers (org_id, temp_code, name, city, status, phone, source, owner_employee_id, kind, shop_name, note, contact_name)
    values (q.org_id, app.next_doc_no(q.org_id, 'T'), upper(coalesce(nullif(trim(q.guest_info->>'shop'), ''), trim(q.guest_info->>'contact'))), nullif(trim(coalesce(q.guest_info->>'city', '')), ''),
      'prospect', trim(q.guest_info->>'phone'), 'guest', q.owner_employee_id, 'spare', upper(nullif(trim(coalesce(q.guest_info->>'shop', '')), '')), '游客询单 ' || q.iq_no, trim(q.guest_info->>'contact'))
    returning * into c;
    update app.inquiries set customer_id = c.id where id = p_inq;
  else
    select * into c from app.customers where id = q.customer_id;
  end if;
  for x in select * from jsonb_array_elements(q.lines) loop
    if x ? 'product_id' then v_lines := v_lines || jsonb_build_array(jsonb_build_object('product_id', x->>'product_id', 'qty_req', (x->>'qty')::int));
    else v_lines := v_lines || jsonb_build_array(jsonb_build_object('req_category_id', x->>'category_id', 'req_model', concat_ws(' ', x->>'model', x->>'grade'), 'qty_req', (x->>'qty')::int)); end if;
  end loop;
  insert into app.deals (org_id, biz_no, quote_no, customer_id, currency, owner_employee_id, note, created_by, source, guest_info)
  values (q.org_id, app.next_doc_no(q.org_id, 'BIZ'), app.next_doc_no(q.org_id, 'QT'), c.id, 'XOF', coalesce(c.owner_employee_id, q.owner_employee_id),
    concat_ws(' · ', '询单 ' || q.iq_no, q.note), app.uid(), case q.source when 'guest' then 'guest' when 'customer' then 'portal' else 'staff' end, q.guest_info)
  returning * into d;
  perform app.write_lines(d, v_lines);
  for l in select id from app.deal_lines where deal_id = d.id order by seq loop
    select e into pr from jsonb_array_elements(coalesce(p_prices, '[]')) e where (e->>'idx')::int = i;
    if pr is not null and nullif(pr->>'price', '') is not null then
      perform app.set_line_price(l.id, (pr->>'price')::numeric, coalesce(nullif(pr->>'note', ''), '询单定价'));
    end if;
    i := i + 1; pr := null;
  end loop;
  perform app.deal_event(d.id, 'quote_created', jsonb_build_object('source', 'inquiry', 'iq_no', q.iq_no, 'lines', jsonb_array_length(v_lines)));
  perform app.evaluate_approval(d.id);
  update app.inquiries set status = 'quoted', deal_id = d.id, quoted_by = app.uid(), quoted_at = now() where id = p_inq;
  perform set_config('app.tier_ok', '', true);
  return d.id;
end $$;

-- 给询单的客户定档（下推 / 审批时用），定完这个客户还在报价的单自动按新档重算（customer_tier_applied）
create or replace function app.inquiry_set_tier(p_inq uuid, p_tier text, p_by_approver boolean)
returns void language plpgsql security definer set search_path = app, public as $$
declare v_cust uuid; v_org uuid;
begin
  select customer_id, org_id into v_cust, v_org from app.inquiries where id = p_inq;
  if v_cust is null or p_tier is null then return; end if;
  if not app.is_member(v_org) then raise exception 'FORBIDDEN'; end if;
  perform set_config('app.tier_ok', '1', true);
  update app.customers set tier = p_tier::app.customer_tier, tier_confirmed_at = now(),
    tier_confirmed_by = case when p_by_approver then app.uid() end, tier_wanted = null,
    tier_note = case when p_by_approver then '询单下推审批时定的' else '下推询单时选的 · Repair / Retail 不用评（新客户第一次出货要批）' end
  where id = v_cust and (tier_confirmed_at is null or tier is distinct from p_tier::app.customer_tier);
  perform set_config('app.tier_ok', '', true);
  perform app.audit(v_org, 'inquiry_set_tier', 'customers', v_cust, jsonb_build_object('tier', p_tier, 'inquiry', p_inq, 'approver', p_by_approver));
end $$;

-- 中方：原来的「转成报价（定价）」，可以改价；客户档位没定的，顺手定（任何档都行）
create or replace function app.inquiry_convert(p_inq uuid, p_prices jsonb default '[]', p_tier text default null)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare q app.inquiries; v_id uuid;
begin
  select * into q from app.inquiries where id = p_inq;
  if q.id is null then raise exception 'NOT_FOUND: 询单不存在'; end if;
  perform app.require_role(q.org_id, 'admin');
  v_id := app.inquiry_convert_core(p_inq, p_prices);
  if nullif(p_tier, '') is not null then perform app.inquiry_set_tier(p_inq, upper(p_tier), true); end if;
  if q.push_req_at is not null and q.push_dec_at is null then
    update app.inquiries set push_dec_at = now(), push_dec_by = app.uid(), push_dec_ok = true, push_dec_note = '中方直接转成报价' where id = p_inq;
  end if;
  return v_id;
end $$;

-- 员工下推：档位已定 → 直接成报价（价格按档位自动带，不能改）；没定 → 选 Repair / Retail 直接成，选 Wholesale / S 交审批
-- 审批人（new_cust_gate.quote_by 里的岗位 / 中方）下推 Wholesale 不用再批；S 只有中方
create or replace function app.inquiry_push(p_inq uuid, p_tier text default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare q app.inquiries; c app.customers; v_tier text; v_id uuid; v_admin boolean;
begin
  select * into q from app.inquiries where id = p_inq for update;
  if q.id is null then raise exception 'NOT_FOUND: 询单不存在'; end if;
  if not app.has_role_txt(q.org_id, array['manager', 'sales_manager', 'hotline', 'sales', 'country_manager', 'recycle_manager', 'recycler']) then
    raise exception 'PERMISSION_DENIED: 你的岗位不能下推询单';
  end if;
  if q.customer_id is not null and not app.my_cust(q.org_id, q.customer_id) then raise exception 'FORBIDDEN: 这个客户不归你'; end if;
  if q.status not in ('new', 'contacted') then raise exception 'BAD_STATE: 这张询单已经处理过了'; end if;
  if q.push_req_at is not null and q.push_dec_at is null then raise exception 'BAD_STATE: 这张询单已经在等审批了'; end if;
  v_admin := exists (select 1 from app.members m where m.user_id = app.uid() and m.org_id = q.org_id and m.active and 'admin' = any(m.roles));
  if q.customer_id is not null then select * into c from app.customers where id = q.customer_id; end if;
  -- 档位已经定了（老客户 / 员工选过 Repair、Retail / 批过）：直接成报价
  if c.id is not null and c.tier is not null and (c.status = 'active' or c.tier_confirmed_at is not null) then
    v_id := app.inquiry_convert_core(p_inq, '[]');
    update app.inquiries set seen_at = now() where id = p_inq;   -- 自己推的，不用再提醒「价格出来了」
    return jsonb_build_object('state', 'quoted', 'deal_id', v_id);
  end if;
  v_tier := upper(coalesce(nullif(trim(p_tier), ''), c.tier_wanted::text, ''));
  if v_tier not in ('REPAIR', 'RETAIL', 'WHOLESALE', 'S') then raise exception 'VALIDATION: 先选这个客户的档位（Repair / Retail / Wholesale）'; end if;
  if v_tier = 'S' and not v_admin then raise exception 'PERMISSION_DENIED: S 档只有中方能定，员工最高选 Wholesale'; end if;
  if v_tier in ('REPAIR', 'RETAIL') or (v_tier = 'WHOLESALE' and app.gate_can(q.org_id, 'quote')) or v_admin then
    v_id := app.inquiry_convert_core(p_inq, '[]');
    perform app.inquiry_set_tier(p_inq, v_tier, v_tier not in ('REPAIR', 'RETAIL'));
    update app.inquiries set seen_at = now() where id = p_inq;
    return jsonb_build_object('state', 'quoted', 'deal_id', v_id);
  end if;
  update app.inquiries set push_req_at = now(), push_req_by = app.uid(), push_req_tier = v_tier::app.customer_tier, push_req_note = nullif(trim(coalesce(p_note, '')), ''),
    push_dec_at = null, push_dec_by = null, push_dec_ok = null, push_dec_note = null, push_dec_seen_at = null where id = p_inq;
  if q.customer_id is not null then update app.customers set tier_wanted = v_tier::app.customer_tier where id = q.customer_id; end if;
  perform app.audit(q.org_id, 'inquiry_push_request', 'inquiries', p_inq, jsonb_build_object('tier', v_tier, 'note', p_note));
  return jsonb_build_object('state', 'pending');
end $$;

-- 审批：批 = 定档 + 转成报价；不批 = 写原因，退回给提交的人（他那里有提醒）
create or replace function app.inquiry_push_decide(p_inq uuid, p_ok boolean, p_tier text default null, p_note text default null)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare q app.inquiries; v_tier text; v_id uuid;
begin
  select * into q from app.inquiries where id = p_inq for update;
  if q.id is null then raise exception 'NOT_FOUND: 询单不存在'; end if;
  if not app.gate_can(q.org_id, 'quote') then raise exception 'PERMISSION_DENIED: 你不在「询单下推审批」的名单里（中方在审批卡片的 ⚙ 里设）'; end if;
  if q.push_req_at is null or q.push_dec_at is not null then raise exception 'BAD_STATE: 这张询单没有在等审批'; end if;
  if not p_ok then
    if coalesce(trim(p_note), '') = '' then raise exception 'VALIDATION: 不批要写原因'; end if;
    update app.inquiries set push_dec_at = now(), push_dec_by = app.uid(), push_dec_ok = false, push_dec_note = trim(p_note), push_dec_seen_at = null where id = p_inq;
    perform app.audit(q.org_id, 'inquiry_push_reject', 'inquiries', p_inq, jsonb_build_object('note', p_note));
    return null;
  end if;
  v_tier := upper(coalesce(nullif(trim(p_tier), ''), q.push_req_tier::text));
  if v_tier not in ('REPAIR', 'RETAIL', 'WHOLESALE', 'S') then raise exception 'VALIDATION: 选档位'; end if;
  if v_tier = 'S' and not exists (select 1 from app.members m where m.user_id = app.uid() and m.org_id = q.org_id and 'admin' = any(m.roles)) then
    raise exception 'PERMISSION_DENIED: S 档只有中方能定';
  end if;
  v_id := app.inquiry_convert_core(p_inq, '[]');
  perform app.inquiry_set_tier(p_inq, v_tier, true);
  update app.inquiries set push_dec_at = now(), push_dec_by = app.uid(), push_dec_ok = true, push_dec_note = nullif(trim(coalesce(p_note, '')), '') where id = p_inq;
  return v_id;
end $$;

create or replace function app.inquiry_push_seen(p_inq uuid)
returns void language plpgsql security definer set search_path = app, public as $$
begin
  update app.inquiries set push_dec_seen_at = now() where id = p_inq and push_req_by = app.uid() and push_dec_seen_at is null and app.is_member(org_id);
end $$;

-- ───── ② 新客户第一次出货要批 ─────
alter table app.deals add column if not exists first_ship_req_at timestamptz, add column if not exists first_ship_req_by uuid,
  add column if not exists first_ship_req_note text, add column if not exists first_ship_ok_at timestamptz, add column if not exists first_ship_ok_by uuid,
  add column if not exists first_ship_dec_note text, add column if not exists first_ship_rejected_at timestamptz, add column if not exists first_ship_seen_at timestamptz;

-- 要不要批：客户还是潜客（没转正式）、这家客户以前一张出库都没有（作废的不算）、这张单还没批过
create or replace function app.first_ship_needed(p_deal uuid) returns boolean
language sql stable security definer set search_path = app, public as $$
  select coalesce((select d.kind = 'normal' and c.status <> 'active' and d.first_ship_ok_at is null
      and coalesce((select (value->>'ship')::boolean from app.org_settings where org_id = d.org_id and key = 'new_cust_gate'), true)
      and not exists (select 1 from app.shipments s join app.deals x on x.id = s.deal_id where x.customer_id = d.customer_id and s.voided_at is null and s.deal_id <> d.id)
    from app.deals d join app.customers c on c.id = d.customer_id where d.id = p_deal), false)
$$;

create or replace function app.trg_ship_first_gate() returns trigger language plpgsql security definer set search_path = app, public as $$
declare v_name text;
begin
  if app.first_ship_needed(new.deal_id) then
    select c.name into v_name from app.deals d join app.customers c on c.id = d.customer_id where d.id = new.deal_id;
    raise exception 'FIRST_SHIP: % 是新客户，第一次出货要先批准（订单里点「申请首次出货」）', coalesce(v_name, '');
  end if;
  return new;
end $$;
create trigger ship_first_gate before insert on app.shipments for each row execute function app.trg_ship_first_gate();

create or replace function app.first_ship_request(p_deal uuid, p_note text default null)
returns void language plpgsql security definer set search_path = app, public as $$
declare d app.deals;
begin
  select * into d from app.deals where id = p_deal for update;
  if d.id is null then raise exception 'NOT_FOUND: 订单不存在'; end if;
  if not app.is_member(d.org_id) then raise exception 'FORBIDDEN'; end if;
  if not app.first_ship_needed(p_deal) then raise exception 'BAD_STATE: 这张单不用批首次出货'; end if;
  if d.first_ship_req_at is not null and d.first_ship_rejected_at is null then raise exception 'BAD_STATE: 已经申请过了，在等批'; end if;
  update app.deals set first_ship_req_at = now(), first_ship_req_by = app.uid(), first_ship_req_note = nullif(trim(coalesce(p_note, '')), ''),
    first_ship_rejected_at = null, first_ship_dec_note = null, first_ship_seen_at = null where id = p_deal;
  perform app.deal_event(p_deal, 'first_ship_requested', jsonb_build_object('note', p_note));
end $$;

-- 批的人可以不等申请直接批（在订单里看到就批）
create or replace function app.first_ship_decide(p_deal uuid, p_ok boolean, p_note text default null)
returns void language plpgsql security definer set search_path = app, public as $$
declare d app.deals;
begin
  select * into d from app.deals where id = p_deal for update;
  if d.id is null then raise exception 'NOT_FOUND: 订单不存在'; end if;
  if not app.gate_can(d.org_id, 'ship') then raise exception 'PERMISSION_DENIED: 你不在「新客户首次出货」的审批名单里（中方在审批卡片的 ⚙ 里设）'; end if;
  if not app.first_ship_needed(p_deal) then raise exception 'BAD_STATE: 这张单不用批首次出货'; end if;
  if not p_ok then
    if coalesce(trim(p_note), '') = '' then raise exception 'VALIDATION: 不批要写原因'; end if;
    update app.deals set first_ship_rejected_at = now(), first_ship_dec_note = trim(p_note), first_ship_seen_at = null where id = p_deal;
    perform app.deal_event(p_deal, 'first_ship_rejected', jsonb_build_object('note', p_note));
    return;
  end if;
  update app.deals set first_ship_ok_at = now(), first_ship_ok_by = app.uid(), first_ship_dec_note = nullif(trim(coalesce(p_note, '')), ''),
    first_ship_rejected_at = null, first_ship_seen_at = null where id = p_deal;
  perform app.deal_event(p_deal, 'first_ship_approved', jsonb_build_object('note', p_note));
end $$;

create or replace function app.first_ship_seen(p_deal uuid)
returns void language plpgsql security definer set search_path = app, public as $$
begin
  update app.deals set first_ship_seen_at = now() where id = p_deal and first_ship_req_by = app.uid() and first_ship_seen_at is null and app.is_member(org_id);
end $$;

-- 订单页要的：要不要批、批了没、我能不能批
create or replace function app.first_ship_state(p_deal uuid) returns jsonb
language sql stable security definer set search_path = app, public as $$
  select jsonb_build_object('needed', app.first_ship_needed(d.id), 'ok_at', d.first_ship_ok_at, 'req_at', d.first_ship_req_at, 'req_note', d.first_ship_req_note,
    'rejected_at', d.first_ship_rejected_at, 'dec_note', d.first_ship_dec_note, 'can', app.gate_can(d.org_id, 'ship'),
    'req_by', (select coalesce(e.short_name, e.full_name) from app.members m left join app.employees e on e.id = m.employee_id where m.user_id = d.first_ship_req_by and m.org_id = d.org_id limit 1))
  from app.deals d where d.id = p_deal and app.is_member(d.org_id)
$$;

-- ───── 提醒：一个来源，待办 / 页面顶上 / 侧栏红块都用它 ─────
-- kind: inq_push（等你批的询单）· inq_back（你提交的询单没批，看一眼）· ship_ask（等你批的首次出货）· ship_back（你申请的首次出货有结果了）
create or replace function app.newcust_notes(p_org uuid)
returns table (kind text, id uuid, no text, who text, tier text, note text, at timestamptz)
language sql stable security definer set search_path = app, public as $$
  select 'inq_push', i.id, i.iq_no, coalesce(c.name, i.guest_info->>'contact'), i.push_req_tier::text, i.push_req_note, i.push_req_at
  from app.inquiries i left join app.customers c on c.id = i.customer_id
  where i.org_id = p_org and i.push_req_at is not null and i.push_dec_at is null and app.gate_can(p_org, 'quote')
  union all
  select 'inq_back', i.id, i.iq_no, coalesce(c.name, i.guest_info->>'contact'), i.push_req_tier::text, i.push_dec_note, i.push_dec_at
  from app.inquiries i left join app.customers c on c.id = i.customer_id
  where i.org_id = p_org and i.push_dec_ok = false and i.push_dec_seen_at is null and i.push_req_by = app.uid()
  union all
  select 'ship_ask', d.id, d.biz_no, c.name, c.tier::text, d.first_ship_req_note, d.first_ship_req_at
  from app.deals d join app.customers c on c.id = d.customer_id
  where d.org_id = p_org and d.first_ship_req_at is not null and d.first_ship_rejected_at is null and d.first_ship_ok_at is null
    and d.status <> 'cancelled' and app.gate_can(p_org, 'ship')
  union all
  select 'ship_back', d.id, d.biz_no, c.name, case when d.first_ship_ok_at is not null then 'ok' else 'no' end, d.first_ship_dec_note, coalesce(d.first_ship_ok_at, d.first_ship_rejected_at)
  from app.deals d join app.customers c on c.id = d.customer_id
  where d.org_id = p_org and d.first_ship_req_by = app.uid() and d.first_ship_seen_at is null and (d.first_ship_ok_at is not null or d.first_ship_rejected_at is not null)
$$;

-- ───── 599 市场：选项里没有，员工现场加一个（挂在选的区下面） ─────
create or replace function app.add_market(p_org uuid, p_name text, p_zone text default null, p_base jsonb default null)
returns text language plpgsql security definer set search_path = app, public as $$
declare v jsonb; v_name text := trim(coalesce(p_name, '')); v_hit text;
begin
  if not app.has_role_txt(p_org, array['manager', 'sales_manager', 'hotline', 'sales', 'country_manager', 'recycle_manager', 'recycler']) then
    raise exception 'PERMISSION_DENIED: 你的岗位不能加市场';
  end if;
  if v_name = '' then raise exception 'VALIDATION: 市场名不能空'; end if;
  if length(v_name) > 60 then raise exception 'VALIDATION: 市场名太长'; end if;
  select value into v from app.org_settings where org_id = p_org and key = 'customer_options' for update;
  v := coalesce(v, '{}'::jsonb);
  if not (v ? 'markets') then v := v || jsonb_build_object('markets', coalesce(p_base, '[]'::jsonb)); end if;
  select m->>'v' into v_hit from jsonb_array_elements(v->'markets') m where lower(m->>'l') = lower(v_name) or lower(m->>'v') = lower(v_name) limit 1;
  if v_hit is not null then return v_hit; end if;
  v := jsonb_set(v, '{markets}', (v->'markets') || jsonb_build_array(jsonb_build_object('v', v_name, 'l', v_name)));
  if nullif(trim(coalesce(p_zone, '')), '') is not null then
    v := jsonb_set(v, '{market_zone}', coalesce(v->'market_zone', '{}'::jsonb) || jsonb_build_object(v_name, jsonb_build_array(trim(p_zone))));
  end if;
  insert into app.org_settings (org_id, key, value, updated_by, updated_at) values (p_org, 'customer_options', v, app.uid(), now())
  on conflict (org_id, key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();
  perform app.audit(p_org, 'add_market', 'org_settings', null, jsonb_build_object('market', v_name, 'zone', p_zone));
  return v_name;
end $$;

-- ───── 600 拜访：和档案对不上的电话，核实后选「这次填的」才改档案 ─────
create or replace function app.log_visit(p_customer uuid, p_result text, p_data jsonb)
returns uuid language plpgsql security definer set search_path = app, public as $$
declare c app.customers; v_id uuid; v_emp uuid; v_phone text := nullif(trim(coalesce(p_data->>'phone_fix', '')), '');
begin
  select * into c from app.customers where id = p_customer;
  if not found then raise exception 'NOT_FOUND: customer'; end if;
  perform app.require_role(c.org_id, 'hotline', 'sales', 'manager', 'sales_manager', 'recycler', 'recycle_manager');
  select employee_id into v_emp from app.members where user_id = app.uid() and org_id = c.org_id;
  if not app.sees_emp(c.org_id, c.owner_employee_id) then
    raise exception 'FORBIDDEN: 只能给自己名下的客户记拜访';
  end if;
  if coalesce(p_data->>'photo','') = '' then raise exception 'VALIDATION: 拜访要拍门店照片'; end if;
  if v_phone is not null and regexp_replace(v_phone, '\D', '', 'g') <> regexp_replace(coalesce(c.phone, ''), '\D', '', 'g')
     and exists (select 1 from app.customers x where x.org_id = c.org_id and x.id <> c.id and regexp_replace(x.phone, '\D', '', 'g') = regexp_replace(v_phone, '\D', '', 'g')) then
    raise exception 'CONFLICT: 这个电话已经是别的客户的了，核实一下';
  end if;
  insert into app.visits (org_id, customer_id, by_user, employee_id, photo, location, activity, products_wanted, monthly_qty, buys_from,
    transport, nearby_suppliers, result, note, next_follow_on)
  values (c.org_id, p_customer, app.uid(), v_emp, p_data->>'photo', p_data->>'location', p_data->>'activity', p_data->>'products_wanted',
    nullif(p_data->>'monthly_qty','')::int, p_data->>'buys_from', p_data->>'transport', p_data->>'nearby_suppliers',
    p_result, nullif(trim(p_data->>'note'),''), nullif(p_data->>'next_follow_on','')::date)
  returning id into v_id;
  update app.customers set shop_photo = coalesce(shop_photo, p_data->>'photo'), monthly_qty = coalesce(nullif(p_data->>'monthly_qty','')::int, monthly_qty),
    buys_from = coalesce(p_data->>'buys_from', buys_from), transport = coalesce(p_data->>'transport', transport),
    city = coalesce(nullif(p_data->>'city',''), city), zone = coalesce(nullif(p_data->>'zone',''), zone), market = coalesce(nullif(p_data->>'market',''), market),
    phone = coalesce(v_phone, phone)
  where id = p_customer;
  if p_data ? 'fixed' and jsonb_typeof(p_data->'fixed') = 'object' and p_data->'fixed' <> '{}'::jsonb then
    perform app.audit(c.org_id, 'visit_fix_customer', 'customers', p_customer, jsonb_build_object('visit', v_id, 'fixed', p_data->'fixed'));
  end if;
  return v_id;
end $$;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function app.inquiry_push(uuid, text, text), app.inquiry_push_decide(uuid, boolean, text, text), app.inquiry_push_seen(uuid),
      app.first_ship_request(uuid, text), app.first_ship_decide(uuid, boolean, text), app.first_ship_seen(uuid), app.first_ship_state(uuid),
      app.newcust_notes(uuid), app.add_market(uuid, text, text, jsonb), app.gate_can(uuid, text) to authenticated;
  end if;
end $$;
