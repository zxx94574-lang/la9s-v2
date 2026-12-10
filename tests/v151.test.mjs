// 0151（593）：欠款按规矩自动拦 —— 不进审批；报价这步拦住；付清自动放开；申请放行中方批只放这一张；人民币在路上当已付、到了才变正式收款
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
const J = JSON.stringify;
const pay = (t, c, n) => t.val(U.finance, `select app.record_receipt2($1,$2)`, [t.ids.org, J({ customer_id: c, received_on: new Date().toISOString().slice(0, 10), currency: 'XOF', method: 'cash', mode: 'oldest', proof: 'x.jpg', amount_landed: n })]);

async function overdue(t) {   // CAMARA Abobo：账期 20 天，有一张 30 天前出的单没付
  const org = t.ids.org; const c = t.ids.camaraAbobo;
  await t.db.query(`update app.customers set credit_days = 20 where id = $1`, [c]);
  const d0 = await t.toConfirmed(c, [{ product_id: t.ids.bg6mCover, qty_req: 10 }]);
  await t.shipAll(d0, null, new Date(Date.now() - 30 * 864e5).toISOString());
  await t.db.query(`update app.org_settings set value = '{"mode":"block","nocode":"pass"}' where org_id = $1 and key = 'debt_gate'`, [org]);
  const d = await t.val(U.hotline, `select app.create_quote($1,$2,'XOF',$3)`, [org, c, J([{ product_id: t.ids.bg6mScreen, qty_req: 5 }])]);
  return { org, c, d0, d };
}

test('超账期：不进审批，报价这步直接拦；付清自动放开', async () => {
  const t = await setup(); const { c, d } = await overdue(t);
  const deal = await t.one(`select approval, approval_reasons from app.deals where id = $1`, [d]);
  assert.notEqual(deal.approval, 'pending', '不再等中方审批');
  const st = await t.val(U.hotline, `select app.debt_gate_state($1)`, [d]);
  assert.equal(st.held, true); assert.deepEqual(st.hold.codes, ['over_days']); assert.match(st.text, /超过账期 20 天/);
  await assert.rejects(t.as(U.manager, `select app.start_picking($1)`, [d]), /CREDIT_BLOCK/);
  assert.equal(await t.status(d), 'quoted');
  await pay(t, c, await t.balance(c));
  assert.equal((await t.val(U.hotline, `select app.debt_gate_state($1)`, [d])).held, false, '付清了自动放开');
  await t.as(U.manager, `select app.start_picking($1)`, [d]);
  assert.notEqual(await t.status(d), 'quoted');
});

test('申请放行：员工申请 → 中方批 → 只放这一张；不批要写原因；两头都有提醒', async () => {
  const t = await setup(); const { org, c, d } = await overdue(t);
  await assert.rejects(t.as(U.hotline, `select app.debt_release_request($1,$2)`, [d, J({ kind: 'other' })]), /选一个原因/);
  const rid = await t.val(U.hotline, `select app.debt_release_request($1,$2)`, [d, J({ kind: 'other', reason: '老板指定可以放', promise_on: '2030-01-01', promise_amount: 5000 })]);
  await assert.rejects(t.as(U.hotline, `select app.debt_release_request($1,$2)`, [d, J({ kind: 'other', reason: 'x' })]), /已经申请过了/);
  await assert.rejects(t.as(U.hotline, `select app.debt_release_decide($1,true)`, [rid]), /PERMISSION_DENIED/);
  assert.equal((await t.as(U.admin, `select * from app.debt_release_notes($1)`, [org])).filter((x) => x.kind === 'approve').length, 1);
  await assert.rejects(t.as(U.admin, `select app.debt_release_decide($1,false,'')`, [rid]), /不批要写/);
  await t.as(U.admin, `select app.debt_release_decide($1,true,'这次先放')`, [rid]);
  assert.equal((await t.as(U.admin, `select * from app.debt_release_notes($1)`, [org])).length, 0);
  const res = await t.as(U.hotline, `select * from app.debt_release_notes($1)`, [org]);
  assert.equal(res.length, 1); assert.equal(res[0].status, 'approved');
  await t.as(U.hotline, `select app.debt_release_seen($1)`, [rid]);
  assert.equal((await t.as(U.hotline, `select * from app.debt_release_notes($1)`, [org])).length, 0);
  assert.equal((await t.val(U.hotline, `select app.debt_gate_state($1)`, [d])).held, false);
  await t.as(U.manager, `select app.start_picking($1)`, [d]);
  // 只放这一张：同一位客户再来一张，照样拦
  const d2 = await t.val(U.hotline, `select app.create_quote($1,$2,'XOF',$3)`, [org, c, J([{ product_id: t.ids.x6516, qty_req: 5 }])]);
  await assert.rejects(t.as(U.manager, `select app.start_picking($1)`, [d2]), /CREDIT_BLOCK/);
});

test('客户付了人民币给国内：当已付出货；总账不动，到了才变正式收款', async () => {
  const t = await setup(); const { org, c, d } = await overdue(t);
  const before = await t.balance(c);
  await assert.rejects(t.as(U.hotline, `select app.debt_release_request($1,$2)`, [d, J({ kind: 'rmb', reason: '客户已付人民币给国内，钱在路上' })]), /传转账截图/);
  const rid = await t.val(U.hotline, `select app.debt_release_request($1,$2)`, [d, J({ kind: 'rmb', reason: '客户已付人民币给国内，钱在路上', cny: 100, proof: 'wx.jpg' })]);
  await assert.rejects(t.as(U.admin, `select app.debt_release_decide($1,true)`, [rid]), /填汇率/);
  await t.as(U.admin, `select app.debt_release_decide($1,true,null,85)`, [rid]);
  assert.equal(await t.balance(c), before, '在路上的钱不动总账');
  const list = await t.as(U.finance, `select * from app.cn_collect_list($1)`, [org]);
  assert.equal(list.length, 1); assert.equal(Number(list[0].xof), 8500); assert.equal(list[0].status, 'transit');
  await t.as(U.manager, `select app.start_picking($1)`, [d]);
  await t.as(U.finance, `select app.cn_collect_arrive($1,100,current_date,null)`, [list[0].id]);
  assert.equal(await t.balance(c), before - 8500, '到了：按锁定的汇率冲欠款');
  await assert.rejects(t.as(U.finance, `select app.cn_collect_arrive($1,100,current_date,null)`, [list[0].id]), /已经处理过/);
});

test('现金客户隔夜没结清：只有「人民币在路上」能申请；老做法（approve）照旧进审批', async () => {
  const t = await setup(); const org = t.ids.org; const c = t.ids.camaraOme;
  const d0 = await t.toConfirmed(c, [{ product_id: t.ids.bg6mCover, qty_req: 10 }]);
  await t.shipAll(d0, null, new Date(Date.now() - 3 * 864e5).toISOString());
  await t.db.query(`update app.org_settings set value = '{"mode":"block","nocode":"pass"}' where org_id = $1 and key = 'debt_gate'`, [org]);
  const d = await t.val(U.hotline, `select app.create_quote($1,$2,'XOF',$3)`, [org, c, J([{ product_id: t.ids.bg6mScreen, qty_req: 5 }])]);
  assert.deepEqual((await t.val(U.hotline, `select app.debt_gate_state($1)`, [d])).hold.codes, ['cash']);
  await assert.rejects(t.as(U.hotline, `select app.debt_release_request($1,$2)`, [d, J({ kind: 'other', reason: '老板指定可以放' })]), /不能放行/);
  await t.val(U.hotline, `select app.debt_release_request($1,$2)`, [d, J({ kind: 'rmb', reason: '人民币在路上', cny: 50, proof: 'p.jpg' })]);
  // 老做法
  const t2 = await setup(); const c2 = t2.ids.camaraAbobo;
  await t2.db.query(`update app.customers set credit_days = 20 where id = $1`, [c2]);
  const e0 = await t2.toConfirmed(c2, [{ product_id: t2.ids.bg6mCover, qty_req: 10 }]); await t2.shipAll(e0, null, new Date(Date.now() - 30 * 864e5).toISOString());
  const e = await t2.val(U.hotline, `select app.create_quote($1,$2,'XOF',$3)`, [t2.ids.org, c2, J([{ product_id: t2.ids.bg6mScreen, qty_req: 5 }])]);
  const x = await t2.one(`select approval, approval_reasons from app.deals where id = $1`, [e]);
  assert.equal(x.approval, 'pending'); assert.ok(x.approval_reasons.includes('超账期'));
});

test('没编码的型号不卡整张单：不进审批，有货的行照常走，那一行供 0 不出库', async () => {
  const t = await setup(); const org = t.ids.org; const c = t.ids.camaraAbobo;
  await t.db.query(`update app.org_settings set value = '{"mode":"block","nocode":"pass"}' where org_id = $1 and key = 'debt_gate'`, [org]);
  const d = await t.val(U.hotline, `select app.create_quote($1,$2,'XOF',$3)`, [org, c, J([{ product_id: t.ids.bg6mCover, qty_req: 10 }, { req_category_id: t.ids.catScreen, req_model: 'CAMON 40', qty_req: 40 }])]);
  assert.notEqual((await t.one(`select approval from app.deals where id = $1`, [d])).approval, 'pending');
  await t.as(U.manager, `select app.start_picking($1)`, [d]);
  await t.as(U.picker, `select app.submit_pick($1,$2,'photo://pick.jpg','[]')`, [d, t.ids.picker]);
  await t.as(U.manager, `select app.create_sales_order($1,false)`, [d]);
  await t.as(U.hotline, `select app.customer_confirm($1,null,'whatsapp','proof://ok.jpg')`, [d]);
  await t.as(U.manager, `select app.review_pick($1,$2,'photo://pack.jpg')`, [d, t.ids.reviewer]);
  await t.shipAll(d);
  const ls = await t.lines(d);
  assert.equal(Number(ls[0].qty_shipped), 10); assert.equal(Number(ls[1].qty_shipped), 0);
  assert.equal(await t.due(d), 5500, '只算出了库的那一行');
});

test('0159 销售员名下欠款并进欠款闸：报价这步就拦，同一个申请放行，批了只放这一张', async () => {
  const t = await setup(); const org = t.ids.org; const a = t.ids.camaraAbobo;
  const emp = (await t.one(`select id from app.employees where org_id = $1 and deleted_at is null limit 1`, [org])).id;
  const b = (await t.one(`select id from app.customers where org_id = $1 and id <> $2 and status = 'active' and tier is not null limit 1`, [org, a])).id;
  await t.db.query(`update app.customers set owner_employee_id = $2, credit_days = 60, credit_limit = 999999999 where id in ($1, $3)`, [a, emp, b]);
  const d0 = await t.toConfirmed(a, [{ product_id: t.ids.bg6mCover, qty_req: 10 }]);
  await t.shipAll(d0, null, new Date(Date.now() - 3 * 864e5).toISOString());   // 客户 A 三天前的货没付（没超账期）
  await t.db.query(`insert into app.org_settings (org_id, key, value) values ($1, 'rep_debt_rules', '{"on":true}') on conflict (org_id, key) do update set value = excluded.value`, [org]);
  await t.db.query(`update app.org_settings set value = '{"mode":"block","nocode":"pass"}' where org_id = $1 and key = 'debt_gate'`, [org]);
  const d = await t.val(U.hotline, `select app.create_quote($1,$2,'XOF',$3)`, [org, b, J([{ product_id: t.ids.bg6mScreen, qty_req: 5 }])]);   // 同一个销售员名下的客户 B
  // 0160：A 有 60 天账期、才欠 3 天 → 没超期，不连累同一个销售员名下的 B
  assert.equal((await t.val(U.hotline, `select app.debt_gate_state($1)`, [d])).held, false, '没超账期不拦');
  assert.equal(Number(await t.val(U.manager, `select count(*) from app.rep_debt($1)`, [emp])), 0);
  await t.db.query(`update app.customers set credit_days = 2 where id = $1`, [a]);   // 账期改成 2 天 → 3 天前的货超期了
  const st = await t.val(U.hotline, `select app.debt_gate_state($1)`, [d]);
  assert.deepEqual(st.hold.codes, ['rep']); assert.match(st.text, /名下还有 1 个客户的货款没收回/);
  await assert.rejects(t.as(U.manager, `select app.start_picking($1)`, [d]), /CREDIT_BLOCK/);
  const id = await t.val(U.hotline, `select app.debt_release_request($1,$2)`, [d, J({ kind: 'other', reason: '老客户信得过' })]);
  await t.as(U.admin, `select app.debt_release_decide($1,true,'这次放',null)`, [id]);
  assert.equal((await t.val(U.hotline, `select app.debt_gate_state($1)`, [d])).held, false);
  await t.as(U.manager, `select app.start_picking($1)`, [d]);
  const d2 = await t.val(U.hotline, `select app.create_quote($1,$2,'XOF',$3)`, [org, b, J([{ product_id: t.ids.bg6mScreen, qty_req: 1 }])]);
  assert.deepEqual((await t.val(U.hotline, `select app.debt_gate_state($1)`, [d2])).hold.codes, ['rep'], '只放那一张');
  await t.db.query(`update app.org_settings set value = '{"on":false}' where org_id = $1 and key = 'rep_debt_rules'`, [org]);
  assert.equal((await t.val(U.hotline, `select app.debt_gate_state($1)`, [d2])).held, false, '规矩关了就不拦');
});
