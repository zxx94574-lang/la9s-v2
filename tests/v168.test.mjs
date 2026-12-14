// 0168 / 622：通用性导入 —— 金蝶兼容性按编码直接写、通用机型表型号正好一样的直接写、组合型号的进待确认；只加不删；整批撤回
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

test('通用性导入 / 待确认 / 撤回', async () => {
  const t = await setup(); const org = t.ids.org; const one = async (s, p) => (await t.db.query(s, p)).rows[0];
  const cat = (await one(`insert into app.categories (org_id, name) values ($1, 'LCD') on conflict do nothing returning id`, [org]))?.id
    || (await one(`select id from app.categories where org_id = $1 and name = 'LCD'`, [org])).id;
  const mk = async (code, model, shared = '{}') => (await one(`insert into app.products (org_id, code, model, category_id, shared_models) values ($1,$2,$3,$4,$5) returning id`, [org, code, model, cat, shared])).id;
  const a = await mk('C1', 'BG6M', '{老的}'); const b = await mk('C2', 'ORG BG6M/X6525/KJ5'); const c = await mk('C3', 'IPO 13'); const d = await mk('C4', 'KL4');
  const p = { batch: 'b1', kd: [{ code: 'C4', compat: 'POP9、KL4H，SPARK GO1' }, { code: 'NOPE', compat: 'X' }],
    groups: [{ key: 'BG6M', entries: ['infinix Smart8（X6525B）', 'Tecno Spark Go 2024（BG6）'] }, { key: 'HM12/13', entries: ['HM12/HM13'] }] };
  const r = await t.val(U.admin, `select app.compat_import($1,$2)`, [org, JSON.stringify(p)]);
  assert.equal(r.kd_codes, 1); assert.equal(r.kd_miss, 1); assert.equal(r.kd_added, 3);
  const sm = async (id) => (await one(`select shared_models s from app.products where id = $1`, [id])).s;
  assert.deepEqual(await sm(d), ['POP9', 'KL4H', 'SPARK GO1']);
  assert.deepEqual(await sm(a), ['老的', 'infinix Smart8（X6525B）', 'Tecno Spark Go 2024（BG6）']);   // 只加不删、原样
  assert.deepEqual(await sm(b), []);   // 组合型号不直接写
  assert.deepEqual(await sm(c), []);   // 光数字「13」不拿来对
  const pend = (await t.db.query(`select * from app.compat_pending where org_id = $1 order by label`, [org])).rows;
  assert.equal(pend.length, 2); assert.deepEqual(pend.find((x) => x.label === 'BG6M').candidates, [b]);
  // 再导一遍不重复
  await t.val(U.admin, `select app.compat_import($1,$2)`, [org, JSON.stringify(p)]);
  assert.equal((await sm(a)).length, 3); assert.equal(Number((await one(`select count(*) n from app.compat_pending where org_id = $1`, [org])).n), 2);
  // 中方确认 → 写进去；整批撤回 → 拿掉，老的留着
  const g = pend.find((x) => x.label === 'BG6M');
  assert.equal(await t.val(U.admin, `select app.compat_decide($1,$2)`, [g.id, [b]]), 2);
  assert.equal((await sm(b)).length, 2);
  await assert.rejects(t.as(U.sales, `select app.compat_decide($1,$2)`, [g.id, [b]]));
  await t.val(U.admin, `select app.compat_undo($1,'b1')`, [org]);
  assert.deepEqual(await sm(a), ['老的']); assert.deepEqual(await sm(d), []); assert.deepEqual(await sm(b), []);
});
