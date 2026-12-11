// 0165：没挂订单的异常（订单被删 / 销售员欠款）不再让「异常的单」同步整个失败
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

test('订单被删后留下的异常，同步时自动关掉并写明原因', async () => {
  const t = await setup(); const org = t.ids.org;
  await t.db.query(`insert into app.anomaly_log (org_id, kind, key, deal_id, customer_id, ref_label, summary, detail, admin_only)
    values ($1, 'partial', 'gone-1', null, null, 'CI-261205-67', '只发了一部分', '{}'::jsonb, false),
           ($1, 'rep_debt', 'gone-2', null, null, '某销售', '名下欠款', '{}'::jsonb, false)`, [org]);
  await t.as(U.admin, `select app.sync_anomalies($1)`, [org]);
  const r = (await t.db.query(`select key, resolved_at is not null as done, resolution from app.anomaly_log where key like 'gone-%' order by key`)).rows;
  assert.deepEqual(r.map((x) => x.done), [true, true]);
  assert.match(r[0].resolution, /单据已经不在了/);
  assert.match(r[1].resolution, /货款收回来了/);
});
