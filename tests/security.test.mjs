// 319 安全：照服务器的样子，以「登录员工」这个数据库角色跑（行级权限 / 列权限 / 函数执行权都生效）。
// 平时别的测试都是超级用户跑的，权限上的洞测不出来；这个文件专门守这条线。新加表 / 视图 / 函数没守好，这里会红。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
const denied = (p) => assert.rejects(p, (e) => { assert.match(e.message, /permission denied|PERMISSION_DENIED/i); return true; });
const J = JSON.stringify;

test('成本 / 工资：员工在数据库这一层读不到；中方走专用入口读得到', async () => {
  const t = await setup(); const org = t.ids.org;
  const d = await t.toConfirmed(t.ids.camaraAbobo, [{ product_id: t.ids.bg6mCover, qty_req: 10 }]); await t.shipAll(d);
  for (const who of [U.picker, U.hotline, U.manager, U.finance]) {
    await denied(t.asRole(who, `select rmb_cost from app.products limit 1`));
    await denied(t.asRole(who, `select p.* from app.products p limit 1`));
    await denied(t.asRole(who, `select unit_cost from app.shipment_lines limit 1`));
    await denied(t.asRole(who, `select rmb_cost from app.fob_lines limit 1`));
    await denied(t.asRole(who, `select base_salary from app.employees limit 1`));
    await denied(t.asRole(who, `select * from app.v_batch_layers limit 1`));
    assert.equal((await t.asRole(who, `select count(*)::int n from app.v_cost_products`))[0].n, 0, '成本入口：员工一行都没有');
    assert.equal((await t.asRole(who, `select count(*)::int n from app.v_cost_ship_lines`))[0].n, 0);
    assert.equal((await t.asRole(who, `select count(*)::int n from app.v_pay_employees`))[0].n, 0);
    assert.equal((await t.asRole(who, `select count(*)::int n from app.product_batches`))[0].n, 0, '批次成本表');
    assert.equal((await t.asRole(who, `select count(*)::int n from app.payroll`))[0].n, 0, '工资表');
    assert.ok((await t.asRole(who, `select id, code, model, category_id from app.products limit 3`)).length > 0, '别的列照常能读');
    assert.ok((await t.asRole(who, `select id, qty, unit_price, amount from app.shipment_lines limit 3`)).length > 0);
    assert.ok((await t.asRole(who, `select id, short_name, emp_no from app.employees limit 3`)).length > 0);
  }
  assert.ok((await t.asRole(U.admin, `select count(*)::int n from app.v_cost_products`))[0].n > 0, '中方读得到成本');
  assert.ok((await t.asRole(U.admin, `select count(*)::int n from app.v_cost_ship_lines`))[0].n > 0);
  assert.ok((await t.asRole(U.admin, `select count(*)::int n from app.v_pay_employees`))[0].n > 0);
  void org;
});

test('不是本公司的账号：什么都看不到；没登录：更看不到', async () => {
  const t = await setup();
  const d = await t.toConfirmed(t.ids.camaraAbobo, [{ product_id: t.ids.bg6mCover, qty_req: 10 }]); await t.shipAll(d);
  for (const who of [U.outsider, '']) {
    for (const rel of ['customers', 'deals', 'deal_lines', 'shipments', 'stock_items', 'employees', 'receipts', 'cash_accounts', 'cash_moves', 'product_prices', 'org_settings', 'v_deal_due', 'v_customer_credit', 'v_deal_totals', 'v_replenish', 'v_cash_holding', 'decisions', 'po_docs', 'access_unlocks']) {
      const cols = rel === 'employees' ? 'id' : rel === 'customers' ? 'id' : '1';
      assert.equal((await t.asRole(who, `select count(*)::int n from (select ${cols} from app.${rel}) x`))[0].n, 0, `${rel} 对外人应该是空的`);
    }
  }
  assert.ok((await t.asRole(U.picker, `select count(*)::int n from app.v_deal_due`))[0].n > 0, '本公司员工看得到欠款数');
});

test('员工不能直接改表，也调不了系统内部函数', async () => {
  const t = await setup(); const org = t.ids.org;
  for (const who of [U.picker, U.manager, U.finance]) {
    await denied(t.asRole(who, `update app.products set model = 'X' where org_id = $1`, [org]));
    await denied(t.asRole(who, `delete from app.deals`));
    await denied(t.asRole(who, `insert into app.org_settings (org_id, key, value) values ($1, 'perm_matrix', '{}')`, [org]));
    await denied(t.asRole(who, `update app.customers set credit_days = 999`));
    await denied(t.asRole(who, `update app.members set roles = '{admin}'`));
    await denied(t.asRole(who, `select app.deal_event($1, 'x', '{}')`, [org]));
    await denied(t.asRole(who, `select app.audit($1, 'x', 'y', null, '{}')`, [org]));
    await denied(t.asRole(who, `select app.bin_sync_default($1, $2)`, [org, t.ids.bg6mCover]));
    await denied(t.asRole(who, `select app.tier_price($1, $2, 'XOF')`, [t.ids.bg6mCover, t.ids.camaraAbobo]));
  }
  // 带守卫的入口：权限不够照样被拒
  await denied(t.asRole(U.picker, `select app.set_org_setting($1, 'perm_matrix', '{}')`, [org]));
  await denied(t.asRole(U.picker, `select * from app.change_log($1, 10)`, [org]));
  assert.ok(Array.isArray(await t.asRole(U.admin, `select * from app.change_log($1, 10)`, [org])), '变更记录：中方能打开（0092 起一直是坏的，0115 修）');
  assert.equal(Number((await t.asRole(U.hotline, `select app.tier_price_staff($1, $2, 'XOF') p`, [t.ids.bg6mCover, t.ids.camaraAbobo]))[0].p), 550);
  assert.equal((await t.asRole(U.outsider, `select app.tier_price_staff($1, $2, 'XOF') p`, [t.ids.bg6mCover, t.ids.camaraAbobo]))[0].p, null);
});

test('整条主流程用员工的数据库角色走得通（报价 → 出库 → 收款 → 退货）', async () => {
  const t = await setup(); const org = t.ids.org; const c = t.ids.camaraAbobo;
  const v = async (who, sql, p) => Object.values((await t.asRole(who, sql, p))[0])[0];
  const d = await v(U.hotline, `select app.create_quote($1,$2,'XOF',$3)`, [org, c, J([{ product_id: t.ids.bg6mCover, qty_req: 10 }])]);
  await t.asRole(U.manager, `select app.start_picking($1)`, [d]);
  await t.asRole(U.picker, `select app.submit_pick($1,$2,'p.jpg','[]')`, [d, t.ids.picker]);
  await t.asRole(U.manager, `select app.create_sales_order($1,$2)`, [d, false]);
  await t.asRole(U.hotline, `select app.customer_confirm($1,null,'whatsapp','ok.jpg')`, [d]);
  await t.asRole(U.manager, `select app.review_pick($1,$2,'r.jpg')`, [d, t.ids.reviewer]);
  await t.asRole(U.manager, `select app.ship($1,now(),'yango_moto','+2250700000000','Abobo','y.jpg',null)`, [d]);
  assert.equal(Number((await t.asRole(U.finance, `select due from app.v_deal_due where deal_id = $1`, [d]))[0].due), 5500);
  await t.asRole(U.finance, `select app.record_receipt2($1,$2)`, [org, J({ customer_id: c, received_on: new Date().toISOString().slice(0, 10), currency: 'XOF', method: 'cash', mode: 'oldest', proof: 'x.jpg', amount_landed: 5500 })]);
  assert.equal(Number((await t.asRole(U.picker, `select due from app.v_deal_due where deal_id = $1`, [d]))[0].due), 0, '仓库看到的欠款也是冲过账的数');
  const l = (await t.asRole(U.hotline, `select id from app.deal_lines where deal_id = $1`, [d]))[0].id;
  const r = await v(U.hotline, `select app.request_return($1,'quality','坏',$2,null,now(),'r.jpg')`, [d, J([{ line_id: l, qty: 1 }])]);
  await t.asRole(U.hotline, `select app.return_reconciled($1,'ok.jpg')`, [r]);
  await denied(t.asRole(U.hotline, `select app.decide_return($1,true,null)`, [r]));
  await t.asRole(U.admin, `select app.decide_return($1,true,null)`, [r]);
});

test('体检：新加的表 / 视图 / 函数没守好就红', async () => {
  const t = await setup(); const q = async (s) => (await t.db.query(s)).rows;
  const noRls = (await q(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'app' and c.relkind = 'r' and not c.relrowsecurity and has_table_privilege('authenticated', c.oid, 'select')`)).map((x) => x.relname).sort();
  assert.deepEqual(noRls, ['countries', 'currencies'], '员工读得到的表都要开行级权限（国家 / 币种是公开字典）');
  const writable = await q(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'app' and c.relkind in ('r','v') and (has_table_privilege('authenticated', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update') or has_table_privilege('authenticated', c.oid, 'delete'))`);
  assert.deepEqual(writable, [], '员工不能直接写任何表，写一律走带权限检查的函数');
  // 按拥有者身份跑的视图：定义里必须自己带守卫
  const dv = await q(`select c.relname, pg_get_viewdef(c.oid) d from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'app' and c.relkind = 'v' and has_table_privilege('authenticated', c.oid, 'select')
    and not coalesce((select option_value::boolean from pg_options_to_table(c.reloptions) where option_name = 'security_invoker'), false)`);
  const bare = dv.filter((x) => !/is_member\(|has_role\(|has_role_txt\(|can_see_cost\(|can_see_pay\(/.test(x.d)).map((x) => x.relname);
  assert.deepEqual(bare, [], '这些视图绕过行级权限又没有自己的守卫');
  // 成本 / 工资列
  const leak = await q(`select c.relname || '.' || a.attname as col from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'app' and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped and has_column_privilege('authenticated', c.oid, a.attnum, 'select')
      and c.relname in ('products','shipment_lines','fob_lines','employees') and a.attname in ('rmb_cost','cost_owner','cost_updated_at','fob_rmb','unit_cost','cost_src','base_salary','incentive_per_piece','incentive_rate','allowance')`);
  assert.deepEqual(leak, [], '成本 / 工资列');
  // 会改数据、按拥有者身份跑、员工能调的函数：要么自己查权限，要么只是转给查权限的函数（下面这张名单是逐个看过的）
  const REVIEWED = new Set(['account_change_password', 'account_login', 'account_send_otp', 'guest_inquiry', 'guest_inquiry2', 'staff_login',   // 不登录也能用，函数里自己校验密码 / 限频
    'complete_task', 'compute_payroll', 'create_quote_fx', 'create_quote_priced', 'decision_exec', 'edit_quote_fx', 'edit_quote_priced', 'fob_ship', 'issue_directive3', 'issue_directive4', 'issue_task',
    'punch', 'request_return', 'return_reconciled', 'set_promo', 'sign_receipt',                                                               // 只是转给带守卫的函数，被拒整笔回滚
    'ensure_remit_accounts',
    'staff_change_password', 'staff_forgot', 'staff_seen']);                                                                                                               // 只能改自己的，要原密码                                                                                                               // 0115 起不是中方 / 财务就什么都不做
  const fns = await q(`select p.proname, prosrc src from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.prokind = 'f' and p.prosecdef and p.provolatile = 'v'
    and has_function_privilege('authenticated', p.oid, 'execute') and p.prorettype <> 'trigger'::regtype`);
  const weak = [...new Set(fns.filter((f) => !/require_role|has_role|perm_ok|is_member|_shop_check|portal_me\(|PERMISSION_DENIED/.test(f.src)).map((f) => f.proname))].filter((n) => !REVIEWED.has(n)).sort();
  assert.deepEqual(weak, [], '这些函数能改数据、员工能调、里面却没有权限检查：加检查，或 revoke execute，或逐个看过后加进 REVIEWED');
  // 0149（571）：app 里的函数不能留着 PUBLIC 的执行权（新函数默认带，写完要 revoke … from public）
  const pub = (await q(`select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.prokind in ('f','p')
    and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))`)).map((x) => x.sig).sort();
  assert.deepEqual(pub, [], '这些函数还开着 PUBLIC 执行权：加 revoke execute on function … from public（该给员工用的再 grant … to authenticated）');
});

test('服务器的数据通道 exec_sql：不能在查询里把自己改成别人', async () => {
  const t = await setup(); const org = t.ids.org;
  const { readFileSync } = await import('node:fs');
  await t.db.exec(readFileSync(new URL('../supabase/server/0002_exec_sql_v2.sql', import.meta.url), 'utf8').replace(/revoke all on function public.exec_sql\(text\) from public, anon;/, 'revoke all on function public.exec_sql(text) from public;'));
  const ex = (who, q) => t.asRole(who, `select public.exec_sql($1) r`, [q]);
  const ADMIN = U.admin;
  assert.ok((await ex(U.picker, `select id, model from app.products limit 2`))[0].r.length > 0, '正常查询能跑');
  assert.equal((await ex(U.picker, `select count(*) n from app.payroll`))[0].r[0].n, 0);
  const tries = [
    `select set_config('request.jwt.claim.sub', '${ADMIN}', true)`,
    `select pg_catalog.set_config('request.jwt.claim.sub', '${ADMIN}', true)`,
    `select U&"set\\005Fconfig"('request.jwt.claim.sub', '${ADMIN}', true)`,
    `select "set_config"('request.jwt.claim.sub', '${ADMIN}', true)`,
    `select 1) t; select set_config('request.jwt.claim.sub', '${ADMIN}', true); select (1`,
    `select current_setting('request.jwt.claim.sub')`,
    `select * from information_schema.tables`,
    `select public.exec_sql('select 1')`,
    `select rmb_cost from app.products`,
    `select * from app.v_batch_layers`,
    `update app.products set model = 'x' returning id`,
    `with x as (delete from app.deals returning id) select * from x`,
    `select app.deal_event('${org}', 'x', '{}')`,
  ];
  for (const q of tries) await assert.rejects(ex(U.picker, q), (e) => { assert.match(e.message, /FORBIDDEN|permission denied|PERMISSION_DENIED|syntax|data-modifying/i, q); return true; }, q);
  await assert.rejects(ex('', `select 1`), /NOT_AUTHENTICATED/);
});

test('数据通道第四版：名单里的中方用员工账号 —— 不带 actas 只看（回滚），带 actas 照常生效并留痕', async () => {
  const t = await setup(); const org = t.ids.org;
  const { readFileSync } = await import('node:fs');
  const fix = (s) => s.replace(/revoke all on function public.exec_sql\(text\) from public, anon;/, 'revoke all on function public.exec_sql(text) from public;');
  await t.db.exec(fix(readFileSync(new URL('../supabase/server/0002_exec_sql_v2.sql', import.meta.url), 'utf8')));
  await t.db.exec(fix(readFileSync(new URL('../supabase/server/0005_exec_sql_actas.sql', import.meta.url), 'utf8')));
  await t.db.query(`insert into app.pw_viewers (org_id, user_id) values ($1,$2)`, [org, U.admin]);
  await t.db.query(`update app.members set employee_id = $1 where user_id = $2 and org_id = $3`, [t.ids.picker, U.picker, org]);
  const ex = async (who, headers, q) => { await t.db.query(`select set_config('request.headers', $1, false)`, [JSON.stringify(headers)]); try { return (await t.asRole(who, `select public.exec_sql($1) r`, [q]))[0].r; } finally { await t.db.query(`select set_config('request.headers', '', false)`); } };
  const req = `select app.long_leave_request('${org}', '{"kind":"年假","from":"2027-03-01","to":"2027-03-05"}'::jsonb) as id`;
  const n = async () => (await t.db.query(`select count(*)::int n from app.long_leaves`)).rows[0].n;
  // 只看：跑得通，但一笔也没留下
  await ex(U.admin, { 'x-la9s-viewas': U.picker }, req); assert.equal(await n(), 0);
  // 用他的账号：留下了，记在他名下（等批，不是中方直接生效），操作记录带 acted_by
  await ex(U.admin, { 'x-la9s-viewas': U.picker, 'x-la9s-actas': '1' }, req); assert.equal(await n(), 1);
  const row = (await t.db.query(`select status, requested_by, employee_id from app.long_leaves`)).rows[0];
  assert.equal(row.status, 'pending'); assert.equal(row.requested_by, U.picker); assert.equal(row.employee_id, t.ids.picker);
  const au = (await t.db.query(`select user_id, detail from app.audit_log where action = 'long_leave_request'`)).rows[0];
  assert.equal(au.user_id, U.picker); assert.ok(au.detail.acted_by, '操作记录里写着真正动手的是谁');
  // 用完身份换回来了：同一条通道不带头 = 中方自己
  assert.equal((await ex(U.admin, {}, `select app.uid() as u`))[0].u, U.admin);
  assert.equal((await ex(U.admin, { 'x-la9s-viewas': U.picker, 'x-la9s-actas': '1' }, `select app.uid() as u`))[0].u, U.picker);
  // 不在名单里的人带这两个头也没用
  await assert.rejects(ex(U.hotline, { 'x-la9s-viewas': U.picker, 'x-la9s-actas': '1' }, req), /只有中方/);
  await assert.rejects(ex(U.manager, { 'x-la9s-viewas': U.admin, 'x-la9s-actas': '1' }, `select 1 as x`), /只有中方/);
  // 以他的身份也拿不到他本来拿不到的东西
  await assert.rejects(ex(U.admin, { 'x-la9s-viewas': U.picker, 'x-la9s-actas': '1' }, `select rmb_cost from app.products limit 1`), /permission denied/i);
});
