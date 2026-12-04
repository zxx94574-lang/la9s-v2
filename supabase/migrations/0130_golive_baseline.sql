-- 0130 上线前模拟业务（Frank 12-04 14:42：直接在正式库里当真单录，上线前整批清掉做一次完整切换）
--   先把「模拟开始前」的库存拍一张底：以后清单据时库存按这张底恢复，不靠一张张倒
create table if not exists app.golive_baseline (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references app.orgs(id),
  taken_at timestamptz not null default now(), note text, data jsonb not null);
alter table app.golive_baseline enable row level security;
drop policy if exists read_admin on app.golive_baseline;
create policy read_admin on app.golive_baseline for select using (app.has_role(org_id, array['admin']::app.role_name[]));
do $$ begin if exists (select 1 from pg_roles where rolname = 'authenticated') then grant select on app.golive_baseline to authenticated; end if; end $$;
