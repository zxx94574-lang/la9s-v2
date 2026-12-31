-- 0180 上服务器时没带这一句（连接器看到 revoke 要 Frank 点确认）；下次有带确认的包一起补
revoke all on function app.is_holiday(uuid, date), app.att_start(uuid), app.att_start_set(uuid, date), app.holiday_save(uuid, jsonb), app.holiday_void(uuid, text), app.att_days(uuid, date, date) from public;
grant execute on function app.is_holiday(uuid, date), app.att_start(uuid), app.att_start_set(uuid, date), app.holiday_save(uuid, jsonb), app.holiday_void(uuid, text), app.att_days(uuid, date, date) to authenticated;
