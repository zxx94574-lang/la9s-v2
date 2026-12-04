-- 0134 自检（12-04 夜）：借款余额只有中方 / 财务 / 本人看得到（以前任何登录的员工传一个员工号就能查别人欠多少）
create or replace function app.loan_balance(p_emp uuid) returns numeric language plpgsql stable security definer set search_path = app, public as $$
declare v_org uuid;
begin
  select org_id into v_org from app.employees where id = p_emp;
  if v_org is null or not app.is_member(v_org) then return null; end if;
  if not (app.has_role(v_org, array['admin', 'finance']::app.role_name[]) or coalesce(p_emp = app.current_employee(v_org), false)) then return null; end if;   -- 注意：没挂员工档案的账号 current_employee 是空，要 coalesce，不然判断成「未知」会放行
  return coalesce((select sum(case when kind = 'lend' then amount else -amount end) from app.staff_loans where employee_id = p_emp), 0);
end $$;
