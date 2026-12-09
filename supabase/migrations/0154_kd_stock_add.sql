-- 0154：服务器上一句查询最长 20 万字，即时库存一次传不完 → 第一块用 kd_stock_load（先清上一份），后面几块用这个接着加
create or replace function app.kd_stock_add(p_org uuid, p_as_of date, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare n int; t numeric;
begin
  perform app.require_role(p_org, 'admin');
  insert into app.kd_stock (org_id, as_of, code, name, model, cat, wh, qty, imported_by)
  select p_org, coalesce(p_as_of, current_date), trim(r->>'code'), nullif(r->>'name', ''), nullif(r->>'model', ''), nullif(r->>'cat', ''), trim(r->>'wh'), (r->>'qty')::numeric, app.uid()
  from jsonb_array_elements(p_rows) r where coalesce(trim(r->>'code'), '') <> '' and coalesce(trim(r->>'wh'), '') <> '' and nullif(r->>'qty', '') is not null;
  select count(*), coalesce(sum(qty), 0) into n, t from app.kd_stock where org_id = p_org;
  return jsonb_build_object('n', n, 'total', t);
end $$;
do $$ begin if exists (select 1 from pg_roles where rolname = 'authenticated') then
  revoke all on function app.kd_stock_add(uuid, date, jsonb) from public;
  grant execute on function app.kd_stock_add(uuid, date, jsonb) to authenticated;
end if; end $$;
