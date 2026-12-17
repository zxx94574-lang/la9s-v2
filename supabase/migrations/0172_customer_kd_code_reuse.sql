-- 0172（12-17 Frank）
-- ① 客户档案多一列「金蝶」：这个客户编码在金蝶里建了没有。现有的默认算建了；系统自己发的新编码默认「没录」，
--    中方 / 财务在金蝶建好同号客户后手动点确认才消。编码一变（含接手别人空出来的编码）→ 自动回到「没录」。
-- ② 空出来的编码能再用：老客户不做了 → 中方「放出编码」（客户转停用、编码进空号池）→ 下一个新客户先用池里最小的号，没有才往后排。
alter table app.customers add column if not exists kd_in_at timestamptz, add column if not exists kd_in_by uuid;

-- 现有的：有编码的都算金蝶里有；例外 = 系统自动发的号（操作记录 auto_customer_code）—— 那些金蝶里肯定还没有
update app.customers c set kd_in_at = now()
 where c.code is not null and c.kd_in_at is null
   and not exists (select 1 from app.audit_log a where a.action = 'auto_customer_code' and a.entity_id = c.id);

create table if not exists app.customer_code_free (
  org_id uuid not null references app.orgs(id), code text not null,
  from_customer uuid references app.customers(id), from_name text, reason text,
  freed_at timestamptz not null default now(), freed_by uuid,
  used_by uuid references app.customers(id), used_at timestamptz,
  id uuid primary key default gen_random_uuid());
create index if not exists customer_code_free_open on app.customer_code_free (org_id, code) where used_by is null;
alter table app.customer_code_free enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'app' and tablename = 'customer_code_free' and policyname = 'ccf_read') then
    create policy ccf_read on app.customer_code_free for select to authenticated using (app.is_member(org_id));
  end if;
end $$;
grant select on app.customer_code_free to authenticated;

-- 下一个客户编码：先用空号池里同前缀最小的，没有才 最大号 + 1（池里还没用掉的号也算占着，不会撞）
create or replace function app.next_customer_code(p_org uuid, p_country text)
returns text language plpgsql security definer set search_path = app, public as $$
declare pre text := upper(coalesce(nullif(trim(p_country), ''), 'CI')); n int; v text;
begin
  if pre !~ '^[A-Z]{2}$' then pre := 'CI'; end if;
  select f.code into v from app.customer_code_free f
   where f.org_id = p_org and f.used_by is null and f.code ~ ('^' || pre || '\d+$')
     and not exists (select 1 from app.customers c where c.org_id = p_org and c.code = f.code)
   order by substring(f.code from 3)::int limit 1;
  if v is not null then return v; end if;
  select coalesce(max(x), 0) + 1 into n from (
    select substring(code from 3)::int as x from app.customers where org_id = p_org and code ~ ('^' || pre || '\d+$')
    union all select substring(code from 3)::int from app.customer_code_free where org_id = p_org and code ~ ('^' || pre || '\d+$')) t;
  return pre || lpad(n::text, greatest(4, length(n::text)), '0');
end $$;

-- 编码一变：金蝶状态回到「没录」；用的是池里的号 → 记下被谁用了
create or replace function app.trg_customer_code_change() returns trigger language plpgsql security definer set search_path = app, public as $$
begin
  if new.code is distinct from old.code then
    if new.kd_in_at is not distinct from old.kd_in_at then new.kd_in_at := null; new.kd_in_by := null; end if;
    if new.code is not null then
      update app.customer_code_free set used_by = new.id, used_at = now() where org_id = new.org_id and code = new.code and used_by is null;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_customer_code_change on app.customers;
create trigger trg_customer_code_change before update of code on app.customers for each row execute function app.trg_customer_code_change();

-- 金蝶里建好了 / 其实没建：中方、财务点
create or replace function app.customer_kd_mark(p_customer uuid, p_yes boolean)
returns void language plpgsql security definer set search_path = app, public as $$
declare c app.customers;
begin
  select * into c from app.customers where id = p_customer for update;
  if c.id is null then raise exception 'NOT_FOUND: 没有这个客户'; end if;
  if not coalesce(app.has_role(c.org_id, array['admin','finance']::app.role_name[]), false) then raise exception 'PERMISSION_DENIED: 只有中方 / 财务能确认金蝶里建没建'; end if;
  if p_yes and c.code is null then raise exception 'INVALID: 这位客户还没有编码，金蝶里没法建'; end if;
  update app.customers set kd_in_at = case when p_yes then now() else null end, kd_in_by = case when p_yes then auth.uid() else null end, updated_at = now() where id = p_customer;
  perform app.audit(c.org_id, 'customer_kd_mark', 'customers', p_customer, jsonb_build_object('code', c.code, 'yes', p_yes));
end $$;

-- 放出编码：客户不做了。只中方；还有欠款 / 预付、还有没走完的单的不让放。客户转停用、编码进空号池。
create or replace function app.customer_code_release(p_customer uuid, p_reason text)
returns text language plpgsql security definer set search_path = app, public as $$
declare c app.customers; v_bal numeric; v_open int;
begin
  select * into c from app.customers where id = p_customer for update;
  if c.id is null then raise exception 'NOT_FOUND: 没有这个客户'; end if;
  perform app.require_role(c.org_id, 'admin');
  if c.code is null then raise exception 'INVALID: 这位客户没有编码'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'INVALID: 写一句为什么放出这个编码'; end if;
  select coalesce(max(abs(b)), 0) into v_bal from (select sum(amount) as b from app.ar_entries where customer_id = p_customer group by currency) t;
  if v_bal > 0.5 then raise exception 'CONFLICT: 这位客户账上还有 % 没清（欠款 / 预付），清了才能放出编码', v_bal; end if;
  select count(*) into v_open from app.deals where customer_id = p_customer and status not in ('shipped', 'cancelled') and kind = 'normal';
  if v_open > 0 then raise exception 'CONFLICT: 这位客户还有 % 张单没走完', v_open; end if;
  insert into app.customer_code_free (org_id, code, from_customer, from_name, reason, freed_by) values (c.org_id, c.code, c.id, c.name, trim(p_reason), auth.uid());
  update app.customers set code = null, status = 'inactive', kd_in_at = null, kd_in_by = null, updated_at = now() where id = p_customer;
  perform app.audit(c.org_id, 'customer_code_release', 'customers', p_customer, jsonb_build_object('code', c.code, 'reason', trim(p_reason)));
  return c.code;
end $$;

-- 放错了：还没被别人用的号，拿回去
create or replace function app.customer_code_takeback(p_free uuid)
returns void language plpgsql security definer set search_path = app, public as $$
declare f app.customer_code_free;
begin
  select * into f from app.customer_code_free where id = p_free for update;
  if f.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(f.org_id, 'admin');
  if f.used_by is not null then raise exception 'CONFLICT: 这个编码已经给了别的客户，拿不回来了'; end if;
  if exists (select 1 from app.customers where org_id = f.org_id and code = f.code) then raise exception 'CONFLICT: 这个编码已经有人在用'; end if;
  update app.customers set code = f.code, status = 'active', updated_at = now() where id = f.from_customer;
  update app.customer_code_free set used_by = f.from_customer, used_at = now() where id = p_free;
  perform app.audit(f.org_id, 'customer_code_takeback', 'customers', f.from_customer, jsonb_build_object('code', f.code));
end $$;

revoke all on function app.next_customer_code(uuid, text), app.trg_customer_code_change(), app.customer_kd_mark(uuid, boolean), app.customer_code_release(uuid, text), app.customer_code_takeback(uuid) from public;
grant execute on function app.customer_kd_mark(uuid, boolean), app.customer_code_release(uuid, text), app.customer_code_takeback(uuid) to authenticated;
