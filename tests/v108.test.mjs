// 0108: 中方以别人身份查看、解锁后改的 → 操作记录自动带「代 X」
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

test('以别人身份改东西：操作记录带 on_behalf；平常不带', async () => {
  const t = await setup();
  await t.db.query(`select set_config('app.on_behalf', 'Koffi', false)`);
  await t.val(U.admin, `select app.set_org_setting($1, 'x_test', '1'::jsonb)`, [t.ids.org]);
  await t.db.query(`select set_config('app.on_behalf', '', false)`);
  await t.val(U.admin, `select app.set_org_setting($1, 'x_test2', '1'::jsonb)`, [t.ids.org]);
  const a = await t.one(`select detail from app.audit_log where detail->>'key' = 'x_test' order by at desc limit 1`);
  const b = await t.one(`select detail from app.audit_log where detail->>'key' = 'x_test2' order by at desc limit 1`);
  assert.equal(a.detail.on_behalf, 'Koffi');
  assert.equal(b.detail.on_behalf, undefined);
});
