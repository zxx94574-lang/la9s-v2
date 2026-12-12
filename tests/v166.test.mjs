// 0166 / 614：新客户的正式编码第一次出库时自动发；出库前不发，所以编码连着
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

test('第一次出库自动发下一个号，已经有号的不动，按国家前缀排', async () => {
  const t = await setup(); const org = t.ids.org; const one = async (s, p) => (await t.db.query(s, p)).rows[0];
  await t.db.query(`insert into app.countries values ('BF','布基纳法索','Burkina Faso','XOF') on conflict do nothing`);
  await t.db.query(`insert into app.customers (org_id, code, name, status, tier) values ($1, 'CI0702', 'OLD', 'active', 'RETAIL'), ($1, 'BF0002', 'OLDBF', 'active', 'RETAIL')`, [org]);
  const mk = async (name, country) => (await one(`insert into app.customers (org_id, name, status, temp_code, country, tier) values ($1, $2, 'prospect', 'T-' || $2, $3, 'RETAIL') returning id`, [org, name, country])).id;
  const a = await mk('NEWA', 'CI'); const b = await mk('NEWB', 'BF'); const c = await mk('NEWC', 'CI');
  const ship = async (cust) => { const d = (await one(`insert into app.deals (org_id, customer_id, biz_no, status, currency) values ($1, $2, 'T' || gen_random_uuid(), 'shipped', 'XOF') returning id`, [org, cust])).id;
    await t.db.query(`insert into app.shipments (org_id, deal_id, out_no, shipped_at, method, contact_phone, address, proof_path, amount) values ($1, $2, 'O' || gen_random_uuid(), now(), 'customer_pickup', '0', '-', 'x', 0)`, [org, d]); };
  await ship(c); await ship(b); await ship(c);   // c 先出库 → CI0703；a 没出库 → 不发号
  const code = async (id) => (await one(`select code, status from app.customers where id = $1`, [id]));
  assert.deepEqual(await code(c), { code: 'CI0703', status: 'active' });
  assert.equal((await code(b)).code, 'BF0003');
  assert.equal((await code(a)).code, null);
  await ship(a); assert.equal((await code(a)).code, 'CI0704');
  // 转正式不填编码 = 定好档位、还是潜客，等第一次出库发号转正式
  const d = await mk('NEWD', 'CI');
  await t.as(U.admin, `select app.activate_customer($1, '', 'S', null)`, [d]);
  assert.deepEqual(await code(d), { code: null, status: 'prospect' });
  await ship(d); assert.deepEqual(await code(d), { code: 'CI0705', status: 'active' });
});
