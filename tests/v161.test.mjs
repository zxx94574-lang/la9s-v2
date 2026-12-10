// 0161（12-10 Frank 602 / 604 / 605）：员工建潜客 → 询单下推：Repair / Retail 直接成报价；Wholesale 要审批（S 员工选不了）；
// 新客户第一次出货要批；谁来批可以交给销售主管 / 国家经理；市场可以现场加；拜访改电话留痕
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
const SALES = '00000000-0000-0000-0000-0000000000a1';
const SM = '00000000-0000-0000-0000-0000000000a2';
const J = (x) => JSON.stringify(x);
const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); return true; });
async function base() {
  const t = await setup();
  await t.db.query(`insert into app.members (user_id, org_id, roles, employee_id) values ($1,$2,'{sales}',$3)`, [SALES, t.ids.org, t.ids.sales]);
  const smEmp = (await t.one(`insert into app.employees (org_id, short_name) values ($1,'Chef') returning id`, [t.ids.org])).id;
  await t.db.query(`insert into app.members (user_id, org_id, roles, employee_id) values ($1,$2,'{sales_manager}',$3)`, [SM, t.ids.org, smEmp]);
  await t.db.query(`insert into app.org_settings (org_id, key, value) values ($1,'new_cust_gate','{"ship":true}') on conflict (org_id, key) do update set value = excluded.value`, [t.ids.org]);
  return t;
}
const prospect = (t, name, tier) => t.val(SALES, `select app.create_prospect($1,$2,'',$3,$4)`, [t.ids.org, name, 'Abidjan', J({ tier, shop_type: tier, zone: 'Cocody', market: 'Deux Plateau' })]);
const inquiry = (t, cust) => t.val(SALES, `select app.submit_inquiry($1,$2,$3)`, [t.ids.org, cust, J([{ product_id: t.ids.bg6mCover, qty: 4 }])]);

test('员工建潜客：选 Retail = 直接生效；选 Wholesale = 先按 Repair、记下想要的档；选 S 也只是「想要」', async () => {
  const t = await base();
  const r = await prospect(t, 'RETAIL SHOP', 'RETAIL');
  const c1 = await t.one(`select tier, tier_confirmed_at, tier_wanted, status from app.customers where id = $1`, [r]);
  assert.equal(c1.tier, 'RETAIL'); assert.ok(c1.tier_confirmed_at); assert.equal(c1.status, 'prospect');
  const w = await prospect(t, 'GROS SHOP', 'WHOLESALE');
  const c2 = await t.one(`select tier, tier_confirmed_at, tier_wanted from app.customers where id = $1`, [w]);
  assert.equal(c2.tier, 'REPAIR'); assert.equal(c2.tier_confirmed_at, null); assert.equal(c2.tier_wanted, 'WHOLESALE');
});

test('询单下推：Retail 潜客销售自己就能推成报价、报价不用批也能往下走；Wholesale 要审批，审批人批了才成报价', async () => {
  const t = await base();
  const r = await prospect(t, 'RETAIL SHOP', 'RETAIL');
  const iq = await inquiry(t, r);
  const out = await t.val(SALES, `select app.inquiry_push($1)`, [iq]);
  assert.equal(out.state, 'quoted');
  const d = await t.one(`select approval, approval_reasons from app.deals where id = $1`, [out.deal_id]);
  assert.equal(d.approval, 'auto', '档位定了的潜客不再算「新客户」要批'); assert.deepEqual(d.approval_reasons, []);
  await t.as(SALES, `select app.quote_confirm($1,'ok','whatsapp',null,null,true)`, [out.deal_id]);
  assert.equal(await t.status(out.deal_id), 'picking');

  const w = await prospect(t, 'GROS SHOP', 'WHOLESALE');
  const iq2 = await inquiry(t, w);
  await rejects(t.as(SALES, `select app.inquiry_push($1,'S')`, [iq2]), /S 档只有中方/);
  assert.equal((await t.val(SALES, `select app.inquiry_push($1)`, [iq2])).state, 'pending');
  await rejects(t.as(SALES, `select app.inquiry_push($1)`, [iq2]), /在等审批/);
  // 提醒：中方看到等批；销售主管不在名单里看不到
  assert.equal((await t.as(U.admin, `select * from app.newcust_notes($1) where kind = 'inq_push'`, [t.ids.org])).length, 1);
  assert.equal((await t.as(SM, `select * from app.newcust_notes($1) where kind = 'inq_push'`, [t.ids.org])).length, 0);
  await rejects(t.as(SM, `select app.inquiry_push_decide($1,true)`, [iq2]), /名单/);
  // 不批要写原因 → 退回给销售（他那里有提醒），他看过就消
  await rejects(t.as(U.admin, `select app.inquiry_push_decide($1,false)`, [iq2]), /原因/);
  await t.as(U.admin, `select app.inquiry_push_decide($1,false,null,'先按 Retail 做两个月')`, [iq2]);
  assert.equal((await t.as(SALES, `select * from app.newcust_notes($1) where kind = 'inq_back'`, [t.ids.org])).length, 1);
  await t.as(SALES, `select app.inquiry_push_seen($1)`, [iq2]);
  assert.equal((await t.as(SALES, `select * from app.newcust_notes($1) where kind = 'inq_back'`, [t.ids.org])).length, 0);
  // 再提交 → 交给销售主管来批（中方在设置里改）→ 销售主管批了 = 定档 Wholesale + 成报价
  assert.equal((await t.val(SALES, `select app.inquiry_push($1,'WHOLESALE')`, [iq2])).state, 'pending');
  await t.db.query(`update app.org_settings set value = '{"ship":true,"quote_by":["sales_manager"]}' where org_id = $1 and key = 'new_cust_gate'`, [t.ids.org]);
  await rejects(t.as(SM, `select app.inquiry_push_decide($1,true,'S')`, [iq2]), /S 档只有中方/);
  const d2 = await t.val(SM, `select app.inquiry_push_decide($1,true)`, [iq2]);
  assert.ok(d2);
  const c = await t.one(`select tier, tier_confirmed_at, tier_wanted from app.customers where id = $1`, [w]);
  assert.equal(c.tier, 'WHOLESALE'); assert.ok(c.tier_confirmed_at); assert.equal(c.tier_wanted, null);
  assert.equal((await t.one(`select status, deal_id from app.inquiries where id = $1`, [iq2])).status, 'quoted');
});

test('老的潜客（建的时候没选档）下推时现场选：选 Repair 直接成；中方的「转成报价」照旧能用、能顺手定档', async () => {
  const t = await base();
  const old = await t.val(SALES, `select app.create_prospect($1,'OLD ONE','','Abidjan')`, [t.ids.org]);
  const iq = await inquiry(t, old);
  await rejects(t.as(SALES, `select app.inquiry_push($1)`, [iq]), /先选这个客户的档位/);
  assert.equal((await t.val(SALES, `select app.inquiry_push($1,'REPAIR')`, [iq])).state, 'quoted');
  const iq2 = await inquiry(t, await t.val(SALES, `select app.create_prospect($1,'OLD TWO','','Abidjan')`, [t.ids.org]));
  await rejects(t.as(SALES, `select app.inquiry_convert($1)`, [iq2]), /PERMISSION/);
  const d = await t.val(U.admin, `select app.inquiry_convert($1,'[]','S')`, [iq2]);
  assert.ok(d);
  assert.equal(await t.val(U.admin, `select c.tier from app.inquiries i join app.customers c on c.id = i.customer_id where i.id = $1`, [iq2]), 'S');
});

test('新客户第一次出货要批：没批出不了；批了能出；第二张单不再要批；老客户不受影响', async () => {
  const t = await base();
  const r = await prospect(t, 'RETAIL SHOP', 'RETAIL');
  const d = await t.toConfirmed(r, [{ product_id: t.ids.bg6mCover, qty_req: 2 }]);
  await rejects(t.shipAll(d), /FIRST_SHIP/);
  assert.equal((await t.val(U.manager, `select app.first_ship_state($1)`, [d])).needed, true);
  await t.as(U.manager, `select app.first_ship_request($1,'客户在店里等')`, [d]);
  assert.equal((await t.as(U.admin, `select * from app.newcust_notes($1) where kind = 'ship_ask'`, [t.ids.org])).length, 1);
  await rejects(t.as(SM, `select app.first_ship_decide($1,true)`, [d]), /名单/);
  await rejects(t.as(U.admin, `select app.first_ship_decide($1,false)`, [d]), /原因/);
  await t.as(U.admin, `select app.first_ship_decide($1,true,'看过店铺照片')`, [d]);
  assert.equal((await t.as(U.manager, `select * from app.newcust_notes($1) where kind = 'ship_back'`, [t.ids.org])).length, 1);
  await t.shipAll(d);
  const d2 = await t.toConfirmed(r, [{ product_id: t.ids.bg6mCover, qty_req: 1 }]);
  assert.equal((await t.val(U.manager, `select app.first_ship_state($1)`, [d2])).needed, false);
  await t.shipAll(d2);
  // 老客户（正式客户）第一次在系统里出货也不用批
  const d3 = await t.toConfirmed(t.ids.camaraAbobo, [{ product_id: t.ids.bg6mCover, qty_req: 1 }]);
  await t.shipAll(d3);
  // 交给销售主管批
  await t.db.query(`update app.org_settings set value = '{"ship":true,"ship_by":["sales_manager"]}' where org_id = $1 and key = 'new_cust_gate'`, [t.ids.org]);
  const r2 = await prospect(t, 'RETAIL DEUX', 'RETAIL');
  const d4 = await t.toConfirmed(r2, [{ product_id: t.ids.bg6mCover, qty_req: 1 }]);
  await t.as(SM, `select app.first_ship_decide($1,true)`, [d4]);
  await t.shipAll(d4);
});

test('市场现场加（挂在区下面，重名不重复加）；拜访改电话要传 phone_fix 才改、别人的电话不让用', async () => {
  const t = await base();
  const base0 = J([{ v: 'Lavage', l: 'Lavage' }]);
  assert.equal(await t.val(SALES, `select app.add_market($1,'Marché Neuf','Cocody',$2)`, [t.ids.org, base0]), 'Marché Neuf');
  assert.equal(await t.val(SALES, `select app.add_market($1,'marché neuf','Cocody',$2)`, [t.ids.org, base0]), 'Marché Neuf', '重名不分大小写');
  const o = await t.one(`select value from app.org_settings where org_id = $1 and key = 'customer_options'`, [t.ids.org]);
  assert.ok(o.value.markets.some((m) => m.v === 'Lavage'), '原来没有 markets 时带上现有的');
  assert.deepEqual(o.value.market_zone['Marché Neuf'], ['Cocody']);
  await rejects(t.as(U.picker, `select app.add_market($1,'X')`, [t.ids.org]), /PERMISSION/);

  const c = await prospect(t, 'TEL SHOP', 'REPAIR');
  await t.db.query(`update app.customers set phone = '+225 0700000001' where id = $1`, [c]);
  await t.as(SALES, `select app.log_visit($1,'interested',$2)`, [c, J({ photo: 'p://1', city: 'Abidjan' })]);
  assert.equal(await t.val(U.admin, `select phone from app.customers where id = $1`, [c]), '+225 0700000001', '没核实不改电话');
  await t.as(SALES, `select app.log_visit($1,'interested',$2)`, [c, J({ photo: 'p://1', phone_fix: '+225 0700000009', fixed: { phone: ['+225 0700000001', '+225 0700000009'] } })]);
  assert.equal(await t.val(U.admin, `select phone from app.customers where id = $1`, [c]), '+225 0700000009');
  const other = await prospect(t, 'OTHER SHOP', 'REPAIR');
  await t.db.query(`update app.customers set phone = '+225 0711111111' where id = $1`, [other]);
  await rejects(t.as(SALES, `select app.log_visit($1,'interested',$2)`, [c, J({ photo: 'p://1', phone_fix: '+225 0711111111' })]), /别的客户/);
});
