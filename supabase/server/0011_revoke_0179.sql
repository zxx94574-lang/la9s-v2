revoke all on function app.sales_targets_set(uuid, int, jsonb), app.close_rate_set(uuid, date, numeric, numeric), app.month_review_save(uuid, date, jsonb), app.month_review_due(uuid),
  app.cash_withdraw(uuid, jsonb), app.moves_check(uuid, uuid[]), app.receipt_balance_ok(uuid, text), app.receipt_bal_todo(uuid), app.life_member_save(uuid, jsonb),
  app.life_grant_month(uuid, date, numeric, jsonb), app.life_expense_add(uuid, jsonb), app.life_expense_void(uuid, text), app.life_board(uuid, date), app.life_proof(uuid), app.life_settle(uuid, date) from public;
