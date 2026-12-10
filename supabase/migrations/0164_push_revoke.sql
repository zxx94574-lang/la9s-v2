-- 0163 的函数收回 PUBLIC（只给登录员工用的几个在 0163 里 grant 过）
revoke execute on function app.push_subscribe(uuid, jsonb, text, text), app.push_unsubscribe(text), app.push_set_lang(text), app.push_test(uuid),
  app.push_to(uuid, uuid[], jsonb, text, text), app.push_admins(uuid), app.push_role_users(uuid, text[], boolean), app.push_emp_users(uuid, uuid), app.push_gate_users(uuid, text), app.push_t(text, text, text),
  app.trg_push_directive(), app.trg_push_deal(), app.trg_push_inquiry(), app.trg_push_debt_rel(), app.trg_push_leave(), app.trg_push_admin_ask() from public;
grant execute on function app.push_subscribe(uuid, jsonb, text, text), app.push_unsubscribe(text), app.push_set_lang(text), app.push_test(uuid) to authenticated;
