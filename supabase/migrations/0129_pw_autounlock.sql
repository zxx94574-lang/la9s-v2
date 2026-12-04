-- 0129 中方给一个人设 / 重设密码 = 同时解锁（Frank 12-04 14:33：设了初始密码就自动解锁，不用再手动点）
create or replace function app.set_staff_password(p_employee uuid, p_password text)
returns void language plpgsql security definer set search_path = app, public, extensions as $$
declare a app.staff_accounts; v_err text;
begin
  select * into a from app.staff_accounts where employee_id = p_employee;
  if a.employee_id is null then raise exception 'NOT_FOUND: 这个员工还没有工号，先在档案里填工号'; end if;
  perform app.require_role(a.org_id, 'admin');
  v_err := app.pw_problem(p_password, a.login);
  if v_err is not null then raise exception 'VALIDATION: %', v_err; end if;
  update app.staff_accounts set pass_hash = crypt(p_password, gen_salt('bf')), pass_enc = pgp_sym_encrypt(p_password, app.pw_key()),
    pass_set_at = now(), pass_set_by = app.uid(), fail_count = 0, must_change = true, locked = false,
    init_expires_at = now() + make_interval(days => app.pw_init_days(a.org_id)) where employee_id = p_employee;
  update app.staff_reset_requests set done_at = now(), done_by = app.uid() where employee_id = p_employee and done_at is null;
  perform app.staff_sync(p_employee);
  perform app.audit(a.org_id, 'set_staff_password', 'staff_accounts', p_employee, jsonb_build_object('login', a.login, 'unlocked', a.locked));
end $$;
