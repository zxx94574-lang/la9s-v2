// 0110 应收与催账（2026-11-30 应收制度）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
import { customerAr, penaltyOf, dunMessage, hasContact, parseFeishu, feishuDiff, DUN_TPL, AR_POLICY, bucketIx } from '../src/lib/arCalc.js';

const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); return true; });
const J = JSON.stringify;

test('HQ 备案：主管提交要资料；通过 / 驳回只有中方；通过前要有额度或账期；每一步留记录', async () => {
  const t = await setup(); const c = t.ids.camaraAbobo;
  await rejects(t.as(U.hotline, `select app.set_customer_filing($1,'pending',null,$2)`, [c, J(['a.jpg'])]), /PERMISSION_DENIED/);
  await rejects(t.as(U.manager, `select app.set_customer_filing($1,'pending')`, [c]), /要传资料/);
  await t.as(U.manager, `select app.set_customer_filing($1,'pending','营业执照齐了',$2)`, [c, J(['licence.jpg', 'asset.jpg'])]);
  await rejects(t.as(U.manager, `select app.set_customer_filing($1,'approved')`, [c]), /PERMISSION_DENIED/);
  await rejects(t.as(U.admin, `select app.set_customer_filing($1,'approved')`, [c]), /额度或账期/);
  await rejects(t.as(U.admin, `select app.set_customer_filing($1,'rejected','')`, [c]), /驳回要写原因/);
  await t.as(U.admin, `select app.set_customer_terms($1,1000000,30,false,$2)`, [c, t.ids.sales]);
  await t.as(U.admin, `select app.set_customer_filing($1,'approved','总经理 12-01 批')`, [c]);
  const r = await t.one(`select hq_filing, hq_filed_on is not null f, jsonb_array_length(hq_filing_log) n, jsonb_array_length(hq_filing_docs) d from app.customers where id=$1`, [c]);
  assert.deepEqual(r, { hq_filing: 'approved', f: true, n: 2, d: 2 });
});

test('出库闸：打开「没备案 = 现结」后没付清不让出；付清 / 中方放行 / 协议客户 / 已备案 都能出；开关默认关', async () => {
  const t = await setup(); const c = t.ids.camaraAbobo;
  await t.db.query(`update app.org_settings set value = '{"on":true}' where org_id=$1 and key='credit_gate'`, [t.ids.org]);
  const mk = () => t.toConfirmed(c, [{ product_id: t.ids.bg6mCover, qty_req: 10 }]);   // 550 × 10 = 5,500
  await t.shipAll(await mk());                                                          // 开关默认关：照旧能出
  await t.db.query(`insert into app.org_settings (org_id, key, value) values ($1,'ar_policy','{"cash_first":true}')`, [t.ids.org]);
  const d2 = await mk();
  await rejects(t.shipAll(d2), /没有 HQ 备案，按现结/);
  await t.val(U.finance, `select app.record_receipt2($1,$2)`, [t.ids.org, J({ customer_id: c, received_on: new Date().toISOString().slice(0, 10), currency: 'XOF', method: 'cash', mode: 'oldest', proof: 'x.jpg', amount_landed: 11000 })]);
  await t.shipAll(d2);                                                                  // 上一单 + 这一单的钱都收了 → 能出
  const d3 = await mk();
  await rejects(t.shipAll(d3), /按现结/);
  await rejects(t.as(U.manager, `select app.release_ship_gate($1,'credit','老客户')`, [d3]), /PERMISSION_DENIED/);
  await t.as(U.admin, `select app.release_ship_gate($1,'credit','老客户，明天付')`, [d3]);
  await t.shipAll(d3);
  assert.ok(await t.one(`select 1 x from app.deal_events where deal_id=$1 and action='gate_released'`, [d3]), '例外放行留痕');
  const d4 = await mk();
  await rejects(t.shipAll(d4), /按现结/);
  await rejects(t.as(U.admin, `select app.set_customer_agreement($1,true,'')`, [c]), /要写依据/);
  await t.as(U.admin, `select app.set_customer_agreement($1,true,'2026 年度协议')`, [c]);
  await t.shipAll(d4);                                                                  // 协议客户只提醒不拦
  await t.as(U.admin, `select app.set_customer_agreement($1,false,null)`, [c]);
  await t.as(U.admin, `select app.set_customer_terms($1,100000000,365,false,$2)`, [c, t.ids.sales]);
  await t.as(U.admin, `select app.set_customer_filing($1,'approved','批了')`, [c]);
  await t.shipAll(await mk());                                                          // 备了案、额度账期内 → 能出
});

test('对账 / 催账记录、催收记录、应收交接', async () => {
  const t = await setup(); const c = t.ids.camaraAbobo;
  const row = { customer_id: c, total: 5500, paid: 0, due: 5500, lang: 'fr', group_name: 'CAMARA Abobo', message: 'Bonjour Patron' };
  await rejects(t.as(U.picker, `select app.ar_statement_batch($1,current_date,$2)`, [t.ids.org, J([row])]), /PERMISSION_DENIED/);
  await rejects(t.as(U.finance, `select app.ar_statement_batch($1,current_date,$2)`, [t.ids.org, J([{ ...row, due: -15 }])]), /0 或负数/);
  const batch = await t.val(U.finance, `select app.ar_statement_batch($1,current_date,$2)`, [t.ids.org, J([row])]);
  assert.match(batch, /^DZ-/);
  const s = await t.one(`select id, status from app.ar_statements where batch=$1`, [batch]);
  await t.as(U.hotline, `select app.ar_statement_mark($1,'sent')`, [s.id]);
  await rejects(t.as(U.hotline, `select app.ar_statement_mark($1,'confirmed')`, [s.id]), /留证据/);
  await t.as(U.hotline, `select app.ar_statement_mark($1,'confirmed','ok.jpg','客户回了 OK')`, [s.id]);
  await rejects(t.as(U.hotline, `select app.ar_statement_mark($1,'todo')`, [s.id]), /不能退回/);

  await rejects(t.as(U.hotline, `select app.ar_collection_add($1,$2)`, [c, J({ method: '电话' })]), /写结果/);
  await t.as(U.hotline, `select app.ar_collection_add($1,$2)`, [c, J({ method: '电话', promise_on: '2026-12-05', promise_amount: 3000, employee_id: t.ids.sales })]);
  const b = (await t.as(U.finance, `select * from app.ar_board($1) where id=$2`, [t.ids.org, c]))[0];
  assert.equal(b.last_statement_status, 'confirmed'); assert.equal(Number(b.promise_amount), 3000);
  await rejects(t.as(U.picker, `select * from app.ar_board($1)`, [t.ids.org]), /PERMISSION_DENIED/);

  await rejects(t.as(U.hotline, `select app.ar_handover_submit($1,$2,$3,null,'离职')`, [t.ids.org, t.ids.sales, t.ids.reviewer]), /PERMISSION_DENIED/);
  const h = await t.val(U.manager, `select app.ar_handover_submit($1,$2,$3,$4,'Koffi 离职')`, [t.ids.org, t.ids.sales, t.ids.reviewer, t.ids.picker]);
  const snap = (await t.one(`select snapshot from app.ar_handovers where id=$1`, [h])).snapshot;
  assert.equal(snap.length, 3, '名下 3 位客户的应收清单存了一份');
  await rejects(t.as(U.manager, `select app.ar_handover_decide($1,true,null)`, [h]), /PERMISSION_DENIED/);
  await rejects(t.as(U.admin, `select app.ar_handover_decide($1,false,'')`, [h]), /没交清/);
  assert.equal((await t.one(`select owner_employee_id o from app.customers where id=$1`, [c])).o, t.ids.sales, '没审核前客户不动');
  await t.as(U.admin, `select app.ar_handover_decide($1,true,null)`, [h]);
  assert.equal((await t.one(`select owner_employee_id o from app.customers where id=$1`, [c])).o, t.ids.reviewer);
});

test('算法：账龄分档、超范围金额、扣款测算、催账消息、飞书核对', () => {
  const today = '2026-12-01'; const ago = (n) => new Date(Date.parse(today) - n * 864e5).toISOString().slice(0, 10);
  assert.deepEqual([10, 45, 100, 200, 300, 400].map(bucketIx), [0, 1, 2, 3, 4, 5]);
  // 没备案：全部算超范围，报警
  const a = customerAr({ hq_filing: 'none' }, [{ deal_id: 1, due: 1000, first_shipped_at: ago(100) }, { deal_id: 2, due: 500, first_shipped_at: ago(10) }], today);
  assert.equal(a.type, 'cash'); assert.equal(a.outAmt, 1500); assert.equal(a.alarm, true); assert.deepEqual(a.buckets, [500, 0, 1000, 0, 0, 0]);
  // 备了案、账期 30 天：只有超 30 天的单算；额度 800 → 总欠 1500，超 700，其中超账期的 1000 已经盖住，不重复算
  const b = customerAr({ hq_filing: 'approved', credit_days: 30, credit_limit: 800 }, [{ deal_id: 1, due: 1000, first_shipped_at: ago(100) }, { deal_id: 2, due: 500, first_shipped_at: ago(10) }], today);
  assert.equal(b.outAmt, 1000); assert.equal(b.overdueAmt, 1000); assert.equal(b.overLimit, 700); assert.equal(b.alarm, false);
  // 只有额度：超的 200 从最老的单上算
  const c = customerAr({ hq_filing: 'approved', credit_limit: 1300 }, [{ deal_id: 1, due: 1000, first_shipped_at: ago(100) }, { deal_id: 2, due: 500, first_shipped_at: ago(10) }], today);
  assert.equal(c.outAmt, 200); assert.equal(c.out[0].why, '超额度');
  // 扣款：100 天的 1000（3–6 个月扣 50%）+ 利息 1% × 100/30 个月；产品线经理没人 → 40% 并给国家经理
  const pol = { ...AR_POLICY, shares: [{ title: '业务总经理', name: 'A', pct: 20 }, { title: '中方国家经理', name: 'B', pct: 40 }, { title: '中方产品线销售经理', name: '', pct: 40, vacant_to: 1 }] };
  const p = penaltyOf([{ c: { id: 1, code: 'CI0001', name: 'X' }, ar: a }], pol);
  assert.equal(p.principal, 500); assert.equal(p.interest, Math.round(1000 * 0.01 * 100 / 30) + Math.round(500 * 0.01 * 10 / 30));
  assert.deepEqual(p.shares.map((s) => s.pct), [20, 80, 0]); assert.equal(p.shares.reduce((x, s) => x + s.amount, 0), p.total);
  // 6–9 个月没定：不扣本金，但要报出来
  const u = penaltyOf([{ c: { id: 2 }, ar: customerAr({ hq_filing: 'none' }, [{ deal_id: 3, due: 1000, first_shipped_at: ago(200) }], today) }], pol);
  assert.equal(u.principal, 0); assert.deepEqual(u.undecided, ['6–9 个月']);
  // 消息：法语千位空格 + 日/月/年；不带「/编号」；模板里不许有联系方式
  const m = dunMessage(null, 'fr', { name: 'PR OZAM/39', code: 'CI0039', total: 27961600, paid: 23899680, due: 4061920 }, today);
  assert.match(m, /Bonjour Patron/); assert.match(m, /PR OZAM \(CI0039\)/); assert.match(m, /4 061 920 FCFA/); assert.match(m, /01\/12\/2026/); assert.doesNotMatch(m, /Madame/);
  for (const l of ['fr', 'en', 'zh']) assert.equal(hasContact(DUN_TPL[l]), false);
  assert.equal(hasContact('Appelez +225 07 01 02 03 04'), true); assert.equal(hasContact('Cocody, Rue des Jardins'), true);
  // 飞书粘贴
  const f = parseFeishu([['序号', '等级', 'Code', 'Nom', 'Prix Total', 'Montant reçu', 'Rester à payer', '员工'], [1, 'S', 'CI0003', 'THOMAS/3', '384,341,800', '357,795,050', '26,546,750', 'Roland'], [2, 'Retail Shop', 'CI0100', 'Port-Bouët BEN/100', 103700, 103715, -15, '']]);
  assert.equal(f.length, 2); assert.equal(f[0].reste, 26546750); assert.equal(f[1].reste, -15);
  const d = feishuDiff(f, [{ id: 'x', code: 'CI0003', name: 'THOMAS', due: 26000000 }, { id: 'y', code: 'CI0009', name: 'Z', due: 5 }]);
  assert.equal(d.unmatched.length, 1); assert.equal(d.mismatched[0].diff, 546750); assert.equal(d.onlySys.length, 1); assert.equal(d.rows[0].group_default, 'THOMAS');
});
