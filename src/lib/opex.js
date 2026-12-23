// 全部开支（净利 = 毛利 − 全部开支）——经营总览和月报共用这一份，口径只在这里定一次（深检 11-30：以前两页各写一套）。
// 647：到货单付的运费（ref = arrival:…）进货的成本 / 替 FOB 客户垫的，不算开支（不然和毛利里的到岸成本重复）。
// 算什么：资金流水里记的所有支出（含等审批的；退给客户的钱不算；收款手续费已经在毛利里扣过不重复算）+ 没说明的银行出账
//        + 工资（有工资表用工资表「实发 + 社保」，没有就按在职员工月薪 + 补贴估）+ 库存盘亏 / 报废（按成本）+ 回款手续费 / 汇率差。
// 工资一律按天折到所选时间段（选一周就只算一周的工资，不是整月）。
import { q } from '../db/client.js';

const N = (v) => Number(v || 0);

export const STOCK_LOSS_SQL = `select m.at::date::text as d, case when w.kind = 'scrap' then 'scrap' else 'shrink' end as k,
    sum((case when w.kind = 'scrap' then m.qty else -m.qty end) * coalesce(app.landed_cost_at(pc.rmb_cost, p.freight_xof, ps.rmb_per_xof, ps.round_to), 0)) as v,
    sum(case when w.kind = 'scrap' then m.qty else -m.qty end) as n
  from app.stock_moves m join app.stock_items si on si.id = m.stock_item_id join app.warehouses w on w.id = si.warehouse_id
  join app.products p on p.id = si.product_id left join app.v_cost_products pc on pc.product_id = p.id left join app.price_settings ps on ps.org_id = w.org_id
  where w.org_id = $1 and m.at >= $2::date and m.at < ($3::date + 1)
    and ((m.reason = 'adjust' and w.kind in ('local', 'fob')) or (w.kind = 'scrap' and m.qty > 0))
  group by 1, 2`;
export const REMIT_COST_SQL = `select r.on_date::text as d,
    sum(r.fee_declared * r.rate) as fee, sum(greatest(coalesce(r.short, 0), 0) * r.rate) as short, sum(greatest(coalesce(r.fx_cost, 0), 0) * r.rate) as fx
  from app.v_remittances r where r.org_id = $1 and r.status <> 'void' and r.on_date between $2::date and $3::date group by 1`;
export const REMIT_LINES = (r) => [['回款手续费（含少到的钱）', N(r.fee) + N(r.short)], ['回款汇率差（比当天参考价多付）', N(r.fx)]];
const MOVES_SQL = `select m.on_date::text as d, case when m.kind = 'bank_out' then '没说明的流水出账（先按开支算）' else coalesce(m.category, '没选科目') end as category, a.currency, m.amount
    from app.cash_moves m join app.cash_accounts a on a.id = m.account_id
    where m.org_id = $1 and m.on_date >= $2::date and m.on_date <= $3::date and m.receipt_id is null
      and ((m.kind = 'expense' and m.status in ('approved', 'confirmed', 'pending') and coalesce(m.category, '') not like '%退款%' and coalesce(m.flow_class, '') not in ('员工借款', '代垫运费') and coalesce(m.ref, '') not like 'arrival:%' and coalesce(m.ref, '') not like '%payroll:%') or (m.kind = 'bank_out' and m.status = 'unexplained'))`;
const PAY_SQL = `select p.month::text as mon, coalesce(sum(coalesce(p.net, 0) + coalesce(p.cnps, 0)), 0) as v, count(*) as n
    from app.payroll p where p.org_id = $1 and p.month >= date_trunc('month', $2::date)::date and p.month <= $3::date group by 1`;
const STAFF_SQL = `select coalesce(sum(coalesce(v.base_salary, 0) + coalesce(v.allowance, 0)), 0) as v, count(*) as n from app.employees e join app.v_pay_employees v on v.employee_id = e.id where e.org_id = $1 and coalesce(e.active, true)`;   // 0115：工资列走专用入口

// 一次把 [a, b] 这段时间算开支要的原始数都取回来
export async function loadOpex(org, a, b) {
  const safe = (p) => p.catch(() => []);
  const [mv, pay, staff, loss, remit, ps] = await Promise.all([
    safe(q(MOVES_SQL, [org, a, b])), safe(q(PAY_SQL, [org, a, b])), safe(q(STAFF_SQL, [org])),
    safe(q(STOCK_LOSS_SQL, [org, a, b])), safe(q(REMIT_COST_SQL, [org, a, b])), safe(q(`select rmb_per_xof, xof_per_usd from app.price_settings where org_id = $1`, [org]))]);
  return { mv, pay, staff: staff[0], loss, remit, ps: ps[0] };
}

const day = (s) => new Date(`${s}T00:00:00Z`);
const iso = (d) => d.toISOString().slice(0, 10);
// [a, b] 落在 mon 这个月里的天数占这个月的几分之几
export function monthShare(mon, a, b) {
  const m0 = day(`${mon.slice(0, 7)}-01`); const m1 = new Date(Date.UTC(m0.getUTCFullYear(), m0.getUTCMonth() + 1, 0));
  const x = a > iso(m0) ? day(a) : m0; const y = b < iso(m1) ? day(b) : m1;
  if (y < x) return 0;
  return (Math.round((y - x) / 864e5) + 1) / m1.getUTCDate();
}
// 一个月的工资按天折算到 [a, b]（跨月逐月算）
export function estPay(monthly, a, b) {
  let t = 0; const d = day(a); const e = day(b);
  while (d <= e) { const dim = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); t += monthly / dim; d.setUTCDate(d.getUTCDate() + 1); }
  return Math.round(t);
}

export const toXof = (amt, cur, p) => (cur === 'XOF' ? amt : cur === 'CNY' ? (N(p?.rmb_per_xof) ? amt / N(p.rmb_per_xof) : 0) : amt * (N(p?.xof_per_usd) || 600));
const isPayCat = (k) => /工资|薪|salaire|CNPS|社保/i.test(k);

// 开支清单（金额都是 XOF；要换别的币种传 conv）。estTo：估算工资只估到哪天（月报看当月时 = 今天）
export function opexList(D, a, b, { conv = (x) => x, estTo = b, xof = (amt, cur) => toXof(amt, cur, D?.ps) } = {}) {
  const by = {}; const add = (nm, v, n = 1) => { if (!v) return; const x = by[nm] || (by[nm] = { id: nm, name: nm, v: 0, n: 0 }); x.v += conv(v); x.n += n; };
  for (const e of D?.remit || []) { if (e.d < a || e.d > b) continue; for (const [nm, v] of REMIT_LINES(e)) add(nm, v); }
  for (const e of D?.loss || []) { if (e.d < a || e.d > b) continue; add(e.k === 'scrap' ? '报废的货（按成本）' : '库存盘亏 / 盘盈（按成本）', N(e.v), N(e.n)); }
  for (const e of D?.mv || []) { if (e.d < a || e.d > b) continue; add(e.category, xof(N(e.amount), e.currency)); }
  const pm = (D?.pay || []).filter((x) => N(x.n) > 0 && monthShare(x.mon, a, b) > 0);
  let list = Object.values(by).sort((x, y) => y.v - x.v);
  if (pm.length) {
    const pv = conv(pm.reduce((t, x) => t + N(x.v) * monthShare(x.mon, a, b), 0));
    list = [{ id: '__pay', name: `工资（工资表 ${pm.length} 个月，实发 + 社保）`, v: pv, n: pm.reduce((t, x) => t + N(x.n), 0) }, ...list.filter((e) => !isPayCat(e.name))];
  } else if (!list.some((e) => isPayCat(e.name)) && N(D?.staff?.v) > 0) {
    const est = estPay(N(D.staff.v), a, estTo < b ? estTo : b);
    if (est > 0) list = [{ id: '__payest', name: `工资（估算：${D.staff.n} 人月薪 + 补贴，还没建工资表）`, v: conv(est), n: N(D.staff.n), est: true }, ...list];
  }
  return { list, T: list.reduce((t, e) => t + e.v, 0), hasPay: pm.length > 0, est: list.some((e) => e.est) };
}
