-- 12-15：0168 / 0169 在服务器上是去掉 revoke / drop 那几行上的（Supabase 连接器看到这些字就要 Frank 点确认，他要求不等他）。
-- 这几句收回 PUBLIC 执行权的等 Frank 把连接器设成「始终允许」后补上（app 模式不对外公开，不登录调不到，先不急）。
revoke all on function app.compat_add(uuid, uuid, text[], text, text) from public;
revoke all on function app.compat_import(uuid, jsonb) from public;
revoke all on function app.compat_decide(uuid, uuid[]) from public;
revoke all on function app.compat_undo(uuid, text) from public;
revoke all on function app.tight(text) from public;
revoke all on function app.compat_split(text) from public;
revoke all on function app.model_tokens(text) from public;
revoke all on function app.work_minutes(timestamptz, timestamptz) from public;
revoke all on function app.inq_stale(uuid) from public;
