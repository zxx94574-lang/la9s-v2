// 0169 / 621：询单没人跟进 + 上班分钟数（和 lib/worktime.js 一样）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
import { workMinutes } from '../src/lib/worktime.js';

test('work_minutes 和前端一样', async () => {
  const t = await setup();
  for (const [a, b] of [['2026-12-14T08:00:00Z', '2026-12-14T10:00:00Z'], ['2026-12-14T11:30:00Z', '2026-12-14T15:00:00Z'], ['2026-12-12T11:00:00Z', '2026-12-14T09:30:00Z'], ['2026-12-11T17:00:00Z', '2026-12-15T10:00:00Z']]) {
    const v = (await t.db.query(`select app.work_minutes($1::timestamptz, $2::timestamptz) n`, [a, b])).rows[0].n;
    assert.equal(v, workMinutes(a, b), `${a} → ${b}`);
  }
});
test('inq_stale：新询单超时没联系 / 联系了超时没下推', async () => {
  const t = await setup(); const org = t.ids.org;
  const mk = async (st, created, contacted) => (await t.db.query(`insert into app.inquiries (org_id, customer_id, status, source, created_at, contacted_at, iq_no, lines) values ($1,$2,$3,'staff',$4,$5,'IQ-' || gen_random_uuid(), '[]') returning id`, [org, t.ids.camaraAbobo, st, created, contacted])).rows[0].id;
  const old = await mk('new', new Date(Date.now() - 10 * 864e5).toISOString(), null);
  await mk('new', new Date().toISOString(), null);
  const c1 = await mk('contacted', new Date(Date.now() - 10 * 864e5).toISOString(), new Date(Date.now() - 3 * 864e5).toISOString());
  await mk('contacted', new Date(Date.now() - 10 * 864e5).toISOString(), new Date(Date.now() - 3600e3).toISOString());
  const rows = await t.as(U.admin, `select id, kind from app.inq_stale($1)`, [org]);
  const ids = (rows.rows || rows).map((r) => r.id).sort();
  assert.deepEqual(ids, [old, c1].sort());
});
