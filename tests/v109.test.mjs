// 深检（11-30）第一层：账和货。造一批完整业务，每一步之后跑一遍恒等式（tests/invariants.mjs）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, U } from './harness.mjs';
import { snapshot, check } from './invariants.mjs';

const today = () => new Date().toISOString().slice(0, 10);
const J = JSON.stringify;

// 可重复的随机数：同一个种子每次跑出同一串操作，出了问题能原样复现
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

async function world() {
  const t = await setup();
  // 两批进货（先进先出要用）：便宜的老批次 + 贵的新批次
  for (const [prod, po, on, qty, price] of [
    [t.ids.bg6mCover, 'PO-A', '2026-01-10', 300, 2.0], [t.ids.bg6mCover, 'PO-B', '2026-03-10', 300, 3.0],
    [t.ids.bg6mScreen, 'PO-A', '2026-01-10', 60, 20], [t.ids.x6516, 'PO-B', '2026-03-10', 250, 12]]) {
    await t.db.query(`insert into app.product_batches (org_id, product_id, po_no, ordered_on, qty, currency, unit_price, freight_xof) values ($1,$2,$3,$4,$5,'CNY',$6,50)`,
      [t.ids.org, prod, po, on, qty, price]);
  }
  t.acc = {};
  for (const [k, name, cur] of [['xof', 'Cash-XOF', 'XOF'], ['cny', 'Cash-RMB', 'CNY']]) {
    t.acc[k] = (await t.one(`insert into app.cash_accounts (org_id, name, kind, currency) values ($1,$2,'cash',$3) returning id`, [t.ids.org, name, cur])).id;
  }
  return t;
}

test('恒等式随机跑：下单 → 找货 → 出库（分批）→ 撤销出库 → 签收 → 收款（最老 / 指定 / 预付 / 跨币种）→ 撤销收款 → 退货 → 检验，每一步账和货都对', async () => {
  for (const seed of (process.env.FUZZ_SEEDS ? process.env.FUZZ_SEEDS.split(',').map(Number) : [1, 7, 42])) {
    const t = await world();
    const snap = await snapshot(t);
    const r = rng(seed);
    const pick = (a) => a[Math.floor(r() * a.length)];
    const custs = [t.ids.camaraAbobo, t.ids.camaraOme, t.ids.bigS];
    const prods = [t.ids.bg6mCover, t.ids.bg6mScreen, t.ids.x6516];
    const deals = []; const ships = []; const rcpts = []; const rets = []; const stat = {};
    const tryDo = async (name, fn) => {
      try { await fn(); stat[name + ' ✓'] = (stat[name + ' ✓'] || 0) + 1; } catch (e) {
        stat[name + ' ✗ ' + e.message.slice(0, 60)] = (stat[name + ' ✗ ' + e.message.slice(0, 60)] || 0) + 1;
        // 业务规则拒绝是正常的（库存不够、状态不对…）；真正的程序错误（空指针、SQL 语法、约束）不放过
        if (!/VALIDATION|BAD_STATE|PERMISSION_DENIED|NOT_FOUND|STOCK|INSUFFICIENT|APPROVAL|LOSS|HOLD|BLOCK|拦|不能|必须|超过|不够|没有|已经|要先|请/.test(e.message)) throw new Error(`${name}（种子 ${seed}）：${e.message}`);
      }
      await check(t, snap, `${name} 种子 ${seed}`);
    };
    const ops = {
      quote: async () => {
        const lines = [{ product_id: pick(prods), qty_req: 1 + Math.floor(r() * 30) }];
        if (r() < 0.4) lines.push({ product_id: pick(prods.filter((p) => p !== lines[0].product_id)), qty_req: 1 + Math.floor(r() * 10) });
        const d = await t.val(U.manager, `select app.create_quote($1,$2,'XOF',$3)`, [t.ids.org, pick(custs), J(lines)]);
        deals.push(d);
      },
      advance: async () => {
        const d = pick(deals); if (!d) return;
        const s = await t.status(d);
        if (s === 'quoted' || s === 'hotline_ok') await t.as(U.manager, `select app.start_picking($1)`, [d]);
        else if (s === 'picking') await t.as(U.picker, `select app.submit_pick($1,$2,'p.jpg','[]')`, [d, t.ids.picker]);
        else if (s === 'picked') await t.as(U.manager, `select app.create_sales_order($1)`, [d]);
        else if (s === 'ordered') await t.as(U.hotline, `select app.customer_confirm($1,null,'whatsapp','c.jpg')`, [d]);
        else if (s === 'confirmed') await t.as(U.manager, `select app.review_pick($1,$2,'r.jpg')`, [d, t.ids.reviewer]);
        else if (s === 'reviewed' || s === 'partial') {
          const ls = (await t.lines(d)).filter((l) => l.qty_supply > l.qty_shipped);
          const items = r() < 0.5 ? null : ls.map((l) => ({ line_id: l.id, qty: Math.max(1, Math.floor((l.qty_supply - l.qty_shipped) * r())) }));
          ships.push(await t.shipAll(d, items));
        }
      },
      revert: async () => { const d = pick(deals); if (d) await t.as(U.manager, `select app.revert_step($1,'客户改数量')`, [d]); },
      cancel: async () => { const d = pick(deals); if (d && r() < 0.3) await t.as(U.manager, `select app.cancel_deal($1,'客户不要了')`, [d]); },
      voidShip: async () => { const s = pick(ships); if (s) await t.as(U.manager, `select app.void_shipment($1,'Yango 去不了')`, [s]); },
      sign: async () => { const s = pick(ships); if (s) await t.as(U.hotline, `select app.sign_receipt($1,'s.jpg',now(),'Awa','0701020304','boss')`, [s]); },
      pay: async () => {
        const c = pick(custs); const mode = pick(['oldest', 'oldest', 'none', 'specific']);
        const open = (await t.db.query(`select deal_id from app.v_deal_due where customer_id=$1 and due>0`, [c])).rows.map((x) => x.deal_id);
        const p = { customer_id: c, received_on: today(), currency: 'XOF', method: 'cash', mode, proof: 'x.jpg', amount_landed: 500 + Math.floor(r() * 20000), account_id: t.acc.xof };
        if (mode === 'specific') { if (!open.length) return; p.targets = [pick(open)]; }
        rcpts.push(await t.val(U.finance, `select app.record_receipt2($1,$2)`, [t.ids.org, J(p)]));
      },
      payRmb: async () => {   // 客户付人民币、冲西法的账：锁当时汇率，原币和折算都留
        const p = { customer_id: pick(custs), received_on: today(), currency: 'CNY', account_currency: 'XOF', rate: 85 + Math.floor(r() * 10), method: 'cash', mode: 'oldest',
          proof: 'x.jpg', amount_landed: 10 + Math.floor(r() * 200), account_id: t.acc.cny };
        if (r() < 0.5) { p.fee = 1 + Math.floor(r() * 5); p.fee_bearer = pick(['company', 'customer']); }
        rcpts.push(await t.val(U.finance, `select app.record_receipt2($1,$2)`, [t.ids.org, J(p)]));
      },
      voidPay: async () => { const x = pick(rcpts); if (x && r() < 0.5) await t.as(U.finance, `select app.void_receipt($1,'录错了')`, [x]); },
      ret: async () => {
        const d = pick(deals); if (!d) return;
        const ls = (await t.lines(d)).filter((l) => l.qty_shipped - l.qty_returned > 0); if (!ls.length) return;
        const l = pick(ls);
        rets.push(await t.val(U.hotline, `select app.request_return($1,'quality','坏',$2,null,now(),'r.jpg')`, [d, J([{ line_id: l.id, qty: 1 + Math.floor(r() * (l.qty_shipped - l.qty_returned)) }])]));
      },
      decideRet: async () => { const x = pick(rets); if (x) await t.as(U.admin, `select app.decide_return($1,$2,'核实过')`, [x, r() < 0.8]); },
      verify: async () => { const x = pick(rcpts); if (x) await t.as(U.admin, `select app.verify_receipt($1)`, [x]); },
      adjust: async () => {   // 出库后价格调整（多收 / 少收）
        const d = pick(deals); if (!d) return;
        await t.as(U.admin, `select app.adjust_price($1,$2,'客户谈的','a.jpg')`, [d, (r() < 0.7 ? -1 : 1) * (100 + Math.floor(r() * 3000))]);
      },
      disc: async () => {     // 客户说少了 → 中方认 / 不认
        const s = pick(ships); if (!s) return;
        const sl = (await t.db.query(`select deal_line_id, qty from app.shipment_lines where shipment_id=$1`, [s])).rows; if (!sl.length) return;
        const x = pick(sl);
        const id = await t.val(U.hotline, `select app.report_discrepancy($1,'short',$2,'d.jpg','少了')`, [s, J([{ deal_line_id: x.deal_line_id, received: Math.floor(x.qty * r()) }])]);
        await check(t, snap, `报差异 种子 ${seed}`);
        await t.as(U.admin, `select app.decide_discrepancy($1,$2,'仓库少放',$3,'核实过')`, [id, pick(['credit', 'credit', 'reject']), pick(['in_warehouse', 'lost'])]);
      },
      writeoff: async () => {
        const open = (await t.db.query(`select deal_id, due from app.v_deal_due where due > 0`)).rows; if (!open.length) return;
        const o = pick(open);
        await t.as(U.admin, `select app.write_off($1,$2,'抹零')`, [o.deal_id, Math.min(Number(o.due), 1 + Math.floor(r() * 400))]);
      },
      refund: async () => {
        const pre = (await t.db.query(`select customer_id, sum(unallocated) u from app.v_receipt_open where unallocated > 0 and account_currency = 'XOF' group by 1`)).rows; if (!pre.length) return;
        const o = pick(pre);
        await t.as(U.admin, `select app.refund_customer($1,$2,$3,current_date,'客户要退','f.jpg')`, [o.customer_id, t.acc.xof, Math.max(1, Math.floor(Number(o.u) * r()))]);
      },
      chgQty: async () => {
        const d = pick(deals); if (!d) return;
        const l = pick(await t.lines(d)); if (!l) return;
        await t.as(U.manager, `select app.change_line_qty($1,$2,'客户改数量')`, [l.id, Math.max(0, (l.qty_supply || 0) + Math.floor(r() * 10) - 5)]);
      },
      realloc: async () => {
        const a = pick((await t.db.query(`select a.receipt_id, a.deal_id, a.amount, r.customer_id from app.receipt_allocations a join app.receipts r on r.id = a.receipt_id`)).rows); if (!a) return;
        const to = pick((await t.db.query(`select deal_id from app.v_deal_due where customer_id=$1 and due > 0 and deal_id <> $2`, [a.customer_id, a.deal_id])).rows);
        await t.as(U.admin, `select app.reallocate_receipt($1,$2,$3,$4,'客户说付的是那一单')`, [a.receipt_id, a.deal_id, Math.max(1, Math.floor(Number(a.amount) * r())), to ? to.deal_id : null]);
      },
      inspect: async () => {
        const x = pick(rets); if (!x) return;
        for (const rl of (await t.db.query(`select * from app.return_lines where return_id=$1`, [x])).rows) {
          const left = rl.qty - rl.qty_good - rl.qty_scrap; if (left <= 0) continue;
          const good = Math.floor(left * r());
          await t.as(U.manager, `select app.inspect_return_line($1,$2,$3)`, [rl.id, good, r() < 0.5 ? left - good : 0]);
        }
      },
    };
    const menu = ['quote', 'advance', 'advance', 'advance', 'advance', 'advance', 'advance', 'advance', 'advance', 'advance', 'advance', 'advance', 'advance', 'advance', 'revert', 'cancel', 'voidShip', 'sign', 'pay', 'pay', 'payRmb', 'voidPay', 'ret', 'decideRet', 'inspect', 'verify', 'adjust', 'disc', 'writeoff', 'refund', 'chgQty', 'realloc'];
    await check(t, snap, '开始');
    for (let i = 0; i < 6; i++) await tryDo('quote', ops.quote);
    for (let i = 0; i < 300; i++) { const name = pick(menu); await tryDo(name, ops[name]); }
    if (process.env.FUZZ_STAT) console.log(seed, stat);
    assert.ok(ships.length > 3 && rcpts.length > 3, `种子 ${seed} 要真跑到出库和收款（出库 ${ships.length}、收款 ${rcpts.length}）`);
  }
});
