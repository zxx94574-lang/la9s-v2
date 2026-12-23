// 0178 物料照片 + 待办「今天看过了」
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
const IMG = 'data:image/jpeg;base64,AAAA';
test('照片：中方 / 仓库能换，销售不能；换第二次覆盖', async () => {
  const t = await setup(); const p = (await t.db.query(`select id from app.products where org_id = $1 limit 1`, [t.ids.org])).rows[0].id;
  await assert.rejects(t.as(U.sales, `select app.set_product_photo($1,$2,$2)`, [p, IMG]), /PERMISSION_DENIED|权限|岗位/);
  await assert.rejects(t.as(U.admin, `select app.set_product_photo($1,'x','y')`, [p]), /请放入图片/);
  await t.as(U.admin, `select app.set_product_photo($1,$2,$2)`, [p, IMG]); await t.as(U.picker, `select app.set_product_photo($1,$2,$2)`, [p, IMG + 'BB']);
  const r = (await t.db.query(`select thumb from app.product_photos where product_id = $1`, [p])).rows; assert.deepEqual(r.map((x) => x.thumb), [IMG + 'BB']);
});
test('看过了：只记自己的；放回来 = 昨天', async () => {
  const t = await setup(); const org = t.ids.org; const g = async (u) => (await t.db.query(`select (on_date = current_date) as d, n from app.todo_seen where user_id = $1`, [u])).rows;
  await t.as(U.admin, `select app.todo_seen_set($1,'collect',43)`, [org]); assert.deepEqual(await g(U.admin), [{ d: true, n: 43 }]); assert.deepEqual(await g(U.finance), []);
  await t.as(U.admin, `select app.todo_seen_set($1,'collect',null)`, [org]); assert.equal((await g(U.admin))[0].d, false);
});
