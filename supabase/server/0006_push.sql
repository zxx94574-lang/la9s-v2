-- 只在服务器上跑：推送真正发出去（0163 的队列 → 边缘函数 push-send）。钥匙另外插进 app.secret_keys（不进仓库）。
create extension if not exists pg_net;
create extension if not exists pg_cron;

create or replace function app.push_kick() returns void
language plpgsql security definer set search_path = app, public, extensions as $$
declare k text;
begin
  select val into k from app.secret_keys where name = 'push_key';
  if k is null then return; end if;
  perform net.http_post(url := 'https://jqtkftmcrgfozbilvyzg.supabase.co/functions/v1/push-send',
    headers := jsonb_build_object('content-type', 'application/json', 'x-push-key', k), body := '{}'::jsonb, timeout_milliseconds := 20000);
end $$;
revoke execute on function app.push_kick() from public;

-- 有新提醒：马上叫一次（一条语句只叫一次）
create or replace function app.trg_push_kick() returns trigger
language plpgsql security definer set search_path = app, public as $$
begin
  begin perform app.push_kick(); exception when others then null; end;   -- 发不出去也不能挡住业务
  return null;
end $$;
revoke execute on function app.trg_push_kick() from public;
create trigger push_kick after insert on app.push_outbox for each statement execute function app.trg_push_kick();

-- 每分钟补一次（上次没发成的重试）
select cron.schedule('la9s-push-send', '* * * * *', $$select app.push_kick() where exists (select 1 from app.push_outbox where sent_at is null and tries < 5 and created_at > now() - interval '1 day')$$);
