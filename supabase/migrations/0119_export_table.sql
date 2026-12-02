-- 0119 服务器上的「导出整库」（12-01 深检发现）
-- 0115 把成本 / 工资列在数据库层收回以后，中方在网页里 select * 这几张表会被拒（products / employees / shipment_lines / fob_lines / staff_accounts …），
-- 「导出整库」= 唯一能自己拿在手里的备份，就坏了。做一个只给中方用的整表导出入口：一次一张表、只导本公司的行。
create or replace function app.export_table(p_org uuid, p_table text) returns jsonb
language plpgsql stable security definer set search_path = app, public as $$
declare v jsonb; v_has_org boolean;
begin
  perform app.require_role(p_org, 'admin');
  if p_table = 'account_otps' or not exists (select 1 from information_schema.tables where table_schema = 'app' and table_type = 'BASE TABLE' and table_name = p_table) then
    raise exception 'NOT_FOUND: 没有这张表';
  end if;
  select exists (select 1 from information_schema.columns where table_schema = 'app' and table_name = p_table and column_name = 'org_id') into v_has_org;
  if p_table = 'orgs' then
    execute 'select coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) from app.orgs t where t.id = $1' into v using p_org;
  elsif v_has_org then
    execute format('select coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) from app.%I t where t.org_id = $1', p_table) into v using p_org;
  else
    execute format('select coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) from app.%I t', p_table) into v;
  end if;
  return v;
end $$;
revoke execute on function app.export_table(uuid, text) from public;
do $$ begin if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function app.export_table(uuid, text) to authenticated; end if; end $$;
