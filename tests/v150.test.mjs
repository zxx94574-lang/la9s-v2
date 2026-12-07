// 0149 / 0150（571 / 555）：收款、客户总账、应收按账号看 —— 销售员只看自己客户的，销售主管看手下的 + 没归属的，财务 / 中方看全部；系统自己算账不受影响
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
const R = { s1: '00000000-0000-0000-0000-0000000000a1', s2: '00000000-0000-0000-0000-0000000000a2', sm: '00000000-0000-0000-0000-0000000000c1' };

test('收款 / 总账 / 应收：销售员只看自己客户的；主管看手下的；财务、中方看全部', async () => {
  const t = await setup(); const org = t.ids.org; const e = {};
  for (const [k, role] of [['s1', 'sales'], ['s2', 'sales'], ['sm', 'sales_manager']]) {
    e[k] = (await t.db.query(`insert into app.employees (org_id, short_name, sys_role) values ($1,$2,$3) returning id`, [org, k.toUpperCase(), role])).rows[0].id;
    await t.db.query(`insert into app.members (user_id, org_id, roles, employee_id) values ($1,$2,$3,$4)`, [R[k], org, `{${role}}`, e[k]]);
  }
  // CAMARA Abobo → S1 的客户；SOUMAHORO → S2 的；CAMARA Ome → 仓库那位 Koffi 的（不是销售岗位，主管也不算手下）
  await t.db.query(`update app.customers set owner_employee_id = $2 where id = $1`, [t.ids.camaraAbobo, e.s1]);
  await t.db.query(`update app.customers set owner_employee_id = $2 where id = $1`, [t.ids.bigS, e.s2]);
  const d1 = await t.toConfirmed(t.ids.camaraAbobo, [{ product_id: t.ids.bg6mScreen, qty_req: 10 }]); await t.shipAll(d1);
  const d2 = await t.toConfirmed(t.ids.bigS, [{ product_id: t.ids.x6516, qty_req: 10 }]); await t.shipAll(d2);
  const d3 = await t.toConfirmed(t.ids.camaraOme, [{ product_id: t.ids.bg6mCover, qty_req: 10 }]); await t.shipAll(d3);
  const n = async (u, sql) => Number((await t.asRole(u, sql))[0].n);
  const custs = async (u, rel, col = 'customer_id') => (await t.asRole(u, `select distinct c.name || ' ' || c.city as x from app.${rel} r join app.customers c on c.id = r.${col} order by 1`)).map((r) => r.x).join(',');

  assert.equal(await n(U.finance, `select count(distinct customer_id) n from app.ar_entries`), 3, '财务：三位客户的账都在');
  assert.equal(await n(U.admin, `select count(*) n from app.ar_board('${org}') where due > 0`), 3, '中方：应收看板三位');
  assert.equal(await n(R.s1, `select count(distinct customer_id) n from app.ar_entries`), 1, '销售员：总账只有自己那位客户');
  assert.equal(await n(R.s1, `select count(*) n from app.ar_board('${org}') where due > 0`), 1);
  assert.equal(await n(R.s1, `select count(*) n from app.v_ar_aging`), 1);
  assert.equal(await n(R.s1, `select count(*) n from app.v_customer_credit where balance > 0`), 1);
  assert.equal(await n(R.s2, `select count(*) n from app.ar_board('${org}') where due > 0`), 1);
  assert.equal(await n(R.sm, `select count(*) n from app.ar_board('${org}') where due > 0`), 2, '销售主管：两个销售员的客户，别的岗位名下的不算');
  assert.equal(await n(R.sm, `select count(distinct customer_id) n from app.ar_entries`), 2);

  // 收款：财务给两位客户各记一笔 → 销售员只看到自己客户那笔
  for (const c of [t.ids.camaraAbobo, t.ids.bigS]) {
    await t.val(U.finance, `select app.record_receipt2($1,$2)`, [org, JSON.stringify({ customer_id: c, received_on: new Date().toISOString().slice(0, 10), currency: 'XOF', method: 'cash', mode: 'oldest', proof: 'x.jpg', amount_landed: 1000 })]);
  }
  assert.equal(await n(U.finance, `select count(*) n from app.receipts`), 2);
  assert.equal(await custs(R.s1, 'receipts'), 'CAMARA Abobo', '销售员只看到自己客户那笔收款');
  assert.equal(await n(R.s2, `select count(*) n from app.receipts`), 1);
  assert.equal(await n(R.s1, `select count(*) n from app.receipt_allocations`), 1);
  assert.equal(await n(R.sm, `select count(*) n from app.receipts`), 2);
  // 按单的钱：看得到的单才有
  assert.equal(await n(R.s1, `select count(*) n from app.v_deal_due where due > 0`), 1);
  assert.equal(await n(U.finance, `select count(*) n from app.v_deal_due where due > 0`), 3);
  // 系统自己算账不受影响：以销售员身份调恒等式检查 / 欠款额，不报错
  assert.ok(Number(await t.val(R.s1, `select app.debt_other_than($1)`, [d2])) >= 0);
  assert.equal(await t.balance(t.ids.bigS) > 0, true);
});

test('函数不再对 PUBLIC 开放；没登录的人调不了', async () => {
  const t = await setup();
  const pub = (await t.db.query(`select count(*)::int n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'app' and p.prokind in ('f','p')
    and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))`)).rows[0].n;
  assert.equal(pub, 0);
  // 员工该能用的还在
  assert.equal((await t.asRole(U.manager, `select app.is_member($1) as ok`, [t.ids.org]))[0].ok, true);
});
