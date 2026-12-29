// 592 (12-07 Frank，照 591 的规矩把老功能补齐)：跨岗位 / 跨板块的事，「我的待办」、对应页面顶上、侧栏红块 / 🔔 三处用同一个来源，做完三处一起消。
// 这里是那个来源：一句查询数出每件事有几条（原来只在待办页里查），LINES 写明每件事归哪个侧栏入口、点了去哪一页、哪些岗位看得到。
// 新加一种「数得出来的待办」：查询里加一个数 → LINES 加一行，三处自动都有。
import React, { useEffect, useState } from 'react';
import { q, call } from '../db/client.js';
import * as Q from '../db/queries.js';
import { useApp, useData, Pill, useNarrowScreen } from './ui.jsx';
import { DealLink } from './Archives.jsx';
import { hasAny, roleSet } from '../lib/domain.js';
import { dt, dDate, today, friendlyError } from '../lib/format.js';
import { RouteIcon } from './Icons.jsx';
import { DebtRelTodo } from './DebtGate.jsx';
import { NewCustTodo } from './NewCustGate.jsx';

const L3 = ['admin', 'manager', 'sales_manager'];
// k = 查询里的名字；slot = 「⚙ 归谁」里的名字（中方改了归谁，这里跟着变）；hub = 侧栏哪个入口；to = 点了去哪页；sec = 待办里放哪一段
export const LINES = [
  // 0161：新客户两道关（等我批的 + 我提交了有结果的；函数里已经按人筛过）
  { k: 'nc_inq', slot: 'nc_inq', roles: ['admin', 'country_manager', 'manager', 'sales_manager', 'hotline', 'sales', 'recycler', 'recycle_manager'], hub: 'orders', to: 'inquiry', sec: 'red', own: true, text: (n) => `${n} 张询单等批 / 有结果（新客户定档）` },
  { k: 'nc_ship', slot: 'nc_ship', roles: ['admin', 'country_manager', 'manager', 'sales_manager', 'hotline', 'sales', 'finance', 'picker'], hub: 'orders', to: 'todo', sec: 'red', own: true, text: (n) => `${n} 张新客户首次出货等批 / 有结果` },
  { k: 'debt_rel', slot: 'debt_rel', roles: ['admin', 'manager', 'sales_manager', 'hotline', 'sales', 'finance'], hub: 'orders', to: 'todo', sec: 'red', own: true, text: (n) => `${n} 条放行申请 / 回复` },
  { k: 'returns', slot: 'returns', roles: ['admin', 'manager', 'sales_manager', 'hotline', 'finance'], hub: 'orders', to: 'orders', sec: 'red', text: (n) => `${n} 张退货没走完（对清 / 确认 / 检货 / 多付的钱 / 还货）` },
  { k: 'rc_bal', slot: 'cash', roles: ['admin', 'finance', 'manager', 'sales_manager', 'sales', 'hotline'], hub: 'receipts', to: 'receipts', sec: 'amber', own: true, text: (n) => `${n} 笔收款还没跟客户对余额（收完要客户确认，没确认 = 没办完）` },   // 653
  { k: 'review_due', slot: 'cash', roles: ['admin'], hub: 'report', to: 'report', sec: 'amber', own: true, text: () => '上个月的复盘还没写（月报里，不管达没达标都要写）' },   // 653
  { k: 'cash_gap', slot: 'cash', roles: ['admin', 'finance'], hub: 'receipts', to: 'cash', sec: 'red', own: true, text: (n) => `${n} 笔钱动了但没有流水（资金账户最上面，选个账户就补上）` },   // 0177
  { k: 'approvals', slot: 'approvals', roles: ['admin'], hub: 'orders', to: 'todo', sec: 'red', text: (n) => `${n} 张订单等中方批` },
  { k: 'guest_new', slot: 'guest', roles: ['hotline', 'manager', 'admin', 'sales_manager'], hub: 'orders', to: 'orders', sec: 'red', text: (n) => `${n} 张游客询价还没跟进` },
  { k: 'cash', slot: 'cash', roles: ['admin'], hub: 'receipts', to: 'cash', sec: 'red', text: (n) => `资金账户 ${n} 笔要处理（认领到账 / 确认交款 / 批支出）` },
  { k: 'notices', slot: 'paynotice', roles: ['hotline', 'finance'], hub: 'receipts', to: 'cash', sec: 'amber', text: (n) => `${n} 笔「客户说付了」还没对上到账` },
  // 650（Frank 12-23）：没付的钱不再一张单一条，只出一行、归应收；数的是客户
  { k: 'collect', slot: 'collect', roles: ['admin', 'finance'], hub: 'receipts', to: 'ar', sec: 'amber', own: true, text: (n) => `${n} 位客户该付没付，要催（应收与催账）` },
  { k: 'plan_over', slot: 'money', roles: ['admin'], hub: 'receipts', to: 'ar', sec: 'red', own: true, text: (n) => `${n} 笔：客户答应付款的日子过了，钱没收够` },
  { k: 'appeals', slot: 'money', roles: ['admin'], hub: 'orders', to: 'todo', sec: 'red', own: true, text: (n) => `${n} 条付款申诉：客户说已经付了，要核对` },
  { k: 'issues_n', slot: 'issues', roles: L3, hub: 'todo', to: 'todo', sec: 'red', own: true, text: (n) => `${n} 条员工上报的问题` },
  { k: 'addons_n', slot: 'addons', roles: ['admin', 'manager'], hub: 'orders', to: 'todo', sec: 'amber', own: true, text: (n) => `${n} 批追加的货没走完` },
  { k: 'wants_n', slot: 'wants', roles: ['hotline', 'manager'], hub: 'replenish', to: 'unmet', sec: 'amber', own: true, text: (n) => `${n} 条想要的货到了，打电话问还要吗` },
  { k: 'anomaly_n', slot: 'anomaly', roles: ['admin'], hub: 'orders', to: 'todo', sec: 'red', own: true, text: (n) => `${n} 张异常的单` },
  { k: 'dir_late', slot: 'dir_late', roles: ['admin'], hub: 'todo', to: 'todo', sec: 'red', own: true, text: (n) => `${n} 条指令要你管（超时 / 没点收到 / 说好的日子到了）` },
  { k: 'open_items', slot: 'open_items', roles: ['admin', 'finance'], hub: 'receipts', to: 'ar', sec: 'red', own: true, text: (n) => `${n} 件事没了结（签收 / 差异 / 收款 / 多付）· 在「应收与催账 → 没了结的事」` },
  { k: 'pw_changed', slot: 'pw', roles: ['admin'], hub: 'customers', to: 'customers', sec: 'red', text: (n) => `${n} 个客户改了下单密码，确认是不是本人` },
  { k: 'follow', slot: 'follow', roles: ['hotline', 'sales', 'manager'], hub: 'hotline', to: 'hotline', sec: 'amber', text: (n) => `今天要回访 ${n} 位客户` },
  { k: 'fob_plan', slot: 'fob_plan', roles: ['admin', 'finance', 'country_manager'], hub: 'fob', to: 'fob', sec: 'red', text: (n) => `${n} 个 FOB 到了回款计划的日子还没收够` },   // 0176
  { k: 'fob_release', slot: 'fob_release', roles: ['admin'], hub: 'fob', to: 'fob', sec: 'red', text: (n) => `${n} 个 FOB 已到货，等决定放货` },
  { k: 'fob_price', slot: 'fob_price', roles: ['admin'], hub: 'fob', to: 'fob', sec: 'amber', text: (n) => `${n} 个 FOB 申请等定价` },
  { k: 'pr_new', slot: 'pr', roles: ['manager', 'finance'], hub: 'replenish', to: 'purchase', sec: 'amber', text: (n) => `${n} 张采购 / 物资申请还没下单` },
  { k: 'pr_eta', slot: 'pr', roles: ['manager', 'finance'], hub: 'replenish', to: 'purchase', sec: 'amber', text: (n) => `${n} 张采购 / 物资申请 5 天内到或已过期` },
  { k: 'cn_offer', slot: 'cn_offer', roles: ['cn_business'], hub: 'replenish', to: 'purchase', sec: 'amber', text: (n) => `${n} 张备货申请等你回复（能给多少 / 单价 / 哪天发）` },
  { k: 'po_eta', slot: 'po_eta', roles: ['manager', 'cn_support'], hub: 'replenish', to: 'po', sec: 'amber', text: (n) => `${n} 张采购单快到港 / 已过预计到港，还没收完` },
  { k: 'cn_unpaid', slot: 'cn_pay', roles: ['cn_finance'], hub: 'cnfin', to: 'cnfin', sec: 'amber', text: (n) => `${n} 张采购单货款还没付清` },
  { k: 'decide_n', slot: 'decide', roles: ['admin'], hub: 'rules', to: 'decisions', sec: 'amber', text: (n) => `${n} 件事等你批（审批）` },
  { k: 'kd', slot: 'kd', roles: ['finance'], hub: 'kingdee', to: 'kingdee', sec: 'amber', text: (n) => `还没录金蝶 ${n} 张` },
  { k: 'kd_recon', slot: 'kd_recon', roles: ['finance'], hub: 'kingdee', to: 'kingdee', sec: 'amber', text: (n) => `对账查出金蝶要改 ${n} 条（金蝶同步 → 飞书 / 金蝶对账；改完把结论换成「已调平」）` },
  { k: 'grn_cost', slot: 'po_eta', roles: ['admin'], hub: 'replenish', to: 'po', sec: 'amber', text: (n) => `${n} 张入库单还没确认成本（采购单 → 采购入库单 →「确认成本」：填汇率和运费）` },
  { k: 'grn_ready', slot: 'kd', roles: ['finance'], hub: 'kingdee', to: 'kingdee', sec: 'amber', text: (n) => `${n} 张收货单要录金蝶采购入库` },
  // 609：打卡申诉等中方批（侧栏「打卡」红块 + 待办 + 打卡页顶上，同一个数）
  // 621：询单没人跟进（同询单页 / 待办里那一块，app.inq_stale，按账号收窄）
  { k: 'inq_stale', slot: 'inquiry', roles: ['admin', 'country_manager', 'manager', 'sales_manager', 'hotline', 'sales'], hub: 'orders', to: 'inquiry', sec: 'red', own: true, text: (n) => `${n} 张询单没人跟进（超时没联系 / 联系了没下推）` },
  // 622：通用性导入后对不上的屏，等中方点（编码甄别 → 通用性）
  { k: 'compat_pending', slot: 'compat_pending', roles: ['admin'], hub: 'pricing', to: 'codes', sec: 'green', text: (n) => `${n} 组通用机型等你确认写进哪个屏（编码甄别 → 通用性）` },
  { k: 'att_appeal', slot: 'att_appeal', roles: ['admin'], hub: 'attendance', to: 'attendance', sec: 'amber', text: (n) => `${n} 条打卡申诉等你批（打卡 → 申诉）` },
  // 647：到货（函数里已经按人分好：提货人 / 收货人 / 中方·财务 / 中方·仓库主管）
  { k: 'arr_pick', slot: 'arr_pick', roles: ['admin', 'manager', 'sales_manager', 'picker', 'finance', 'country_manager', 'sales', 'hotline'], hub: 'replenish', to: 'arrivals', sec: 'red', own: true, text: (n) => `${n} 张提货任务：去物流公司提货，装好车下推送货单` },
  { k: 'arr_recv', slot: 'arr_recv', roles: ['admin', 'manager', 'picker', 'sales_manager'], hub: 'replenish', to: 'arrivals', sec: 'red', own: true, text: (n) => `${n} 车货在路上：到了每批点箱数、拍照、写放哪` },
  { k: 'arr_pay', slot: 'arr_pay', roles: ['admin', 'finance'], hub: 'replenish', to: 'arrivals', sec: 'red', own: true, text: (n) => `${n} 张到货单收完货了，等付运费` },
  { k: 'arr_diff', slot: 'arr_diff', roles: ['admin', 'manager'], hub: 'replenish', to: 'arrivals', sec: 'red', own: true, text: (n) => `${n} 批到货箱数对不上（装车的和收到的不一样）` },
  { k: 'arr_stock', slot: 'arr_stock', roles: ['admin', 'manager'], hub: 'replenish', to: 'arrivals', sec: 'amber', own: true, text: (n) => `${n} 张到货单运费付完了，等录箱单 · 入库` },
  { k: 'kd_audit', slot: 'kd_audit', roles: ['manager', 'finance'], hub: 'kingdee', to: 'kingdee', sec: 'green', text: (n) => `${n} 张金蝶单已提交，等审核` },
];

const COUNTS = `select
  (select count(*) from app.customers c where c.org_id = $1 and exists (select 1 from app.hotline_calls h where h.customer_id = c.id and h.next_follow_on <= current_date
     and h.at = (select max(at) from app.hotline_calls where customer_id = c.id and line = h.line))) as follow,
  (select count(*) from app.cash_moves m where m.org_id = $1 and m.status in ('unclaimed','pending','unexplained')) as cash,
  (select count(*) from app.payment_notices n where n.org_id = $1 and n.status = 'open') as notices,
  (select count(*) from app.v_fob f where f.org_id = $1 and f.status = 'applied' and f.unpriced > 0) as fob_price,
  (select count(*) from app.v_fob f where f.org_id = $1 and f.status = 'arrived') as fob_release,
  (select count(*) from app.kingdee_outbox k where k.org_id = $1 and k.status = 'ready') as kd_ready,
  (select count(*) from app.kingdee_outbox k where k.org_id = $1 and k.status = 'submitted') as kd_audit,
  (select count(*) from app.attendance_appeals ap where ap.org_id = $1 and ap.status = 'pending') as att_appeal,
  (select count(*) from app.compat_pending cp where cp.org_id = $1 and cp.status = 'open') as compat_pending,
  (select count(*) from app.inq_stale($1)) as inq_stale,
  (select count(*) from app.deals d where d.org_id = $1 and d.approval = 'pending' and d.status = 'quoted') as approvals,
  (select count(*) from app.purchase_requests r where r.org_id = $1 and r.status in ('ordered','shipped') and r.eta is not null and r.eta <= current_date + 5) as pr_eta,
  (select count(*) from app.purchase_requests r where r.org_id = $1 and r.status = 'submitted') as pr_new,
  (select count(*) from app.purchase_orders po where po.org_id = $1 and po.status = 'open' and po.eta is not null
     and po.eta <= current_date + coalesce((select nullif(value->>'remind_days', '')::int from app.org_settings where org_id = $1 and key = 'po_rules'), 7)
     and exists (select 1 from app.po_lines l where l.po_id = po.id and l.qty_received + l.closed_qty < l.qty)) as po_eta,
  (select count(*) from app.purchase_requests r where r.org_id = $1 and r.status in ('submitted','draft') and r.offered_at is null and r.kind <> 'supplies') as cn_offer,
  (select count(*) from app.v_po_ledger g where g.org_id = $1 and g.goods_cny > g.paid_cny + 0.5) as cn_unpaid,
  (select count(*) from app.po_receipts g where g.org_id = $1 and g.kd_status = 'ready') as grn_ready,
  (select count(*) from app.account_events e join app.customer_accounts a on a.id = e.account_id where a.org_id = $1 and e.kind = 'pw_changed' and e.acked_at is null) as pw_changed,
  (select count(*) from app.deals d where d.org_id = $1 and d.source = 'guest' and d.status = 'quoted') as guest_new,
  (select count(*) from app.payment_appeals pa where pa.org_id = $1 and pa.status = 'open') as appeals,
  (select count(*) from app.v_open_addons ao where ao.org_id = $1) as addons_n,
  (select count(*) from app.v_open_wants vw where vw.org_id = $1 and vw.avail > 0 and vw.status <> 'yes') as wants_n,
  (select count(*) from app.directives dv where dv.org_id = $1 and not dv.is_template and dv.parent_id is null and dv.status = 'done') as dir_done,
  (select count(*) from app.directives dv where dv.org_id = $1 and not dv.is_template and dv.parent_id is null and dv.status in ('sent', 'acked') and ((dv.promise_on is not null and dv.promise_on <= current_date)
     or (dv.promise_on is null and ((dv.status = 'sent' and dv.created_at < now() - interval '4 hours') or dv.due_at < now() or (dv.due_at is null and dv.due_on < current_date))))) as dir_late,
  (select count(*) from app.decisions x where x.org_id = $1 and x.status = 'pending' and x.mode = 'approve' and app.decision_can_decide(x)) as decide_n`;

// 同一刻（同一个 tick）不管几处在用，只查一遍
let memo = { key: '', p: null };
const one = (sql, org) => q(sql, [org]).then((r) => r[0] || {}).catch(() => ({}));
function load(org, role, tick) {
  const key = org + '|' + role + '|' + tick;
  if (memo.key !== key) {
    memo = { key, p: Promise.all([
      one(COUNTS, org),
      one(`select count(*)::int as kd from app.v_kingdee_all where org_id = $1 and state = 'todo'`, org),
      one(`select count(*)::int as kd_recon from app.recon_marks where org_id = $1 and verdict like '金蝶要改%'`, org),
      one(`select count(*)::int as returns from app.v_open_returns where org_id = $1`, org),
      !hasAny(role, ['admin', 'finance']) ? Promise.resolve({}) : call(role, `select count(*)::int as cash_gap from app.cash_gaps($1) g`, [org]).then((r) => r[0] || {}).catch(() => ({})),
      // 没了结的事只有中方 / 财务 / 销售这几类岗位查得到；别的岗位不发这句（服务器会拒）
      !hasAny(role, ['admin', 'finance']) ? Promise.resolve({}) : call(role, `select (count(*) filter (where x.kind not like 'return%' and x.kind not in ('no_statement', 'cash_overdue')))::int as open_items, (count(distinct x.customer_id) filter (where x.kind = 'cash_overdue'))::int as collect from app.ar_open_items($1) x`, [org]).then((r) => r[0] || {}).catch(() => ({})),
      one(`select value from app.org_settings where org_id = $1 and key = 'todo_route'`, org),
      role !== 'admin' ? Promise.resolve({}) : Promise.all([call(role, `select count(*)::int as plan_over from app.overdue_payment_plans($1)`, [org]).catch(() => []), call(role, `select count(*)::int as anomaly_n from app.anomaly_list($1, true)`, [org]).catch(() => [])]).then(([a, b]) => ({ ...a[0], ...b[0] })),   // 650
      call(role, `select (select count(*) from app.receipt_bal_todo($1))::int as rc_bal, app.month_review_due($1) as review_due`, [org]).then((r) => r[0] || {}).catch(() => ({})),   // 653
      call(role, `select count(*)::int as debt_rel from app.debt_release_notes($1)`, [org]).then((r) => r[0] || {}).catch(() => ({})),   // 593 放行申请 / 回复 / 人民币在路上太久
      role !== 'admin' ? Promise.resolve({}) : call(role, `select app.grn_cost_todo($1) as grn_cost`, [org]).then((r) => r[0] || {}).catch(() => ({})),   // 594 入库单还没确认成本
      call(role, `select (count(*) filter (where kind = 'pick'))::int as arr_pick, (count(*) filter (where kind = 'recv'))::int as arr_recv, (count(*) filter (where kind = 'pay'))::int as arr_pay,
        (count(*) filter (where kind = 'diff'))::int as arr_diff, (count(*) filter (where kind = 'stock'))::int as arr_stock from app.arrival_todo($1)`, [org]).then((r) => r[0] || {}).catch(() => ({})),   // 647 到货
      !hasAny(role, ['admin', 'finance', 'country_manager']) ? Promise.resolve({}) : call(role, `select count(distinct project_id)::int as fob_plan from app.fob_plan_due($1)`, [org]).then((r) => r[0] || {}).catch(() => ({})),   // 0176 回款计划到期
      call(role, `select (count(*) filter (where kind like 'inq%'))::int as nc_inq, (count(*) filter (where kind like 'ship%'))::int as nc_ship from app.newcust_notes($1)`, [org]).then((r) => r[0] || {}).catch(() => ({})),   // 0161
      call(role, `select json_object_agg(k, n) as seen from app.todo_seen where org_id = $1 and user_id = app.uid() and on_date = current_date`, [org]).then((r) => ({ seen: r[0]?.seen || {} })).catch(() => ({})),   // 651 今天看过了的
    ]).then((all) => { const { value, ...n } = Object.assign({}, ...all); return { n, route: value || {} }; }) };   // 650：按名字合，不按位置数（649 加了一项，位置错了一格：没了结的事 / 新客户 / ⚙ 归谁 丢了一天）
  }
  return memo.p;
}

// → { raw: 每件事几条, list: 这个岗位看得到、且有事的行, byHub: 侧栏入口 → { n, tip }, total }
export function useModTodo() {
  const { org, role, tick } = useApp();
  const { data } = useData(() => (org ? load(org, role, tick) : Promise.resolve(null)), [org, role, tick]);
  const raw = data?.n || {}; const route = data?.route || {};
  const mine = (l) => (route[l.slot] || l.roles).some((r) => roleSet(role).includes(r));
  const list = LINES.map((l) => ({ ...l, n: Number(raw[l.k] || 0) })).filter((l) => l.n > 0 && mine(l)).map((l) => ({ ...l, label: l.text(l.n), seen: raw.seen?.[l.k] != null && l.n <= Number(raw.seen[l.k]) }));   // seen = 今天点过「先到这」，数没变多就不再占待办；对应页面照样红
  const byHub = {}; const byPage = {};
  for (const l of list) { const h = byHub[l.hub] || (byHub[l.hub] = { n: 0, tip: [] }); h.n += l.n; h.tip.push(l.label); const pg = l.to === 'todo' ? l.hub : l.to; byPage[pg] = (byPage[pg] || 0) + l.n; }
  // things = 几件事（一类算一件）；同一类在待办里只占一行，红块上的数字用它，不再把每张单都加进去
  return { raw, list, byHub, byPage, things: list.filter((l) => !l.seen).length, total: list.reduce((a, l) => a + l.n, 0), ready: !!data };
}

// 退货没走完：一张一行（待办和订单总览顶上用的是这同一份）
export function OpenReturns() {
  const { org, role, tick } = useApp();
  const { data } = useData(() => q(Q.openReturns, [org]), [org, tick]);
  if (!data?.length || !hasAny(role, ['admin', 'manager', 'sales_manager', 'hotline', 'finance'])) return null;
  const P = { decide: ['退货等中方确认', 'amber'], inspect: ['退货待检验（好货 / 坏货）', 'amber'], reconcile: ['退货待和客户对账', 'blue'], settle: ['客户多付了：抵货款还是退钱', 'amber'], giveback: ['没认，货要还给客户', 'amber'] };
  // 0113: 当天 = 收到退货那天 (原则上不认的 = 中方认的那天); 中方确认拖过一天也红
  const base = (r) => (r.exc ? r.decided_at : r.requested_at);
  return data.map((r) => (
    <div key={r.id} className="row between todo-row" style={{ cursor: 'default' }}>
      <div className="stack" style={{ gap: 3, minWidth: 0 }}>
        <div><span className="pill red">↩ 退货没走完</span> <b style={{ fontSize: 15 }}>{r.customer_name}</b></div>
        <div className="small muted"><DealLink id={r.deal_id} no={r.rt_no} /> · 原单 {r.biz_no} · 收货 {r.received_at ? dt(r.received_at) : dt(r.requested_at)}</div>
      </div>
      {r.pending === 'reconcile' && base(r) ? (dDate(base(r)) < today() ? <Pill tone="red">超过当天没对账 · 这位客户出不了货</Pill> : <Pill tone="amber">今天要跟客户对清（要凭证）</Pill>)
        : r.pending === 'decide' ? (dDate(r.reconciled_at || r.requested_at) < today() ? <Pill tone="red">{r.exc && !r.reconciled_at ? '原则上不认 · 等中方定，已过一天' : '客户已认 · 等中方确认，已过一天'}</Pill> : <Pill tone="amber">{r.exc && !r.reconciled_at ? '原则上不认 · 等中方定' : '客户已认 · 等中方确认'}</Pill>)
        : <Pill tone={P[r.pending]?.[1] || 'gray'}>{P[r.pending]?.[0] || r.pending}</Pill>}
    </div>));
}

const TONE = { red: 'red', amber: 'amber', green: 'green' };
// 待办里的一行 / 页面顶上的一行：同一个样子
export function ModLine({ l, go, here, tag, ico }) {
  return (
    <div className={`row between todo-row ${ico ? 'td-line' : ''}`} onClick={here ? undefined : () => { if (l.k === 'open_items' || l.k === 'collect') { try { sessionStorage.setItem('la9s.ar.tab', l.k === 'collect' ? 'dun' : 'open'); } catch { /* 存不了就算了 */ } } if (l.k === 'compat_pending') { try { sessionStorage.setItem('la9s.codes.page', 'compat'); } catch { /* 存不了就算了 */ } } go(l.to); }} style={here ? { cursor: 'default' } : undefined}>
      {ico && <span className="td-ico"><RouteIcon route={l.hub} size={20} /></span>}
      <div>{tag && <><span className={`pill ${TONE[l.sec]}`}>{l.sec === 'red' ? '要处理' : l.sec === 'amber' ? '进行中' : '留意'}</span> </>}<b>{l.label}</b></div>
      {!here && <span className="muted">{ico ? <><span className="hide-m">去处理 </span>›</> : '›'}</span>}
    </div>);
}

// 651（12-23 Frank：从落地的页面能回待办、把这条消息了结掉）：从待办点过来的，页面顶上多一条
export const markFrom = (l) => { try { sessionStorage.setItem('la9s.fromtodo', JSON.stringify(l)); } catch { /* 存不了就没有这一条 */ } };
export function FromTodo({ page, go }) {
  const { org, role, toast, refresh } = useApp(); const { raw, ready } = useModTodo();
  let f = null; try { f = JSON.parse(sessionStorage.getItem('la9s.fromtodo') || 'null'); } catch { /* ignore */ }
  useEffect(() => { if (['todo', 'dashboard'].includes(page)) { try { sessionStorage.removeItem('la9s.fromtodo'); } catch { /* ignore */ } } }, [page]);
  if (!f || f.to !== page) return null;
  const left = f.k ? Number(raw[f.k] || 0) : null; const ok = ready && f.k && !left;
  const later = async () => { try { await call(role, `select app.todo_seen_set($1,$2,$3)`, [org, f.k, left]); toast('今天先到这：已从待办拿掉；明天还没办完会自己回来，数变多了也会回来'); refresh(); go('todo'); } catch (e) { toast(friendlyError(e), 'err'); } };
  return <div className={`fromtodo ${ok ? 'ok' : ''}`}><span className="grow">{ok ? '✓ 这件办完了：' : '从待办过来：'}<b>{f.label}</b></span>
    {f.k && !ok && left > 0 && <button type="button" className="btn sm" onClick={later} title="没办完，但今天不用再提醒我">今天先到这</button>}<button type="button" className="btn sm primary" onClick={() => go('todo')}>← 回待办</button></div>;
}

// 12-22 手机：提醒收成一行（几件事 + 第一件是什么），点了才展开 —— 以前占掉小半个屏幕，清单被挤到下面
export function XMod({ n, title, children }) {
  const narrow = useNarrowScreen(); const [open, setOpen] = useState(false);
  if (!narrow) return <div className="xmod">{children}</div>;
  return <div className={`xmod xmod-m ${open ? 'open' : ''}`}><button type="button" className="xmod-h" onClick={() => setOpen(!open)} aria-expanded={open}><span className="pill red">{n} 件</span><span className="xmod-t">{title}</span><span className="muted">{open ? '⌃' : '⌄'}</span></button>{open && children}</div>;
}
// 页面顶上那一块：这个侧栏入口下面有事才出现（没事 .xmod:empty 自动不占地方）
export function ModTodo({ hub, page, go }) {
  const { list } = useModTodo();
  // 651（12-23 Frank）：一个页面只说自己的事 —— 总览上不放待办；同一入口下别的页签的事看页签上的红数字，不在这里重复
  const rows = page === 'dashboard' ? [] : list.filter((l) => l.hub === hub && (l.to === 'todo' ? l.hub : l.to) === page && !(page === 'decisions' && l.k === 'decide_n'));   // 审批页自己就是那张清单，不重复
  if (!rows.length) return null;
  return (
    <XMod n={rows.reduce((a, l) => a + (Number(l.n) || 1), 0)} title={rows.map((l) => l.label).join('；')}>
      {rows.map((l) => (l.k === 'returns' ? <OpenReturns key={l.k} /> : l.k === 'debt_rel' ? <DebtRelTodo key={l.k} go={go} />
        : l.k === 'nc_inq' ? <NewCustTodo key={l.k} kinds={['inq_push', 'inq_back']} /> : l.k === 'nc_ship' ? <NewCustTodo key={l.k} kinds={['ship_ask', 'ship_back']} />
        : <ModLine key={l.k} l={l} go={go} here={l.to === page && !['open_items', 'collect'].includes(l.k)} tag />))}
    </XMod>);
}

// App 里数侧栏红块 / 🔔 用（App 自己在 Provider 外面，用不了 useApp）
export function ModCount({ onN }) {
  const { byHub, total, things } = useModTodo();
  const sig = JSON.stringify(byHub) + total + '|' + things;
  useEffect(() => { onN({ byHub, total, things }); }, [sig]);   // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
