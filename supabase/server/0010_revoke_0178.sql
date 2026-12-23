-- 0178 新函数收回 PUBLIC 执行权（同 0009：等连接器设成「始终允许」再一起上）
revoke all on function app.set_product_photo(uuid, text, text), app.todo_seen_set(uuid, text, int) from public;
