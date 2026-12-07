-- 0145 (Frank 12-07，待改 588)：盘点时同一个型号在别处又找到 → 把货拿到一块，在原来那条上「加 / 减」并写备注
-- count_adjust(行, 加减多少, 备注)：自己录的能改；中方 / 仓库主管都能改。备注必填，接在原备注后面（留痕）。
create or replace function app.count_adjust(p_line uuid, p_delta int, p_note text) returns int
language plpgsql security definer set search_path = app, public as $$
declare l app.count_lines; v_org uuid; v_new int; v_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  select * into l from app.count_lines where id = p_line for update;
  select org_id into v_org from app.counts where id = l.count_id and status = 'open';
  if v_org is null then raise exception 'NOT_FOUND: 盘点不在进行中'; end if;
  if not coalesce(l.by_user = app.uid(), false) and not app.has_role(v_org, array['admin', 'manager']::app.role_name[]) then
    raise exception 'PERMISSION_DENIED: 只能改自己录的；别人录的找主管'; end if;
  if coalesce(p_delta, 0) = 0 then raise exception 'VALIDATION: 填加 / 减几片'; end if;
  if v_note is null then raise exception 'VALIDATION: 写一句备注（为什么加 / 减）'; end if;
  v_new := l.qty + p_delta;
  if v_new < 0 then raise exception 'VALIDATION: 减完比 0 还少（现在 % 片）', l.qty; end if;
  update app.count_lines set qty = v_new, at = now(),
    note = concat_ws('；', nullif(note, ''), (case when p_delta > 0 then '+' else '' end) || p_delta || ' ' || v_note)
  where id = p_line;
  return v_new;
end $$;

revoke execute on function app.count_adjust(uuid, int, text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function app.count_adjust(uuid, int, text) to authenticated;
  end if;
end $$;
