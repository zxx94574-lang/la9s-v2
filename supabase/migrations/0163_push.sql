-- 手机推送（Frank 12-10「直接改」）：网页加到手机主屏幕 / 电脑浏览器允许通知后，关着网页也能收到提醒。
-- 这一份在本机演示库和服务器上都跑（只有表、函数、触发器）；真正发出去的部分（pg_net + 定时 + 边缘函数 push-send）只在服务器上：supabase/server/0006_push.sql。
-- 谁收什么（凡是「一方提交、另一方处理」，两头都推）：
--   中方指令派给某人 → 那个人；做完了 → 下指令的人
--   新报价 → 热线；订单等中方批 → 中方
--   询单 Wholesale / S 下推等批 → 能批的人；批了 / 没批 → 申请人
--   新客户首单出库申请 → 能批的人；结果 → 申请人
--   欠款申请放行 → 中方；结果 → 申请人
--   长假申请 → 中方；结果 → 本人
--   新设备等批准 / 员工忘记密码 / 审批事项 → 中方

create table if not exists app.push_subs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  user_id uuid not null,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  lang text not null default 'zh',
  ua text,
  created_at timestamptz not null default now(),
  last_ok_at timestamptz,
  fails int not null default 0
);
alter table app.push_subs enable row level security;
create policy push_subs_own on app.push_subs for select to authenticated using (user_id = app.uid());

create table if not exists app.push_outbox (
  id bigserial primary key,
  org_id uuid not null,
  user_id uuid not null,
  title jsonb not null,          -- {zh, en, fr}
  body text,
  url text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  tries int not null default 0,
  err text
);
alter table app.push_outbox enable row level security;
create index if not exists push_outbox_pending on app.push_outbox (created_at) where sent_at is null;

-- 订阅：这台设备 / 这个浏览器收推送
create or replace function app.push_subscribe(p_org uuid, p_sub jsonb, p_lang text default 'zh', p_ua text default null)
returns int language plpgsql security definer set search_path = app, public as $$
declare v_uid uuid := app.uid();
begin
  if v_uid is null or not app.is_member(p_org) then raise exception 'PERMISSION_DENIED'; end if;
  if coalesce(p_sub->>'endpoint', '') = '' or coalesce(p_sub#>>'{keys,p256dh}', '') = '' or coalesce(p_sub#>>'{keys,auth}', '') = '' then raise exception 'BAD_SUB'; end if;
  insert into app.push_subs (org_id, user_id, endpoint, p256dh, auth, lang, ua)
  values (p_org, v_uid, p_sub->>'endpoint', p_sub#>>'{keys,p256dh}', p_sub#>>'{keys,auth}', coalesce(nullif(p_lang, ''), 'zh'), left(p_ua, 300))
  on conflict (endpoint) do update set org_id = excluded.org_id, user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, lang = excluded.lang, ua = excluded.ua, fails = 0;
  return (select count(*)::int from app.push_subs where user_id = v_uid);
end $$;

create or replace function app.push_unsubscribe(p_endpoint text)
returns int language plpgsql security definer set search_path = app, public as $$
declare v_uid uuid := app.uid();
begin
  if v_uid is null then raise exception 'PERMISSION_DENIED'; end if;
  delete from app.push_subs where endpoint = p_endpoint and user_id = v_uid;
  return (select count(*)::int from app.push_subs where user_id = v_uid);
end $$;

-- 换语言时跟着换推送的语言
create or replace function app.push_set_lang(p_lang text)
returns void language plpgsql security definer set search_path = app, public as $$
begin
  if app.uid() is null then raise exception 'PERMISSION_DENIED'; end if;
  update app.push_subs set lang = coalesce(nullif(p_lang, ''), 'zh') where user_id = app.uid();
end $$;

-- 内部：把一条提醒放进待发队列（只给开了推送的人放）
create or replace function app.push_to(p_org uuid, p_users uuid[], p_title jsonb, p_body text, p_url text)
returns void language plpgsql security definer set search_path = app, public as $$
begin
  if p_users is null or cardinality(p_users) = 0 then return; end if;
  insert into app.push_outbox (org_id, user_id, title, body, url)
  select distinct p_org, u, p_title, left(p_body, 300), p_url
  from unnest(p_users) u
  where u is not null and exists (select 1 from app.push_subs s where s.user_id = u);
end $$;

create or replace function app.push_admins(p_org uuid) returns uuid[]
language sql stable security definer set search_path = app, public as $$
  select coalesce(array_agg(user_id), '{}') from app.members where org_id = p_org and active and 'admin' = any(roles)
$$;
create or replace function app.push_role_users(p_org uuid, p_roles text[], p_admin boolean default true) returns uuid[]
language sql stable security definer set search_path = app, public as $$
  select coalesce(array_agg(user_id), '{}') from app.members where org_id = p_org and active and (roles::text[] && p_roles or (p_admin and 'admin' = any(roles)))
$$;
create or replace function app.push_emp_users(p_org uuid, p_emp uuid) returns uuid[]
language sql stable security definer set search_path = app, public as $$
  select coalesce(array_agg(user_id), '{}') from app.members where org_id = p_org and active and employee_id = p_emp
$$;
-- 能批新客户（询单下推 / 首单出库）的人 = 中方 + 设置里勾的岗位
create or replace function app.push_gate_users(p_org uuid, p_which text) returns uuid[]
language sql stable security definer set search_path = app, public as $$
  select app.push_role_users(p_org, coalesce(app.gate_roles(p_org, p_which), '{}'))
$$;
create or replace function app.push_t(zh text, en text, fr text) returns jsonb
language sql immutable as $$ select jsonb_build_object('zh', zh, 'en', en, 'fr', fr) $$;

-- 自己试一下
create or replace function app.push_test(p_org uuid)
returns int language plpgsql security definer set search_path = app, public as $$
declare n int;
begin
  if app.uid() is null or not app.is_member(p_org) then raise exception 'PERMISSION_DENIED'; end if;
  select count(*)::int into n from app.push_subs where user_id = app.uid();
  perform app.push_to(p_org, array[app.uid()], app.push_t('LA&9S 推送试一下', 'LA&9S test notification', 'LA&9S : notification de test'), '能看到这条，说明这台设备能收到提醒了。', '/#/todo');
  return n;
end $$;

-- ───────── 触发器：事情一发生就放进队列 ─────────
create or replace function app.trg_push_directive() returns trigger
language plpgsql security definer set search_path = app, public as $$
begin
  if coalesce(new.is_template, false) then return new; end if;
  if tg_op = 'INSERT' and new.assignee_employee_id is not null then
    perform app.push_to(new.org_id, app.push_emp_users(new.org_id, new.assignee_employee_id),
      case when new.urgent then app.push_t('紧急指令', 'Urgent instruction', 'Consigne urgente') else app.push_t('新指令', 'New instruction', 'Nouvelle consigne') end,
      new.title, '/#/todo');
  elsif tg_op = 'UPDATE' and new.status = 'done' and old.status is distinct from 'done' and new.created_by is not null then
    perform app.push_to(new.org_id, array[new.created_by], app.push_t('指令做完了，等你确认', 'Instruction done — please confirm', 'Consigne faite — à confirmer'), new.title, '/#/todo');
  end if;
  return new;
end $$;
create trigger push_directive after insert or update of status on app.directives for each row execute function app.trg_push_directive();

create or replace function app.trg_push_deal() returns trigger
language plpgsql security definer set search_path = app, public as $$
declare c text;
begin
  if new.kind is distinct from 'normal' then return new; end if;
  select name into c from app.customers where id = new.customer_id;
  if tg_op = 'INSERT' and new.status = 'quoted' then
    perform app.push_to(new.org_id, app.push_role_users(new.org_id, array['hotline'], false),
      app.push_t('新报价，去跟客户确认', 'New quote to confirm', 'Nouveau devis à confirmer'), coalesce(c, '') || ' · ' || coalesce(new.biz_no, ''), '/#/deal/' || new.id);
  end if;
  if new.approval = 'pending' and (tg_op = 'INSERT' or old.approval is distinct from 'pending') then
    perform app.push_to(new.org_id, app.push_admins(new.org_id), app.push_t('订单等你批', 'Order awaiting approval', 'Commande à approuver'), coalesce(c, '') || ' · ' || coalesce(new.biz_no, ''), '/#/deal/' || new.id);
  end if;
  if tg_op = 'UPDATE' then
    if new.first_ship_req_at is not null and old.first_ship_req_at is distinct from new.first_ship_req_at then
      perform app.push_to(new.org_id, app.push_gate_users(new.org_id, 'ship'), app.push_t('新客户第一次出货，等你批', 'New customer first shipment — approve?', 'Première livraison nouveau client — à approuver'), coalesce(c, '') || ' · ' || coalesce(new.biz_no, ''), '/#/deal/' || new.id);
    end if;
    if new.first_ship_req_by is not null and ((new.first_ship_ok_at is not null and old.first_ship_ok_at is null) or (new.first_ship_rejected_at is not null and old.first_ship_rejected_at is null)) then
      perform app.push_to(new.org_id, array[new.first_ship_req_by],
        case when new.first_ship_ok_at is not null then app.push_t('首单出货批了', 'First shipment approved', 'Première livraison approuvée') else app.push_t('首单出货没批', 'First shipment refused', 'Première livraison refusée') end,
        coalesce(c, '') || ' · ' || coalesce(new.biz_no, ''), '/#/deal/' || new.id);
    end if;
  end if;
  return new;
end $$;
create trigger push_deal after insert or update of status, approval, first_ship_req_at, first_ship_ok_at, first_ship_rejected_at on app.deals for each row execute function app.trg_push_deal();

create or replace function app.trg_push_inquiry() returns trigger
language plpgsql security definer set search_path = app, public as $$
declare c text;
begin
  select name into c from app.customers where id = new.customer_id;
  if new.push_req_at is not null and old.push_req_at is distinct from new.push_req_at then
    perform app.push_to(new.org_id, app.push_gate_users(new.org_id, 'quote'), app.push_t('新客户要定档位，等你批', 'New customer tier — approve?', 'Catégorie nouveau client — à approuver'), coalesce(c, '') || ' · ' || coalesce(new.iq_no, ''), '/#/inquiry');
  end if;
  if new.push_dec_at is not null and old.push_dec_at is null and new.push_req_by is not null then
    perform app.push_to(new.org_id, array[new.push_req_by],
      case when new.push_dec_ok then app.push_t('询单批了，已成报价', 'Inquiry approved — quote created', 'Demande approuvée — devis créé') else app.push_t('询单没批', 'Inquiry refused', 'Demande refusée') end,
      coalesce(c, '') || ' · ' || coalesce(new.iq_no, ''), '/#/inquiry');
  end if;
  return new;
end $$;
create trigger push_inquiry after update of push_req_at, push_dec_at on app.inquiries for each row execute function app.trg_push_inquiry();

create or replace function app.trg_push_debt_rel() returns trigger
language plpgsql security definer set search_path = app, public as $$
declare c text;
begin
  select name into c from app.customers where id = new.customer_id;
  if tg_op = 'INSERT' then
    perform app.push_to(new.org_id, app.push_admins(new.org_id), app.push_t('欠款申请放行，等你批', 'Debt release request', 'Demande de déblocage (dette)'), coalesce(c, '') || ' · ' || coalesce(new.reason, ''), '/#/todo');
  elsif new.status is distinct from old.status and new.status in ('approved', 'rejected') and new.requested_by is not null then
    perform app.push_to(new.org_id, array[new.requested_by],
      case when new.status = 'approved' then app.push_t('放行批了', 'Release approved', 'Déblocage approuvé') else app.push_t('放行没批', 'Release refused', 'Déblocage refusé') end, coalesce(c, ''), '/#/todo');
  end if;
  return new;
end $$;
create trigger push_debt_rel after insert or update of status on app.debt_releases for each row execute function app.trg_push_debt_rel();

create or replace function app.trg_push_leave() returns trigger
language plpgsql security definer set search_path = app, public as $$
declare e text;
begin
  select coalesce(short_name, full_name) into e from app.employees where id = new.employee_id;
  if tg_op = 'INSERT' and new.status = 'pending' then
    perform app.push_to(new.org_id, app.push_admins(new.org_id), app.push_t('长假申请，等你批', 'Leave request', 'Demande de congé'), coalesce(e, ''), '/#/attendance');
  elsif tg_op = 'UPDATE' and new.status is distinct from old.status and new.status in ('approved', 'rejected') then
    perform app.push_to(new.org_id, app.push_emp_users(new.org_id, new.employee_id),
      case when new.status = 'approved' then app.push_t('长假批了', 'Leave approved', 'Congé approuvé') else app.push_t('长假没批', 'Leave refused', 'Congé refusé') end, coalesce(new.decide_note, ''), '/#/attendance');
  end if;
  return new;
end $$;
create trigger push_leave after insert or update of status on app.long_leaves for each row execute function app.trg_push_leave();

create or replace function app.trg_push_admin_ask() returns trigger
language plpgsql security definer set search_path = app, public as $$
declare t jsonb; b text;
begin
  if tg_table_name = 'devices' then
    if new.status is distinct from 'pending' then return new; end if;
    t := app.push_t('新设备等你批准', 'New device awaiting approval', 'Nouvel appareil à approuver'); b := coalesce(new.label, '');
  elsif tg_table_name = 'staff_reset_requests' then
    t := app.push_t('员工忘记密码', 'Staff forgot password', 'Mot de passe oublié'); b := coalesce(new.login, '');
  else
    if new.status is distinct from 'pending' then return new; end if;
    t := app.push_t('有事等你定', 'Decision needed', 'Décision à prendre'); b := coalesce(new.title, '');
  end if;
  perform app.push_to(new.org_id, app.push_admins(new.org_id), t, b, case when tg_table_name = 'decisions' then '/#/decisions' else '/#/todo' end);
  return new;
end $$;
create trigger push_device after insert on app.devices for each row execute function app.trg_push_admin_ask();
create trigger push_reset after insert on app.staff_reset_requests for each row execute function app.trg_push_admin_ask();
create trigger push_decision after insert on app.decisions for each row execute function app.trg_push_admin_ask();

grant execute on function app.push_subscribe(uuid, jsonb, text, text), app.push_unsubscribe(text), app.push_set_lang(text), app.push_test(uuid) to authenticated;
