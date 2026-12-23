-- 0178（12-23 Frank 651）① 物料照片：手机选货看图；② 待办「今天看过了」：先离开待办，明天还没办完再回来
create table app.product_photos (
  product_id uuid primary key references app.products(id),
  org_id uuid not null references app.orgs(id),
  thumb text not null,          -- 小图（卡片用，约 10 KB）
  photo text not null,          -- 大图（点开放大用）
  by_user uuid, updated_at timestamptz not null default now());
create index product_photos_org on app.product_photos(org_id);
alter table app.product_photos enable row level security;
create policy product_photos_read on app.product_photos for select using (app.is_member(org_id));
grant select on app.product_photos to authenticated;

create or replace function app.set_product_photo(p_product uuid, p_thumb text, p_photo text) returns void
language plpgsql security definer set search_path = app, public as $$
declare p app.products;
begin
  select * into p from app.products where id = p_product;
  if p.id is null then raise exception 'NOT_FOUND: 没有这个物料'; end if;
  perform app.require_role(p.org_id, 'admin', 'manager', 'picker');
  if coalesce(p_thumb, '') !~ '^data:image/' or coalesce(p_photo, '') !~ '^data:image/' then raise exception 'VALIDATION: 请放入图片'; end if;
  if length(p_thumb) > 60000 or length(p_photo) > 600000 then raise exception 'VALIDATION: 图片太大'; end if;
  insert into app.product_photos (product_id, org_id, thumb, photo, by_user) values (p.id, p.org_id, p_thumb, p_photo, app.uid())
  on conflict (product_id) do update set thumb = excluded.thumb, photo = excluded.photo, by_user = excluded.by_user, updated_at = now();
end $$;

create table app.todo_seen (
  org_id uuid not null references app.orgs(id), user_id uuid not null, k text not null,
  on_date date not null default current_date, n int not null default 0,
  primary key (org_id, user_id, k));
alter table app.todo_seen enable row level security;
create policy todo_seen_read on app.todo_seen for select using (user_id = app.uid());
grant select on app.todo_seen to authenticated;

-- 只管自己的待办：p_n = 看的时候有几条；空 = 放回待办
create or replace function app.todo_seen_set(p_org uuid, p_k text, p_n int) returns void
language plpgsql security definer set search_path = app, public as $$
begin
  if not coalesce(app.is_member(p_org), false) then raise exception 'PERMISSION_DENIED: 不是本公司的账号' using errcode = '42501'; end if;
  insert into app.todo_seen (org_id, user_id, k, on_date, n) values (p_org, app.uid(), left(p_k, 60), case when p_n is null then current_date - 1 else current_date end, coalesce(p_n, 0))
  on conflict (org_id, user_id, k) do update set on_date = excluded.on_date, n = excluded.n;
end $$;

revoke all on function app.set_product_photo(uuid, text, text), app.todo_seen_set(uuid, text, int) from public;
grant execute on function app.set_product_photo(uuid, text, text), app.todo_seen_set(uuid, text, int) to authenticated;
