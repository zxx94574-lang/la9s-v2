-- 0144 (Frank 12-07)：房间名改成「T/X/I」后选不出货架和层 —— 房间名原来只认字母数字。现在除了「-」（它是 房间-货架-层 的分隔）和空格，什么都行
create or replace function app.bin_upsert(p_org uuid, p_code text) returns uuid language plpgsql security definer set search_path = app, public as $$
declare c text := upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g')); m text[]; v uuid; r jsonb;
begin
  if not app.is_member(p_org) then raise exception 'PERMISSION_DENIED'; end if;
  m := regexp_match(c, '^([^-]+)(?:-([A-Z])-([0-9]{1,2}))?$');
  if m is null then raise exception 'VALIDATION: 库位「%」格式不对：房间-货架-层，例 SS-A-1；LR / SLR 直接写房间名', p_code; end if;
  select x into r from jsonb_array_elements(app.bin_rooms(p_org)) x where upper(x->>'room') = m[1];
  if r is null then raise exception 'VALIDATION: 没有「%」这个房间（库位布局里有：%）', m[1], (select string_agg(x->>'room', ' / ') from jsonb_array_elements(app.bin_rooms(p_org)) x); end if;
  if coalesce(r->>'shelves', '') = '' then
    if m[2] is not null then raise exception 'VALIDATION: % 没有货架，库位直接写 %', m[1], m[1]; end if;
  else
    if m[2] is null then raise exception 'VALIDATION: % 要写到货架和层，例 %-A-1', m[1], m[1]; end if;
    if position(m[2] in upper(r->>'shelves')) = 0 then raise exception 'VALIDATION: % 只有货架 %', m[1], r->>'shelves'; end if;
    if m[3]::int < 1 or m[3]::int > coalesce((r->>'levels')::int, 0) then raise exception 'VALIDATION: % 的货架只有 1–% 层', m[1], r->>'levels'; end if;
  end if;
  insert into app.bins (org_id, code, room, shelf, level) values (p_org, c, m[1], m[2], m[3]::int) on conflict (org_id, code) do nothing;
  select id into v from app.bins where org_id = p_org and code = c;
  return v;
end $$;

create or replace function app.count_task_make(p_count uuid, p_emp uuid, p_shelves text[], p_category uuid) returns uuid
language plpgsql security definer set search_path = app, public as $$
declare v_org uuid; v uuid; s text; m text[]; r jsonb; v_who text; v_sh text[];
begin
  select org_id into v_org from app.counts where id = p_count and status = 'open';
  if v_org is null then raise exception 'NOT_FOUND: 盘点不在进行中'; end if;
  if p_emp is null or not exists (select 1 from app.employees where id = p_emp and org_id = v_org) then raise exception 'VALIDATION: 选谁来盘'; end if;
  v_sh := array(select distinct upper(trim(x)) from unnest(coalesce(p_shelves, '{}')) x where trim(x) <> '');
  if cardinality(v_sh) = 0 then raise exception 'VALIDATION: 选要盘的货架'; end if;
  foreach s in array v_sh loop
    m := regexp_match(s, '^([^-]+)(?:-([A-Z]))?$');
    if m is null then raise exception 'VALIDATION: 货架「%」不对，例 SS-A；没货架的房间写房间名', s; end if;
    select x into r from jsonb_array_elements(app.bin_rooms(v_org)) x where upper(x->>'room') = m[1];
    if r is null then raise exception 'VALIDATION: 没有「%」这个房间', m[1]; end if;
    if coalesce(r->>'shelves', '') <> '' and (m[2] is null or position(m[2] in upper(r->>'shelves')) = 0) then raise exception 'VALIDATION: % 没有货架「%」', m[1], coalesce(m[2], ''); end if;
    select e.short_name into v_who from app.count_tasks t join app.employees e on e.id = t.employee_id where t.count_id = p_count and s = any(t.shelves) limit 1;
    if v_who is not null then raise exception 'VALIDATION: 货架 % 已经派给 % 了（一个货架只派一个人）', s, v_who; end if;
  end loop;
  if p_category is not null and not exists (select 1 from app.categories where id = p_category and org_id = v_org) then raise exception 'VALIDATION: 种类不对'; end if;
  insert into app.count_tasks (count_id, employee_id, scope, shelves, category_id)
  values (p_count, p_emp, array_to_string(v_sh, '、'), v_sh, p_category) returning id into v;
  return v;
end $$;
