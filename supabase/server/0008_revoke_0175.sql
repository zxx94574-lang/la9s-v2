-- 0175 上服务器时去掉的收回执行权（等连接器设成「始终允许」再上）
revoke all on function app.trg_row_history() from public;
revoke all on function app.row_history_list(uuid, int), app.row_history_revert(bigint, text), app.setting_revert(bigint, text) from public;
