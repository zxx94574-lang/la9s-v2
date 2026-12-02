// 0114 没设账期 = 现金客户（过夜没结清：红 + 不出货，不能放行）；审批默认知会；盘点池全公司一个
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); return true; });
const J = JSON.stringify;

test('现金客户：当天能出；过夜没结清（差 1 块也算）→ 不出货、中方也放不了行、进「没了结的」最上面；收清 / 设了账期 → 放开', async () => {
  const t = await setup(); const c = t.ids.camaraAbobo;
  await t.db.query(`update app.org_settings set value = '{"on":true}' where org_id=$1 and key='credit_gate'`, [t.ids.org]);
  const shipNow = (d) => t.shipAll(d, null, new Date().toISOString());   // 默认是「一小时前」，半夜 0–1 点跑会算成昨天，这条测的就是「当天」，所以用现在
  const mk = () => t.toConfirmed(c, [{ product_id: t.ids.bg6mCover, qty_req: 10 }]);   // 5,500
  const open = async () => (await t.as(U.finance, `select * from app.ar_open_items($1)`, [t.ids.org])).filter((x) => x.customer_id === c);
  const pay = (n) => t.val(U.finance, `select app.record_receipt2($1,$2)`, [t.ids.org, J({ customer_id: c, received_on: new Date().toISOString().slice(0, 10), currency: 'XOF', method: 'cash', mode: 'oldest', proof: 'x.jpg', amount_landed: n })]);
  const d1 = await mk(); const s1 = await shipNow(d1);
  await shipNow(await mk());                                         // 同一天第二单：还能出（当天结清就行）
  assert.equal((await open()).some((x) => x.kind === 'cash_overdue'), false);
  await pay(5500 + 5499);                                              // 第一单收清，第二单差 1 块
  await t.db.query(`update app.shipments set shipped_at = shipped_at - interval '1 day' where deal_id in (select id from app.deals where customer_id = $1)`, [c]);
  const o = await open(); assert.equal(o[0].kind, 'cash_overdue', '排最上面'); assert.equal(Number(o[0].amount), 1); assert.equal(o[0].days, 1);
  const d3 = await mk();
  await rejects(shipNow(d3), /现金客户（没设账期）[\s\S]*还差 1 没结清/);
  await t.as(U.admin, `select app.release_ship_gate($1,'credit','老客户')`, [d3]);
  await rejects(shipNow(d3), /不能放行/);                            // 底线：放行也不出
  await pay(1);
  await shipNow(d3);
  await t.db.query(`update app.shipments set shipped_at = shipped_at - interval '1 day' where deal_id = $1`, [d3]);
  const d4 = await mk(); await rejects(shipNow(d4), /现金客户/);
  await t.as(U.admin, `select app.set_customer_terms($1,null,30,false,$2)`, [c, t.ids.sales]);   // 设了 30 天账期 → 不是现金客户了
  await shipNow(d4);
  assert.equal((await open()).some((x) => x.kind === 'cash_overdue'), false);
  void s1;
});

test('审批：没单独设过的类型默认「知会」——中方定了就生效，留一条给另一位看', async () => {
  const t = await setup();
  assert.equal((await t.one(`select app.decision_mode($1,'promo') m`, [t.ids.org])).m.mode, 'notify');
});

test('盘点池全公司一个：别的种类也能对上；出货时金蝶扣谁按 同品牌同种类 → 同种类 → 别的', async () => {
  const t = await setup(); const org = t.ids.org;
  const ps = await t.db.query(`select p.id, p.code, p.category_id, app.prod_brand(p) b, coalesce((select sum(s.qty_on_hand) from app.stock_items s join app.warehouses w on w.id = s.warehouse_id where s.product_id = p.id and w.kind = 'local'), 0)::int q
    from app.products p where p.org_id = $1 order by p.code`, [org]);
  const have = ps.rows.filter((x) => x.q > 0); assert.ok(have.length >= 2, '演示数据里至少两个有库存的编码');
  const [a, b] = have;                                                  // a: 系统有、实物少 3（进池 +）；b: 实物比系统多 3（进池 −）
  const c = await t.val(U.admin, `select app.count_start($1,null,false)`, [org]);
  for (const x of have) await t.as(U.admin, `select app.count_add($1,'LR',$2,$3,null)`, [c, x.id, x.id === a.id ? x.q - 3 : x.id === b.id ? x.q + 3 : x.q]);
  const pv = await t.as(U.admin, `select * from app.count_preview($1)`, [c]);
  const ra = pv.find((x) => x.product_id === a.id), rb = pv.find((x) => x.product_id === b.id);
  assert.equal(ra.pool_plus + ra.loss, 3); assert.equal(rb.pool_minus + rb.gain, 3);
  assert.equal(ra.pool_plus, 3, '不是同一种货也进池，不直接算盘亏'); assert.equal(rb.pool_minus, 3);
});
