-- 0175（624 ④，Frank 12-15「全站修改记录 + 单条回退」）
-- 档案类的表（客户 / 物料 / 员工 / 资金账户 / 种类）每改一次，自动记下「哪几个字段 改前 → 改后、谁、什么时候」；
-- 中方在「变更记录」里能把某一条退回去（写原因）。只退那一条改动的字段；之后又被人改过的字段不让退（先退后面那条）。
-- 设置（org_settings）原来就记了改前 / 改后，也能单条退回。业务单据（订单 / 出库 / 收款）不在这里退 —— 它们有自己的撤销 / 作废流程，动账动库存。

create table if not exists app.row_history (
  id bigint generated always as identity primary key,
  org_id uuid not null,
  tbl text not null,
  row_id uuid not null,
  label text,
  op text not null,                 -- update / insert / delete
  old jsonb, new jsonb,             -- 只放改了的字段；太大的（照片等）记 "__big__"
  at timestamptz not null default now(),
  user_id uuid,
  reverted_by bigint,               -- 被哪条回退记录退回去了
  revert_of bigint,                 -- 这条本身是退回哪一条
  note text
);
create index if not exists row_history_org_at on app.row_history (org_id, at desc);
create index if not exists row_history_row on app.row_history (tbl, row_id, at desc);
alter table app.row_history enable row level security;
create policy row_history_read on app.row_history for select using (app.has_role(org_id, array['admin']::app.role_name[]));
grant select on app.row_history to authenticated;

create or replace function app.trg_row_history()
returns trigger language plpgsql security definer set search_path = app, public as $$
declare o jsonb; n jsonb; ko jsonb := '{}'; kn jsonb := '{}'; k text; v_org uuid; v_label text; v_skip text[] := array['updated_at','updated_by','created_at','created_by','last_seen_at','seen_at'];
begin
  if tg_op = 'UPDATE' then o := to_jsonb(old); n := to_jsonb(new);
  elsif tg_op = 'INSERT' then o := '{}'; n := to_jsonb(new);
  else o := to_jsonb(old); n := '{}'; end if;
  if tg_op = 'UPDATE' then
    for k in select jsonb_object_keys(n) loop
      if k = any(v_skip) then continue; end if;
      if (o -> k) is distinct from (n -> k) then
        ko := ko || jsonb_build_object(k, case when length(coalesce(o ->> k, '')) > 2000 then '"__big__"'::jsonb else o -> k end);
        kn := kn || jsonb_build_object(k, case when length(coalesce(n ->> k, '')) > 2000 then '"__big__"'::jsonb else n -> k end);
      end if;
    end loop;
    if ko = '{}' then return new; end if;
  end if;
  v_org := coalesce((n ->> 'org_id')::uuid, (o ->> 'org_id')::uuid);
  if v_org is null then return coalesce(new, old); end if;
  v_label := case tg_table_name
    when 'customers' then concat_ws(' ', coalesce(n ->> 'code', o ->> 'code'), coalesce(n ->> 'name', o ->> 'name'))
    when 'products' then concat_ws(' ', coalesce(n ->> 'code', o ->> 'code'), coalesce(n ->> 'model', o ->> 'model'))
    when 'employees' then concat_ws(' ', coalesce(n ->> 'emp_no', o ->> 'emp_no'), coalesce(n ->> 'short_name', o ->> 'short_name'))
    else coalesce(n ->> 'name', o ->> 'name') end;
  insert into app.row_history (org_id, tbl, row_id, label, op, old, new, user_id, revert_of)
  values (v_org, tg_table_name, coalesce((n ->> 'id')::uuid, (o ->> 'id')::uuid), v_label, lower(tg_op),
    case when tg_op = 'UPDATE' then ko when tg_op = 'DELETE' then '{}' else null end,
    case when tg_op = 'UPDATE' then kn else null end, app.uid(), nullif(current_setting('app.revert_of', true), '')::bigint);
  return coalesce(new, old);
end $$;

do $$ declare t text; begin
  foreach t in array array['customers', 'products', 'employees', 'cash_accounts', 'categories'] loop
    execute format('create or replace trigger trg_row_history after update or insert or delete on app.%I for each row execute function app.trg_row_history()', t);
  end loop;
end $$;

-- 中方看：档案改动清单（谁 / 哪张表 / 哪一条 / 改了哪些字段）
create or replace function app.row_history_list(p_org uuid, p_limit int default 500)
returns table (id bigint, at timestamptz, who text, tbl text, row_id uuid, label text, op text, old jsonb, new jsonb, reverted_by bigint, revert_of bigint, note text)
language plpgsql stable security definer set search_path = app, public as $$
#variable_conflict use_column
begin
  perform app.require_role(p_org, 'admin');
  return query select h.id, h.at, coalesce(e.short_name, '系统'), h.tbl, h.row_id, h.label, h.op, h.old, h.new, h.reverted_by, h.revert_of, h.note
    from app.row_history h left join app.members m on m.user_id = h.user_id and m.org_id = h.org_id left join app.employees e on e.id = m.employee_id
    where h.org_id = p_org order by h.at desc, h.id desc limit p_limit;
end $$;

-- 单条回退：只退这条改了的字段；那几个字段现在的值必须还是这条「改后」的值（否则说明之后又改过）
create or replace function app.row_history_revert(p_id bigint, p_reason text)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare h app.row_history; cur jsonb; k text; v_set text := ''; v_new bigint;
begin
  select * into h from app.row_history where id = p_id;
  if h.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(h.org_id, 'admin');
  if coalesce(trim(p_reason), '') = '' then raise exception 'VALIDATION: 写一句为什么退回去'; end if;
  if h.op <> 'update' then raise exception 'VALIDATION: 只有「改」能退回；新建 / 删除的请在原来的页面处理'; end if;
  if h.reverted_by is not null then raise exception 'VALIDATION: 这一条已经退回过了'; end if;
  if h.tbl not in ('customers', 'products', 'employees', 'cash_accounts', 'categories') then raise exception 'VALIDATION: 这张表不能退回'; end if;
  execute format('select to_jsonb(t) from app.%I t where id = $1', h.tbl) into cur using h.row_id;
  if cur is null then raise exception 'VALIDATION: 这一条已经被删掉了'; end if;
  for k in select jsonb_object_keys(h.old) loop
    if h.old -> k = '"__big__"'::jsonb or h.new -> k = '"__big__"'::jsonb then raise exception 'VALIDATION: 这条改的是照片 / 大文件（%），不能这样退，到档案里重新传', k; end if;
    if (cur -> k) is distinct from (h.new -> k) then raise exception 'VALIDATION: 「%」之后又被改过了（现在是 %），先退后面那一条', k, coalesce(cur ->> k, '空'); end if;
    v_set := v_set || case when v_set = '' then '' else ', ' end || format('%I = s.%I', k, k);
  end loop;
  perform set_config('app.revert_of', h.id::text, true);
  perform set_config('app.tier_ok', '1', true);   -- 客户档位：中方退回 = 中方定的
  execute format('update app.%I t set %s from (select * from jsonb_populate_record(null::app.%I, $1)) s where t.id = $2', h.tbl, v_set, h.tbl)
    using cur || h.old, h.row_id;
  perform set_config('app.revert_of', '', true);
  select max(id) into v_new from app.row_history where revert_of = h.id;
  update app.row_history set reverted_by = v_new where id = h.id;
  update app.row_history set note = p_reason where id = v_new;
  perform app.audit(h.org_id, 'row_history_revert', h.tbl, h.row_id, jsonb_build_object('history_id', h.id, 'fields', (select jsonb_agg(x) from jsonb_object_keys(h.old) x), 'reason', p_reason));
  return jsonb_build_object('reverted', h.id, 'new_history', v_new);
end $$;

-- 设置单条退回（变更记录里「改设置」那一行）：现在的值还是那次「改后」的值才能退
create or replace function app.setting_revert(p_audit bigint, p_reason text)
returns void language plpgsql security definer set search_path = app, public as $$
declare a app.audit_log; cur jsonb;
begin
  select * into a from app.audit_log where id = p_audit;
  if a.id is null or a.action not in ('set_org_setting', 'reset_setting') then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(a.org_id, 'admin');
  if coalesce(trim(p_reason), '') = '' then raise exception 'VALIDATION: 写一句为什么退回去'; end if;
  select value into cur from app.org_settings where org_id = a.org_id and key = a.detail ->> 'key';
  if cur is distinct from (a.detail -> 'new') then raise exception 'VALIDATION: 这个设置之后又被改过了，先退后面那一条'; end if;
  perform app.set_org_setting(a.org_id, a.detail ->> 'key', a.detail -> 'old');
  perform app.audit(a.org_id, 'setting_revert', 'org_settings', null, jsonb_build_object('audit_id', a.id, 'key', a.detail ->> 'key', 'reason', p_reason));
end $$;

revoke all on function app.trg_row_history() from public;
revoke all on function app.row_history_list(uuid, int), app.row_history_revert(bigint, text), app.setting_revert(bigint, text) from public;
grant execute on function app.row_history_list(uuid, int), app.row_history_revert(bigint, text), app.setting_revert(bigint, text) to authenticated;
