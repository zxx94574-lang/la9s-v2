-- 0139 (Frank 12-07): ① 长假带不带薪由中方定, 员工申请时不选; ② 中方用员工账号操作时操作记录带 acted_by
-- 带不带薪由中方定: 员工申请时填的不算数 (先按带薪存着), 中方批准时必须选
create or replace function app.long_leave_request(p_org uuid, p jsonb) returns uuid language plpgsql security definer set search_path = app, public as $$
declare v_me uuid := app.current_employee(p_org); v_emp uuid := coalesce(nullif(p->>'employee_id', '')::uuid, app.current_employee(p_org));
  v_admin boolean := app.has_role(p_org, array['admin']::app.role_name[]);
  v_from date := nullif(p->>'from', '')::date; v_to date := nullif(p->>'to', '')::date; v_kind text := nullif(trim(coalesce(p->>'kind', '')), ''); v_id uuid;
begin
  if not app.is_member(p_org) then raise exception 'PERMISSION_DENIED'; end if;
  if v_emp is null then raise exception 'VALIDATION: 这个账号没挂员工档案'; end if;
  if not v_admin and coalesce(v_emp <> v_me, true) then raise exception 'PERMISSION_DENIED: 只能给自己申请，替别人登记找中方'; end if;
  if not exists (select 1 from app.employees where id = v_emp and org_id = p_org) then raise exception 'NOT_FOUND'; end if;
  if v_kind is null then raise exception 'VALIDATION: 选假期类型'; end if;
  if v_from is null or v_to is null or v_to < v_from then raise exception 'VALIDATION: 起止日期要填全，结束不能早于开始'; end if;
  if v_to - v_from > 400 then raise exception 'VALIDATION: 一次最长 400 天'; end if;
  if v_admin and (p->>'paid') is null then raise exception 'VALIDATION: 选带薪还是不带薪'; end if;
  if exists (select 1 from app.long_leaves where employee_id = v_emp and status in ('pending', 'approved') and from_day <= v_to and to_day >= v_from) then
    raise exception 'VALIDATION: 这段日子里已经有一条休假（在申请或已批准），先改那一条'; end if;
  insert into app.long_leaves (org_id, employee_id, kind, paid, from_day, to_day, reason, proof, status, requested_by, decided_by, decided_at)
  values (p_org, v_emp, v_kind, case when v_admin then (p->>'paid')::boolean else true end, v_from, v_to, nullif(trim(coalesce(p->>'reason', '')), ''), nullif(p->>'proof', ''),
    case when v_admin then 'approved' else 'pending' end, app.uid(), case when v_admin then app.uid() end, case when v_admin then now() end)
  returning id into v_id;
  perform app.audit(p_org, case when v_admin then 'long_leave_grant' else 'long_leave_request' end, 'long_leaves', v_id, (p - 'proof' - case when v_admin then '' else 'paid' end) || jsonb_build_object('employee_id', v_emp));
  return v_id;
end $$;

create or replace function app.long_leave_decide(p_id uuid, p_ok boolean, p_paid boolean, p_note text) returns void language plpgsql security definer set search_path = app, public as $$
declare l app.long_leaves;
begin
  select * into l from app.long_leaves where id = p_id;
  if l.id is null then raise exception 'NOT_FOUND'; end if;
  perform app.require_role(l.org_id, 'admin');
  if l.status <> 'pending' then raise exception 'BAD_STATE: 这条已经处理过了'; end if;
  if p_ok and p_paid is null then raise exception 'VALIDATION: 批准的时候要定带薪还是不带薪'; end if;
  update app.long_leaves set status = case when p_ok then 'approved' else 'rejected' end, paid = coalesce(p_paid, paid), decided_by = app.uid(), decided_at = now(), decide_note = nullif(trim(coalesce(p_note, '')), '') where id = p_id;
  perform app.audit(l.org_id, case when p_ok then 'long_leave_approve' else 'long_leave_reject' end, 'long_leaves', p_id, jsonb_build_object('employee_id', l.employee_id, 'kind', l.kind, 'from', l.from_day, 'to', l.to_day, 'paid', p_paid, 'note', p_note));
end $$;

-- 中方直接用员工的账号操作 (server/0005): 操作记在员工名下, 每条操作记录自动带 acted_by = 真正动手的中方
create or replace function app.audit_on_behalf() returns trigger language plpgsql as $$
declare v text := nullif(current_setting('app.on_behalf', true), ''); a text := nullif(current_setting('app.acted_by', true), '');
begin
  if v is not null then new.detail := coalesce(new.detail, '{}'::jsonb) || jsonb_build_object('on_behalf', v); end if;
  if a is not null then new.detail := coalesce(new.detail, '{}'::jsonb) || jsonb_build_object('acted_by', a); end if;
  return new;
end $$;
