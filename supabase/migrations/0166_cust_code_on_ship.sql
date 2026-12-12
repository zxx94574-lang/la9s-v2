-- 614 (Frank 12-12)：新客户的正式编码第一次出库时自动发。
-- 出库之前一直用临时编码（T-CI-…）；第一张出库单建好那一刻拿这个国家前缀的下一个号（CI0703、BF0003…，四位，不够补 0）。
-- 出库前取消 = 根本没发号，所以编码天然连着；发出去的号以后不收回（出库单撤销也不动）。
-- 中方「转正式」时也可以自己填一个号（老做法），填了就不再自动发。

create or replace function app.next_customer_code(p_org uuid, p_country text)
returns text language plpgsql security definer set search_path = app, public as $$
declare pre text := upper(coalesce(nullif(trim(p_country), ''), 'CI')); n int;
begin
  if pre !~ '^[A-Z]{2}$' then pre := 'CI'; end if;
  select coalesce(max(substring(code from 3)::int), 0) + 1 into n from app.customers where org_id = p_org and code ~ ('^' || pre || '\d+$');
  return pre || lpad(n::text, greatest(4, length(n::text)), '0');
end $$;

create or replace function app.trg_cust_code_on_ship() returns trigger language plpgsql security definer set search_path = app, public as $$
declare c app.customers; v text;
begin
  select cu.* into c from app.customers cu join app.deals d on d.customer_id = cu.id where d.id = new.deal_id for update of cu;
  if c.id is null or c.code is not null then return new; end if;
  perform pg_advisory_xact_lock(hashtext('la9s.custcode.' || c.org_id::text));   -- 两张出库同时建也不会拿到同一个号
  v := app.next_customer_code(c.org_id, c.country);
  update app.customers set code = v, status = case when status = 'prospect' and tier is not null then 'active' else status end, updated_at = now() where id = c.id;
  perform app.audit(c.org_id, 'auto_customer_code', 'customers', c.id, jsonb_build_object('code', v, 'temp_code', c.temp_code, 'shipment', new.id));
  return new;
end $$;
drop trigger if exists trg_cust_code_on_ship on app.shipments;
create trigger trg_cust_code_on_ship after insert on app.shipments for each row execute function app.trg_cust_code_on_ship();

-- 转正式：编码可以不填 —— 先定档位 / 归属，状态留在潜客；第一次出库时自动发号并转成正式客户（正式客户必须有编码，0001 的约束）
create or replace function app.activate_customer(p_customer uuid, p_code text, p_tier app.customer_tier, p_owner uuid default null)
returns void language plpgsql security definer set search_path = app, public as $$
declare c app.customers; v text := nullif(upper(trim(coalesce(p_code, ''))), '');
begin
  select * into c from app.customers where id = p_customer for update;
  perform app.require_role(c.org_id, 'admin');
  if v is not null and exists (select 1 from app.customers where org_id = c.org_id and code = v and id <> p_customer) then raise exception 'CONFLICT: 编码已被占用'; end if;
  update app.customers set code = coalesce(v, code), tier = p_tier, status = case when coalesce(v, code) is not null then 'active' else status end,
    owner_employee_id = coalesce(p_owner, owner_employee_id), updated_at = now() where id = p_customer;
  perform app.audit(c.org_id, 'activate_customer', 'customers', p_customer, jsonb_build_object('code', v, 'tier', p_tier));
end $$;

revoke all on function app.next_customer_code(uuid, text) from public;
revoke all on function app.trg_cust_code_on_ship() from public;
