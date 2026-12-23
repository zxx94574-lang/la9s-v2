-- 0177 新函数收回 PUBLIC 执行权（服务器上没带这句，免得连接器弹确认；下次带删除 / 收回的包里一起上）
revoke all on function app.payroll_post(uuid, date, jsonb), app.payroll_confirm2(uuid, date, date, boolean, jsonb), app.receipt_set_account(uuid, uuid), app.fob_payment_void(uuid, text), app.fob_fee_pay_void(uuid, text),
  app.cash_gaps(uuid), app.fob_payment_set_account(uuid, uuid), app.return_credit_left(app.returns), app.old_return_spread(uuid, text), app.trg_old_return_spread(), app.return_settle(uuid, text, jsonb),
  app.return_given_back(uuid, text, text, text), app.return_undo(uuid, text), app.old_sales(uuid), app.request_old_return(uuid, app.return_reason, text, jsonb, timestamptz, text) from public;
