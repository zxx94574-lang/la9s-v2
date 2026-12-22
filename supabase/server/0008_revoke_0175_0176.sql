-- 0175 上服务器时去掉的收回执行权（等连接器设成「始终允许」再上）
revoke all on function app.trg_row_history() from public;
revoke all on function app.row_history_list(uuid, int), app.row_history_revert(bigint, text), app.setting_revert(bigint, text) from public;

-- 0176
revoke all on function app.fob_info_set(uuid, jsonb), app.fob_doc_add(uuid, text, text, text, text), app.fob_doc_remove(uuid, text), app.fob_plan_add(uuid, jsonb), app.fob_plan_void(uuid, text), app.fob_plan_due(uuid), app.fob_event_kd(bigint, text) from public;
