-- 622 (Frank 12-14)：屏的通用性整合。来源两种：
--   ① 金蝶「采购订单列表」的「物料兼容性」列 —— 按物料编码，直接写进 products.shared_models；
--   ② 「通用机型表」（CY 系）—— 一组 = 型号（可能 X6515/X6516/X6517 好几个）+ 通用机型（原样写法「infinix Smart8（X6525B）」）。
--      按型号对屏：型号正好一样的直接写；只是写在「ORG BG6M/X6525/…」这种组合型号里的、或一个都对不上的，进待确认，中方点了才写。
-- 只加不删；每一条记来源和批次（compat_log），能按批次整批撤回（compat_undo）。写法原样保留，搜的时候前端忽略空格括号。

create or replace function app.tight(t text) returns text language sql immutable as $$
  select upper(regexp_replace(coalesce(t, ''), '[\s\-_.·/()（）\[\]【】,，、;；:：+''"]', '', 'g'));
$$;

create table if not exists app.compat_log (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.orgs(id),
  product_id uuid not null references app.products(id),
  entry text not null,
  source text not null,            -- kingdee / table / confirm
  batch text not null,
  created_by uuid default app.uid(),
  created_at timestamptz not null default now(),
  undone_at timestamptz
);
create index if not exists compat_log_batch on app.compat_log (org_id, batch);
alter table app.compat_log enable row level security;
drop policy if exists compat_log_read on app.compat_log;
create policy compat_log_read on app.compat_log for select using (app.is_member(org_id));

create table if not exists app.compat_pending (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.orgs(id),
  label text not null,             -- 表里的型号（X6525 / G13 …）
  entries text[] not null,         -- 要写进去的通用机型（原样）
  candidates uuid[] not null default '{}',   -- 系统猜的屏（组合型号里含这个型号的）
  batch text not null,
  status text not null default 'open',       -- open / done / dismissed
  product_ids uuid[],
  decided_by uuid, decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists compat_pending_open on app.compat_pending (org_id, status);
alter table app.compat_pending enable row level security;
drop policy if exists compat_pending_read on app.compat_pending;
create policy compat_pending_read on app.compat_pending for select using (app.is_member(org_id));

-- 往一个物料里加通用机型：已经有（忽略写法差异）的不重复加；返回加了几条
create or replace function app.compat_add(p_org uuid, p_product uuid, p_entries text[], p_source text, p_batch text)
returns int language plpgsql security definer set search_path = app, public as $$
declare cur text[]; e text; n int := 0; seen text[];
begin
  select coalesce(shared_models, '{}') into cur from app.products where id = p_product and org_id = p_org for update;
  if not found then return 0; end if;
  seen := array(select app.tight(x) from unnest(cur) x);
  foreach e in array coalesce(p_entries, '{}') loop
    e := btrim(e);
    if e = '' or app.tight(e) = '' or app.tight(e) = any(seen) then continue; end if;
    cur := cur || e; seen := seen || app.tight(e); n := n + 1;
    insert into app.compat_log (org_id, product_id, entry, source, batch) values (p_org, p_product, e, p_source, p_batch);
  end loop;
  if n > 0 then update app.products set shared_models = cur where id = p_product; end if;
  return n;
end $$;

-- 金蝶兼容性一格拆成几条：按 、 , ， ; ； 换行 拆，「/」不拆（「BD4A/BD4I/BD4J（POP5PRO)」是一条）
create or replace function app.compat_split(t text) returns text[] language sql immutable as $$
  select coalesce(array(select v from (select btrim(x) v, min(n) n from regexp_split_to_table(coalesce(t, ''), '[、,，;；\n\r]+') with ordinality t(x, n) where btrim(x) <> '' group by btrim(x)) s order by n), '{}');
$$;

-- 一个型号字段拆成能拿来对的词：「ORG BG6M/X6525/KJ5/X6528」→ BG6M X6525 KJ5 X6528 ORGBG6MX6525KJ5X6528
create or replace function app.model_tokens(m text) returns text[] language sql immutable as $$
  select array(select distinct app.tight(x) from regexp_split_to_table(coalesce(m, ''), '[/、,，\s]+') x where app.tight(x) <> '' union select app.tight(m));
$$;

-- 导入：p = {batch, kd: [{code, compat}], groups: [{key, entries: [..]}]}；返回各数
create or replace function app.compat_import(p_org uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = app, public as $$
declare v_batch text := coalesce(nullif(p->>'batch', ''), 'compat-' || to_char(now(), 'YYYYMMDD-HH24MI')); r jsonb; pid uuid; n int;
  kd_codes int := 0; kd_added int := 0; kd_miss int := 0; g_direct int := 0; g_added int := 0; g_pending int := 0;
  toks text[]; ents text[]; exact uuid[]; part uuid[];
begin
  perform app.require_role(p_org, 'admin');
  for r in select * from jsonb_array_elements(coalesce(p->'kd', '[]')) loop
    select id into pid from app.products where org_id = p_org and code = r->>'code';
    if pid is null then kd_miss := kd_miss + 1; continue; end if;
    n := app.compat_add(p_org, pid, app.compat_split(r->>'compat'), 'kingdee', v_batch);
    kd_codes := kd_codes + 1; kd_added := kd_added + n;
  end loop;
  for r in select * from jsonb_array_elements(coalesce(p->'groups', '[]')) loop
    ents := array(select btrim(x) from jsonb_array_elements_text(coalesce(r->'entries', '[]')) x where btrim(x) <> '' and btrim(x) !~ '^(原配)?全系(所有版本)?全通$');
    -- 「全系全通」那一行：互相通用的就是型号本身（X6525/X6526/X6528/BG6/BG7），整串当一条存
    if cardinality(ents) = 0 then ents := array[btrim(r->>'key')]; end if;
    toks := array(select app.tight(regexp_replace(x, '(原配|改配.*|钢化.*|点胶.*|高刷|全通)', '', 'g')) from regexp_split_to_table(coalesce(r->>'key', ''), '[/、,，]+') x
                  where length(app.tight(regexp_replace(x, '(原配|改配.*|钢化.*|点胶.*|高刷|全通)', '', 'g'))) >= 2
                    and app.tight(regexp_replace(x, '(原配|改配.*|钢化.*|点胶.*|高刷|全通)', '', 'g')) ~ '[A-Z]');   -- 光是数字（「13」）不拿来对，免得对到 IPO 13
    if cardinality(toks) = 0 then continue; end if;
    -- 只认屏（LCD）：型号正好是这个词的 = 直接写；组合型号里含这个词的 = 候选
    select coalesce(array_agg(p2.id), '{}') into exact from app.products p2 join app.categories c on c.id = p2.category_id
      where p2.org_id = p_org and p2.active and c.name = 'LCD' and app.tight(p2.model) = any(toks);
    select coalesce(array_agg(p2.id), '{}') into part from app.products p2 join app.categories c on c.id = p2.category_id
      where p2.org_id = p_org and p2.active and c.name = 'LCD' and not (p2.id = any(exact)) and app.model_tokens(p2.model) && toks;
    foreach pid in array exact loop
      n := app.compat_add(p_org, pid, ents, 'table', v_batch); g_added := g_added + n;
    end loop;
    if cardinality(exact) > 0 then g_direct := g_direct + 1; end if;
    if cardinality(part) > 0 or cardinality(exact) = 0 then
      if not exists (select 1 from app.compat_pending where org_id = p_org and status = 'open' and label = r->>'key' and entries = ents) then
        insert into app.compat_pending (org_id, label, entries, candidates, batch) values (p_org, r->>'key', ents, part, v_batch);
        g_pending := g_pending + 1;
      end if;
    end if;
  end loop;
  perform app.audit(p_org, 'compat_import', 'products', null, jsonb_build_object('batch', v_batch, 'kd_codes', kd_codes, 'kd_added', kd_added, 'kd_miss', kd_miss, 'groups_direct', g_direct, 'groups_added', g_added, 'pending', g_pending));
  return jsonb_build_object('batch', v_batch, 'kd_codes', kd_codes, 'kd_added', kd_added, 'kd_miss', kd_miss, 'groups_direct', g_direct, 'groups_added', g_added, 'pending', g_pending);
end $$;

-- 中方定待确认的一组：选了哪些屏就写进哪些；一个都不选 = 不用了
create or replace function app.compat_decide(p_id uuid, p_products uuid[])
returns int language plpgsql security definer set search_path = app, public as $$
declare g app.compat_pending; pid uuid; n int := 0;
begin
  select * into g from app.compat_pending where id = p_id for update;
  if g.id is null then raise exception 'NOT_FOUND: 这一条不在了'; end if;
  perform app.require_role(g.org_id, 'admin');
  if g.status <> 'open' then raise exception 'BAD_STATE: 这一条已经定过了'; end if;
  foreach pid in array coalesce(p_products, '{}') loop n := n + app.compat_add(g.org_id, pid, g.entries, 'confirm', g.batch); end loop;
  update app.compat_pending set status = case when cardinality(coalesce(p_products, '{}')) > 0 then 'done' else 'dismissed' end,
    product_ids = p_products, decided_by = app.uid(), decided_at = now() where id = p_id;
  perform app.audit(g.org_id, 'compat_decide', 'compat_pending', p_id, jsonb_build_object('label', g.label, 'products', p_products, 'added', n));
  return n;
end $$;

-- 整批撤回：这一批加进去的通用机型从物料里拿掉（之后手改过、已经不在的跳过）
create or replace function app.compat_undo(p_org uuid, p_batch text)
returns int language plpgsql security definer set search_path = app, public as $$
declare l record; n int := 0;
begin
  perform app.require_role(p_org, 'admin');
  for l in select * from app.compat_log where org_id = p_org and batch = p_batch and undone_at is null loop
    update app.products set shared_models = array_remove(shared_models, l.entry) where id = l.product_id and l.entry = any(shared_models);
    if found then n := n + 1; end if;
    update app.compat_log set undone_at = now() where id = l.id;
  end loop;
  update app.compat_pending set status = 'dismissed', decided_by = app.uid(), decided_at = now() where org_id = p_org and batch = p_batch and status = 'open';
  perform app.audit(p_org, 'compat_undo', 'products', null, jsonb_build_object('batch', p_batch, 'removed', n));
  return n;
end $$;

revoke all on function app.compat_add(uuid, uuid, text[], text, text) from public;
revoke all on function app.compat_import(uuid, jsonb) from public;
revoke all on function app.compat_decide(uuid, uuid[]) from public;
revoke all on function app.compat_undo(uuid, text) from public;
grant execute on function app.compat_import(uuid, jsonb), app.compat_decide(uuid, uuid[]), app.compat_undo(uuid, text) to authenticated;
revoke all on function app.tight(text) from public;
revoke all on function app.compat_split(text) from public;
revoke all on function app.model_tokens(text) from public;
grant execute on function app.tight(text), app.compat_split(text), app.model_tokens(text) to authenticated;
grant select on app.compat_log, app.compat_pending to authenticated;
