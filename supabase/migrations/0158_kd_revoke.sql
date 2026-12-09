-- 0158：0154–0157 新函数收回 PUBLIC 执行权（服务器上这一包要 Frank 点确认，所以单独一个文件）
do $$ begin if exists (select 1 from pg_roles where rolname = 'authenticated') then
  revoke all on function app.kd_stock_add(uuid, date, jsonb), app.kd_lines_add(uuid, text, jsonb), app.import_po_lines_more(uuid, jsonb),
    app.kd_apply2(uuid), app.kd_price_outliers(uuid), app.kd_apply3(uuid), app.kd_docs2(uuid, text), app.kd_loss_lines(uuid),
    app.usd_rate_set(uuid, text, numeric, boolean), app.usd_rate_table(uuid) from public;
  grant execute on function app.kd_stock_add(uuid, date, jsonb), app.kd_lines_add(uuid, text, jsonb), app.import_po_lines_more(uuid, jsonb),
    app.kd_apply2(uuid), app.kd_price_outliers(uuid), app.kd_apply3(uuid), app.kd_docs2(uuid, text), app.kd_loss_lines(uuid),
    app.usd_rate_set(uuid, text, numeric, boolean), app.usd_rate_table(uuid) to authenticated;
end if; end $$;
