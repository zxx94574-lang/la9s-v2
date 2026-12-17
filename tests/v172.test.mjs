// 0172（Frank 12-17）：客户「金蝶录没录」+ 空出来的编码再用
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';

test('金蝶标记：换编码回到没录；放出编码 → 下一个新客户先用空号；拿回', async () => {
  const t = await setup(); const org = t.ids.org;
  const c2 = t.ids.camaraOme;
  // 销售不能点
  await assert.rejects(t.as(U.sales, `select app.customer_kd_mark($1,true)`, [c2]), /PERMISSION_DENIED/);
  await t.as(U.finance, `select app.customer_kd_mark($1,true)`, [c2]);
  assert.ok(await t.val(U.admin, `select kd_in_at from app.customers where id=$1`, [c2]));
  // 下一个号：现在最大 C003 不是两位字母前缀 → CI0001
  assert.equal(await t.val(U.admin, `select app.next_customer_code($1,'CI')`, [org]), 'CI0001');
  await t.db.query(`update app.customers set code='CI0045' where id=$1`, [c2]);
  assert.equal(await t.val(U.admin, `select kd_in_at from app.customers where id=$1`, [c2]), null);   // 编码变了 → 没录
  await t.db.query(`update app.customers set code='CI0116' where id=$1`, [t.ids.camaraAbobo]);
  assert.equal(await t.val(U.admin, `select app.next_customer_code($1,'CI')`, [org]), 'CI0117');
  // 放出 045：只中方、要原因
  await assert.rejects(t.as(U.manager, `select app.customer_code_release($1,'不做了')`, [c2]), /PERMISSION_DENIED/);
  await assert.rejects(t.as(U.admin, `select app.customer_code_release($1,'')`, [c2]), /INVALID/);
  assert.equal(await t.val(U.admin, `select app.customer_code_release($1,'不做了')`, [c2]), 'CI0045');
  const [o] = await t.as(U.admin, `select code, status::text as status from app.customers where id=$1`, [c2]);
  assert.equal(o.code, null); assert.equal(o.status, 'inactive');
  assert.equal(await t.val(U.admin, `select app.next_customer_code($1,'CI')`, [org]), 'CI0045');
  // 新客户拿到 045 → 池里记下、金蝶 = 没录；再下一个回到 117
  const [n] = await t.as(U.admin, `insert into app.customers (org_id,name,city,status,tier,temp_code) values ($1,'NEW','Abobo','prospect','REPAIR','T-1') returning id`, [org]);
  await t.as(U.admin, `select app.activate_customer($1,null,'REPAIR')`, [n.id]);
  await t.db.query(`update app.customers set code = app.next_customer_code($1,'CI'), status='active' where id=$2`, [org, n.id]);
  const [nn] = await t.as(U.admin, `select code, kd_in_at from app.customers where id=$1`, [n.id]);
  assert.equal(nn.code, 'CI0045'); assert.equal(nn.kd_in_at, null);
  const [f] = await t.as(U.admin, `select id, used_by from app.customer_code_free where org_id=$1 and code='CI0045'`, [org]);
  assert.equal(f.used_by, n.id);
  assert.equal(await t.val(U.admin, `select app.next_customer_code($1,'CI')`, [org]), 'CI0117');
  await assert.rejects(t.as(U.admin, `select app.customer_code_takeback($1)`, [f.id]), /CONFLICT/);
  // 有欠款的不让放
  await t.db.query(`insert into app.ar_entries (org_id, customer_id, currency, kind, amount) values ($1,$2,'XOF','opening',5000)`, [org, t.ids.camaraAbobo]);
  await assert.rejects(t.as(U.admin, `select app.customer_code_release($1,'x')`, [t.ids.camaraAbobo]), /CONFLICT/);
  // 放了还没人用 → 能拿回
  const big = t.ids.bigS; await t.db.query(`update app.customers set code='CI0099' where id=$1`, [big]);
  await t.as(U.admin, `select app.customer_code_release($1,'放错')`, [big]);
  const fid = await t.val(U.admin, `select id from app.customer_code_free where code='CI0099' and used_by is null`);
  await t.as(U.admin, `select app.customer_code_takeback($1)`, [fid]);
  assert.equal(await t.val(U.admin, `select code from app.customers where id=$1`, [big]), 'CI0099');
});
