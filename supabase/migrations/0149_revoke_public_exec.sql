-- 0149（待改 571，12-07）：app 里的函数统一收回 PUBLIC 的执行权。
-- Postgres 新建函数默认谁都能执行（PUBLIC）；我们一直靠「app 模式不对外公开」这一层挡着没登录的人。这里把第二层也补上：
--   · 现在 PUBLIC 能执行的函数 → 先原样发给 authenticated（登录的员工 / 客户该能用的一个不少），再从 PUBLIC 收回；
--   · 以前已经收回、没发给 authenticated 的内部函数不动；专门发给 anon 的那几个（不登录也要用的登录 / 游客询价）不动。
-- 结果：登录的人能调的函数和以前一模一样；没登录的（anon）和别的数据库角色只剩明确发给它的那几个。
-- 以后新函数照旧写 revoke … from public + grant … to authenticated；忘了的话 tests/security 的体检会红。
do $$
declare f record; v_auth boolean := exists (select 1 from pg_roles where rolname = 'authenticated');
begin
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app' and p.prokind in ('f', 'p')
      and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))
  loop
    if v_auth then execute format('grant execute on routine %s to authenticated', f.sig); end if;
    execute format('revoke execute on routine %s from public', f.sig);
  end loop;
end $$;
