-- 0162：0161 新函数收回 PUBLIC 执行权（该给员工用的 0161 已经 grant 给 authenticated）
revoke all on function app.gate_roles(uuid, text), app.gate_can(uuid, text), app.inquiry_convert_core(uuid, jsonb), app.inquiry_set_tier(uuid, text, boolean),
  app.inquiry_push(uuid, text, text), app.inquiry_push_decide(uuid, boolean, text, text), app.inquiry_push_seen(uuid),
  app.first_ship_needed(uuid), app.trg_ship_first_gate(), app.first_ship_request(uuid, text), app.first_ship_decide(uuid, boolean, text),
  app.first_ship_seen(uuid), app.first_ship_state(uuid), app.newcust_notes(uuid), app.add_market(uuid, text, text, jsonb) from public;
