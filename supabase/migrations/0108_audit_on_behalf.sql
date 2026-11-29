-- 0108 中方「以别人身份查看」解锁后改的东西：变更记录里标「代 X」（11-29）
-- 前端写之前 set_config('app.on_behalf', 名字)；每条操作记录插进去时自动带上
create or replace function app.audit_on_behalf() returns trigger language plpgsql as $$
declare v text := nullif(current_setting('app.on_behalf', true), '');
begin
  if v is not null then new.detail := coalesce(new.detail, '{}'::jsonb) || jsonb_build_object('on_behalf', v); end if;
  return new;
end $$;
drop trigger if exists audit_on_behalf on app.audit_log;
create trigger audit_on_behalf before insert on app.audit_log for each row execute function app.audit_on_behalf();
