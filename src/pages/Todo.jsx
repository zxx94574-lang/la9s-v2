import { PurchaseTodo } from './Po.jsx';
import { PushNudge } from '../components/Push.jsx';
import { FobTodo } from '../components/FobPort.jsx';
import { CreditTodo } from '../components/CreditReview.jsx';
import { CountTodo } from './Count.jsx';
import { useModTodo, ModLine, OpenReturns } from '../components/ModTodo.jsx';
import { DebtRelTodo } from '../components/DebtGate.jsx';
import { NewCustTodo } from '../components/NewCustGate.jsx';
import { LongLeaveTodo } from '../components/LongLeave.jsx';
import ApprovalInbox, { ReceiptDigest } from '../components/ApprovalInbox.jsx';
import { DealLink, CustLink, EmpLink } from '../components/Archives.jsx';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useBackClose } from '../lib/backStack.js';
import { RouteIcon } from '../components/Icons.jsx';
import { hubOf } from '../components/Nav.jsx';
import { markFrom } from '../components/ModTodo.jsx';
import { q, call } from '../db/client.js';
import * as Q from '../db/queries.js';
import { useApp, useData, useNarrowScreen, TierPill, Pill, Info, Modal, MultiChoice, Assumed } from '../components/ui.jsx';
import { IssueList } from '../components/IssueReport.jsx';
import TierCheck, { useTierCheck } from '../components/TierCheck.jsx';
import DirectiveBoard from '../components/Directives.jsx';
import { STATUS, ROLES, hasAny, roleSet } from '../lib/domain.js';
import { money, dt, dDate, today, friendlyError } from '../lib/format.js';

// who acts next on a deal in this status
const NEXT = {
  quoted: { roles: ['hotline', 'manager'], what: '联系客户确认，确认后下推找货' },
  hotline_ok: { roles: ['manager', 'hotline'], what: '客户已确认，下推找货（预占库存）' },
  picking: { roles: ['picker', 'manager', 'sales'], what: '主管先派人；被派的人按找货单逐行打勾（只集中放一堆，不打包），拍照提交，销售订单自动生成' },
  picked: { roles: ['manager'], what: '生成销售订单（定价）' },
  ordered: { roles: ['hotline'], what: '把销售订单发客户，确认后点「客户确认」' },
  confirmed: { roles: ['manager'], what: '复检抽检 + 打包，上传打包照片' },
  reviewed: { roles: ['manager'], what: '安排发货，填出库信息和凭证' },
  partial: { roles: ['manager'], what: '剩余部分待出库' },
};
export function shipAlert(d) {
  if (!d.planned_ship_date || !['confirmed', 'reviewed', 'partial'].includes(d.status)) return null;
  const p = dDate(d.planned_ship_date), t = today();
  return p < t ? { tone: 'red', text: `约定 ${p} 发货，已过期未出库` } : p === t ? { tone: 'amber', text: '今天该出库' } : { tone: 'gray', text: `约定 ${p} 发货` };
}
import { HoldsCard, VolumeShift } from '../components/Batch2.jsx';
import { MoneyUrgent, ChangeNotices } from '../components/Batch3.jsx';
import { DirectHeld } from '../components/Direct.jsx';
import { WantsTodo } from '../components/Wants.jsx';
import { InquiryTodo } from './Inquiry.jsx';
import { AddonTodo } from '../components/Addons.jsx';
import { AnomalyHub } from '../components/Anomalies.jsx';
import PublicHeld from '../components/PublicHeld.jsx';
import { RemitTodo } from '../components/Remit.jsx';
import { PlanTodo, TaskBoard } from '../components/Tasks.jsx';
export function nextAction(d, role) {
  // 251: 新客户档位没定 → 这张报价是草稿; 申请了就卡在中方
  if (d.status === 'quoted' && d.tier_pending) return d.tier_requested_at ? { roles: ['admin'], what: '给这个新客户定档位（员工已申请，报价等着发给客户）' } : { roles: ['hotline', 'manager', 'sales', 'sales_manager'], what: '草稿：客户档位没定，点进去「申请定级」，中方定了再发给客户' };
  if (Number(d.appeal_n || 0) > 0) return { roles: ['admin'], what: '付款申诉：客户说已经付了，核对到了就放行这张单（收款问题最优先）' };
  if (Number(d.price_req_n || 0) > 0) return { roles: ['admin'], what: `有 ${d.price_req_n} 行改价等你批（批 / 不批都要写备注），批完才能发销售单` };
  if (quoteLate(d)) return { roles: ['hotline', 'manager', 'sales_manager', 'admin'], what: lateSay(Math.round((Date.now() - new Date(d.created_at).getTime()) / 6e4)) };
  if (Number(d.frozen_n || 0) > 0 && !['shipped', 'cancelled'].includes(d.status)) return { roles: ['admin', 'manager'], what: `这单有 ${d.frozen_n} 个型号被暂停出库（问题库存），解冻前不能发` };
  if (d.status === 'ordered' && d.so_sent_at && Date.now() - new Date(d.so_sent_at).getTime() > 864e5) return { roles: ['hotline', 'manager', 'admin'], what: `销售单发出超过 1 天客户没回：必须联系上，要 / 不要都要有结果（不要就作废并写原因）` };
  // 236: 约定发货日没到 → 先放暂存位置, 不复检
  if (d.status === 'confirmed' && d.planned_ship_date && dDate(d.planned_ship_date) > today()) {
    return d.staged_at ? { roles: ['manager'], what: `等待发货 · 约 ${dDate(d.planned_ship_date)} · 货放在：${d.staged_note || '（没写）'}，到那天再复检打包` } : { roles: ['manager', 'picker'], what: `约 ${dDate(d.planned_ship_date)} 发货：先把货放到暂存位置（不打包），拍照` };
  }
  if (d.status === 'shipped' && Number(d.unsigned_n || 0) > 0) return { roles: ['hotline', 'manager'], what: `联系客户确认收货，${d.unsigned_n} 批待签收（传签收凭证）` };
  if (Number(d.freight_due_n || 0) > 0 && hasAny(role, ['finance', 'admin'])) return { roles: ['finance', 'admin'], what: `付 Yango 运费（${d.freight_due_n} 批，司机在等）：付完传支付截图，自动记流水` };
  if (d.status === 'shipped' && Number(d.open_disc_n || 0) > 0) return { roles: ['admin'], what: '客户反馈收货有差异（少了 / 发错）：查清是谁的问题、货在哪，定怎么处理' };
  if (d.status === 'shipped' && d.balance_pending) return { roles: ['hotline', 'finance'], what: '和客户对账：发 Balance，客户确认后传截图' };
  if (d.status === 'shipped' && Number(d.due) > 0) return { roles: ['finance'], what: `催收 / 登记收款，未付 ${money(d.due)}` };
  const a = shipAlert(d);
  if (a && a.tone !== 'gray') return { roles: ['manager'], what: `${a.text}：安排发货，填出库信息和凭证`, alert: a };
  if (d.status === 'quoted' && d.hotline_busy_at) return { ...NEXT.quoted, what: `客户之前说忙（${dt(d.hotline_busy_at)}），再联系一次确认`, alert: { tone: 'amber', text: '客户忙，稍后联系' } };
  return NEXT[d.status] || null;
}
// 650（Frank 12-23）：货都签收、对完账，只剩客户没付钱 → 不是一件要推进的订单，归「应收与催账」；待办里只留一行「N 位客户该付没付」
const lateSay = (m) => (m < 120 ? `报价建好已经 ${m} 分钟，热线还没点开（规定 5 分钟内）：马上联系客户确认` : `报价放了 ${m < 2880 ? Math.round(m / 60) + ' 小时' : Math.round(m / 1440) + ' 天'}，热线还没点开：马上联系客户确认`);
export const dueOnly = (d) => d.status === 'shipped' && !Number(d.unsigned_n || 0) && !d.balance_pending && !Number(d.open_disc_n || 0) && !Number(d.freight_due_n || 0) && !Number(d.appeal_n || 0);
export function todoFor(role, d) {
  if (dueOnly(d)) return false;
  const n = nextAction(d, role);
  if (!n) return false;
  return role === 'admin' ? !['shipped', 'cancelled'].includes(d.status) || Number(d.due) > 0 || Number(d.unsigned_n || 0) > 0 || !!d.balance_pending || Number(d.open_disc_n || 0) > 0 || Number(d.freight_due_n || 0) > 0 : n.roles.includes(role);
}

// 超期未发货 (Frank 11-01: 没人跟进, 十几天后才发现没发货, 客户就不理我们了):
// 下单 (建报价) 以后还没出库完的单, 按时长分级: 超过 24 小时黄、48 小时红、72 小时深红置顶闪.
// 规则先这样定, 阈值以后可以调. 报价没成交的单也算 —— 要么推进, 要么作废, 不能放着.
// 227: 一张单算哪一级 (系统自动分, 中方可手动提成紧急)
// 报价建好 → 热线最多 5 分钟要点开 (Frank 11-12, 和指令同一个分钟数; 页面不知道设置时按 5)
export const quoteLate = (d, minutes = 5) => d.status === 'quoted' && !d.tier_pending && d.approval !== 'pending' && !d.hotline_opened_at && !Number(d.busy_n || 0) && d.created_at && Date.now() - new Date(d.created_at).getTime() > minutes * 6e4;
export function todoLevel(d) {
  const td = today();
  if (d.urgent || Number(d.open_disc_n || 0) > 0 || Number(d.freight_due_n || 0) > 0) return 'red';
  // 11-12 Frank: 但凡卡单的一律紧急 —— 等中方审批 / 等中方定档位 / 货被冻结 / 销售单发出超过 1 天客户没回
  if (d.approval === 'pending' || (d.status === 'quoted' && d.tier_pending && d.tier_requested_at) || Number(d.frozen_n || 0) > 0) return 'red';
  if (d.status === 'ordered' && d.so_sent_at && Date.now() - new Date(d.so_sent_at).getTime() > 864e5) return 'red';
  if (Number(d.appeal_n || 0) > 0 || Number(d.price_req_n || 0) > 0) return 'red';   // 付款申诉 / 改价等中方批 = 卡单
  if (quoteLate(d)) return 'red';   // 报价建好超过 5 分钟热线还没点开
  if (d.status === 'picking' && !d.pick_assignee_employee_id) return 'red';   // 398: 等主管安排谁去找货 = 卡单
  if (Number(d.busy_n) >= 3 && ['quoted', 'hotline_ok'].includes(d.status)) return 'green';     // 联系 3 次都忙 = 这单没那么重要
  if (d.want_on && dDate(d.want_on) > td && !['shipped', 'cancelled'].includes(d.status)) return 'green';   // 客户约了明天以后
  if (d.status === 'confirmed' && d.planned_ship_date && dDate(d.planned_ship_date) > td) return 'green';   // 约定发货日还没到
  if (d.status === 'shipped' && !Number(d.unsigned_n) && !d.balance_pending && Number(d.due) > 0) return 'green';   // 只剩等客户付款
  if (overdueOf(d) || (d.want_on && dDate(d.want_on) <= td && !['shipped', 'cancelled'].includes(d.status))) return 'red';
  return 'amber';
}
// 650：约好了以后的日子 / 联系 3 次都忙 → 先离开，到日子自动回来
export const laterOf = (d) => (d.want_on && dDate(d.want_on) > today() && !['shipped', 'cancelled'].includes(d.status) ? dDate(d.want_on)
  : ['confirmed', 'reviewed', 'partial'].includes(d.status) && d.planned_ship_date && dDate(d.planned_ship_date) > today() ? dDate(d.planned_ship_date) : null);
const STEP = [
  [(d) => Number(d.appeal_n || 0) > 0, 'appeal', '付款申诉要核对'],
  [(d) => Number(d.price_req_n || 0) > 0, 'price', '改价等中方批'],
  [(d) => d.status === 'quoted' && d.tier_pending, 'tier', '新客户等定档位'],
  [(d) => d.approval === 'pending' && d.status === 'quoted', 'approve', '等中方审批'],
  [(d) => Number(d.frozen_n || 0) > 0 && d.status !== 'shipped', 'frozen', '有货被暂停出库'],
  [(d) => Number(d.open_disc_n || 0) > 0, 'disc', '收货有差异要处理'],
  [(d) => Number(d.freight_due_n || 0) > 0, 'freight', '等付 Yango 运费'],
  [(d) => d.status === 'shipped' && Number(d.unsigned_n || 0) > 0, 'sign', '等客户签收'],
  [(d) => d.status === 'shipped', 'recon', '等和客户对账'],
  [(d) => ['quoted', 'hotline_ok'].includes(d.status), 'quote', '报价等客户确认'],
  [(d) => d.status === 'picking' && !d.pick_assignee_employee_id, 'assign', '等派人去找货'],
  [(d) => d.status === 'picking', 'pick', '找货中'],
  [(d) => ['picked', 'ordered'].includes(d.status), 'so', '销售单等客户确认'],
  [(d) => d.status === 'confirmed', 'check', '等复检打包'],
  [() => true, 'ship', '等安排出库'],
];
export function orderThings(role, orders) {
  const td = today(); const by = {};
  const stale = (d) => d.updated_at && dt(d.updated_at).slice(0, 10) < td && !['ordered', 'shipped'].includes(d.status);
  for (const d of orders || []) {
    if (!todoFor(role, d)) continue;
    const later = laterOf(d); const wait = role !== 'admin' && STEP.find(([f]) => f(d))[1] === 'approve'; let lv = wait ? 'green' : todoLevel(d); const up = lv === 'amber' && stale(d); if (up) lv = 'red';
    const st = lv === 'green' && !wait ? ['', 'later', later || Number(d.busy_n) >= 3 ? '约了以后的 / 客户在忙的' : '不急的'] : STEP.find(([f]) => f(d));
    // 等中方批的已经在「等我批的」那一行里，不重复出
    if (role === 'admin' && st[1] === 'approve') continue;
    const k = lv + ':' + st[1]; (by[k] = by[k] || { key: k, lv, step: st[1], label: st[2], rows: [] }).rows.push(up ? { ...d, _stale: true } : d);
  }
  const ord = STEP.map((x) => x[1]);
  return Object.values(by).sort((a, b) => ord.indexOf(a.step) - ord.indexOf(b.step));
}
export function overdueOf(d) {
  if (['shipped', 'cancelled'].includes(d.status) || !d.created_at) return null;
  const h = (Date.now() - new Date(d.created_at).getTime()) / 36e5;
  if (h < 24) return null;
  return { h, tier: h >= 72 ? 'crit' : h >= 48 ? 'red' : 'amber', label: h >= 48 ? `${Math.floor(h / 24)} 天` : `${Math.floor(h)} 小时` };
}
export const overdueList = (orders) => orders.map((d) => ({ d, o: overdueOf(d) })).filter((x) => x.o).sort((a, b) => b.o.h - a.o.h);

export function OverdueBar({ orders, go, compact }) {
  const list = overdueList(orders || []);
  if (!list.length) return <div className="overdue clear"><div className="oh">✓ 没有超过 24 小时还没发货的单</div></div>;
  const n = (t) => list.filter((x) => x.o.tier === t).length;
  return (
    <div className="overdue">
      <div className="oh">⏰ {list.length} 张单下单超过 24 小时还没发货
        <span className="age crit">≥3 天 {n('crit')}</span><span className="age red">≥2 天 {n('red')}</span><span className="age amber">≥1 天 {n('amber')}</span>
        <span className="grow" /><span className="small" style={{ fontWeight: 500 }}>每一张都要有人推进：要么往下推，要么作废写原因</span></div>
      {list.slice(0, compact ? 5 : 100).map(({ d, o }) => {
        const nx = nextAction(d);
        return (
          <div key={d.id} className="orow" onClick={() => go('deal/' + d.id)}>
            <span className={`age ${o.tier}`}>{o.label}</span>
            <span><CustLink id={d.customer_id} name={d.customer_name} /> <span className="small"><DealLink id={d.id} no={d.biz_no} /></span></span>
            <span className="hm"><Pill tone={STATUS[d.status].tone}>{STATUS[d.status].label}</Pill></span>
            <span className="hm small">负责：<b>{nx ? nx.roles.map((r) => ROLES[r]?.label || r).join(' / ') : '—'}</b>{d.owner_name ? ` · 归属 ${d.owner_name}` : <span className="red-t"> · 没有归属销售</span>}</span>
            <span className="muted">›</span>
          </div>);
      })}
      {compact && list.length > 5 && <div className="orow" style={{ gridTemplateColumns: '1fr' }} onClick={() => go('todo')}><b className="red-t">还有 {list.length - 5} 张 → 全部看「我的待办」</b></div>}
    </div>
  );
}

export default function Todo() {
  const { org, role, go, toast, refresh, tick } = useApp(); const narrow = useNarrowScreen();
  const { data } = useData(() => q(Q.orders, [org, '2000-01-01', '2999-12-31']), [org, tick]);
  // 592：数得出来的待办（资金 / 审批 / 采购 / 金蝶…）统一从 ModTodo 取 —— 和页面顶上、侧栏红块是同一个来源
  const mod = useModTodo(); const td = today();
  const wantDue = (d) => d.want_on && dDate(d.want_on) <= td && !['shipped', 'cancelled'].includes(d.status);
  const tierRows = useTierCheck(); const admin = role === 'admin';
  const things = orderThings(role, data);
  const urgent = async (e, d) => { e.stopPropagation(); try { await call(role, `select app.set_deal_urgent($1,$2)`, [d.id, !d.urgent]); toast(d.urgent ? '已取消紧急' : '已提成紧急'); refresh(); } catch (er) { toast(friendlyError(er), 'err'); } };
  const SEC = [['red', '紧急', '今天必须处理：卡住的单、超过 24 小时没发货、客户今天要货、昨天就该推进到今天还没动的'], ['amber', '进行中', '正常在走、今天该推进的'], ['green', '待跟进', '约了以后日子的（到日子自动回到上面）、要留意但不急的。客户没付的钱不在这里，在「应收与催账」']];
  const { data: routeSet } = useData(async () => (await q(`select value from app.org_settings where org_id = $1 and key = 'todo_route'`, [org]))[0]?.value || {}, [org, tick]);
  const [routeOpen, setRouteOpen] = useState(false);
  const mine = (id) => (routeSet?.[id] || SLOTS[id].roles).some((r) => roleSet(role).includes(r));   // 国家经理 / 销售主管按 roleSet 继承
  // 650：每件事一行，默认收着；展开哪几行按账号记在本机。手机上点开 = 从底部弹一张，看完关掉还在原来的位置
  const [open, setOpen] = useState(() => { try { return JSON.parse(localStorage.getItem('la9s.todo.open') || '{}'); } catch { return {}; } });
  // 651：电脑宽屏 = 左边一列事、右边直接是明细，不用一条一条展开；sel = 右边正在看哪一件
  const wide = useWide() && !narrow; const [pane, setPane] = useState(null); const [sel, setSel] = useState(null);
  const flip = (id, v) => (wide ? setSel(id) : setOpen((o) => { const n = narrow ? (v ? { [id]: true } : {}) : { ...o, [id]: v }; if (!narrow) { try { localStorage.setItem('la9s.todo.open', JSON.stringify(n)); } catch { /* 存不了就算了 */ } } return n; }));
  const [ns, setNs] = useState({});   // {行 id: 段} —— 真的有事的行，用来数每段几件
  const onHas = useCallback((id, sec, has) => setNs((o) => ((o[id] || null) === (has ? sec : null) ? o : { ...o, [id]: has ? sec : null })), []);
  const seq = { red: [], amber: [], green: [] }; const isOpen = (id) => (wide ? shown === id : !!open[id]);
  const S = (sec, id, title, node, to, inline) => { seq[sec].push(id); return <Slot key={id} id={id} sec={sec} title={title} to={to} open={isOpen(id)} wide={wide} pane={pane} ico={hubOf(to) || to || ICO[id]} flip={flip} onHas={onHas} narrow={narrow} inline={inline && !wide} go={go}>{node}</Slot>; };
  const slot = (sec, id, node, to) => mine(id) && S(sec, id, SLOTS[id].label, node, to);
  const SHOWN = ['collect', 'open_items', 'cash_gap', 'dir_late'];   // own = 平时由自己那块组件显示；这几样待办里没有别的组件，就用这一行
  const all = (sec) => mod.list.filter((l) => l.sec === sec && !['returns', 'approvals'].includes(l.k) && (!l.own || SHOWN.includes(l.k) || l.k.startsWith('arr_')));
  const lines = (sec) => all(sec).filter((l) => !l.seen);
  const goLine = (l) => (to) => { if (l.k === 'dir_late') return toDir(); markFrom({ k: l.k, label: l.label, to }); return go(to); };
  const unseen = async (l) => { try { await call(role, `select app.todo_seen_set($1,$2,null)`, [org, l.k]); refresh(); } catch (er) { toast(friendlyError(er), 'err'); } };
  const cntOf = (k) => things.filter((x) => x.lv === k).length + lines(k).length + Object.values(ns).filter((v) => v === k).length;
  // 一次只看一段（电脑、手机都是）；没选过就停在第一个有事的段
  const [pick, setPick] = useState(null); const cur = pick || (SEC.find(([k]) => cntOf(k) > 0)?.[0] || 'red');
  const cand = [...things.filter((x) => x.lv === cur).map((x) => 'o:' + x.key), ...Object.keys(ns).filter((id) => ns[id] === cur)];
  const shown = cand.includes(sel) ? sel : cand[0];
  const items = {
    red: [
      slot('red', 'approvals', <ApprovalInbox />, 'orders'),
      S('red', 'debt_rel', '申请放行（欠款 / 人民币在路上）', <DebtRelTodo go={go} />, 'orders'),
      S('red', 'newcust', '新客户定档 / 首次出货', <NewCustTodo />, 'inquiry'),
      slot('red', 'anomaly', <AnomalyHub />),
      slot('red', 'returns', <OpenReturns />, 'orders'),
      S('red', 'leave', '休假申请', <LongLeaveTodo go={go} />, 'attendance'),
      S('red', 'fob', 'FOB 等处理', <FobTodo go={go} />, 'fob'),
      S('red', 'count', '盘点', <CountTodo go={go} />, 'count'),
      S('red', 'credit', '客户账期到点要看', <CreditTodo go={go} />, 'ar'),
      mine('money') && S('red', 'm_plan', '答应付款的日子过了', <PlanTodo />, 'ar'),
      mine('money') && S('red', 'm_held', '公户里压着的钱', <PublicHeld urgentOnly />, 'cash'),
      mine('money') && S('red', 'm_remit', '回款要看一下', <RemitTodo />, 'cash'),
      mine('money') && S('red', 'm_other', '钱要跟进的', <><DirectHeld /><MoneyUrgent /></>),
      slot('red', 'issues', <IssueList />),
      admin && S('red', 'pw', '员工忘记密码', <ResetReqLines />, 'staff'),
    ],
    amber: [
      slot('amber', 'inquiry', <InquiryTodo />, 'inquiry'),
      slot('amber', 'addons', <AddonTodo />),
      slot('amber', 'tasks', <TaskBoard />),
      slot('amber', 'purchase', <PurchaseTodo />, 'po'),
      slot('amber', 'holds', <HoldsCard compact />, 'stock'),
      slot('amber', 'wants', <WantsTodo />, 'unmet'),
    ],
    green: [
      slot('green', 'tier', <TierCheck rows={tierRows} />, 'customers'),
      slot('green', 'volume', <VolumeShift />, 'customers'),
    ],
  };
  const row = (d) => {
    const n = d.approval === 'pending' && d.status === 'quoted' && !admin ? { what: '等中方批，批了再联系客户', roles: ['admin'] } : nextAction(d, role) || { what: '', roles: [] }; const o = overdueOf(d); const later = laterOf(d);
    return (
      <div key={d.id} className="row between todo-row od-row" onClick={() => go('deal/' + d.id)}>
        <div className="stack" style={{ gap: 3, minWidth: 0 }}>
          <div><b style={{ fontSize: 15 }}>{d.customer_name}</b> <TierPill tier={d.tier} short empty="" /> <span className="muted small hide-m">{d.city} · {d.customer_code}</span>{d.urgent && <span className="pill red" style={{ marginLeft: 6 }}>中方标紧急</span>}{d._stale && <span className="pill red" style={{ marginLeft: 6 }}>昨天没做完</span>}{o && <span className={`pill ${o.tier === 'amber' ? 'amber' : 'red'}`} style={{ marginLeft: 6 }}>下单 {o.label}</span>}{later && <span className="pill gray" style={{ marginLeft: 6 }}>{later} 回来</span>}</div>
          <div className="small muted">{d.biz_no} · {d.line_count} 个型号{wantDue(d) && <> · <Pill tone="red">客户要货 {dDate(d.want_on)}</Pill></>}</div>
          <div className="small od-what">{Number(d.busy_n) >= 3 && ['quoted', 'hotline_ok'].includes(d.status) ? '联系 3 次客户都忙：可以作废，或改天再联系' : n.what}{admin && <span className="muted">（{n.roles.map((r) => ROLES[r]?.label || r).join('/')}）</span>}</div>
        </div>
        <div className="row" style={{ flexShrink: 0 }}>{admin && <button type="button" className="btn sm ghost hide-m" onClick={(e) => urgent(e, d)}>{d.urgent ? '取消紧急' : '设为紧急'}</button>}<span className="hide-m"><Pill tone={STATUS[d.status].tone}>{STATUS[d.status].label}</Pill></span><span className="muted">›</span></div>
      </div>);
  };
  const cnt = cntOf;
  // 侧栏 / 🔔 的数字 = 这一页的件数：App 自己数不到的那几件（只有这页的组件才知道）告诉它
  const allN = cnt('red') + cnt('amber') + cnt('green'); const known = things.length + mod.things + ['leave', 'fob', 'count', 'credit'].filter((k) => ns[k]).length;
  const extra = data && mod.ready ? allN - known : null;
  useEffect(() => { if (extra !== null) window.dispatchEvent(new CustomEvent('la9s:todoextra', { detail: { role, n: extra } })); }, [extra, role]);
  const dirLate = mod.raw.dir_late || 0, dirDone = mod.raw.dir_done || 0;
  const dirRef = useRef(null); const toDir = () => { setPick('dir'); setTimeout(() => dirRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30); };
  const anyOpen = !narrow && !wide && Object.values(open).some(Boolean);
  const G = [...SEC.map(([k, l]) => [k, l, cnt(k), { red: '今天必须处理', amber: '今天推进一步', green: '到日子自动回来' }[k]]), ...(admin ? [['dir', '指令', dirLate || dirDone, dirLate ? '超时了，要你管' : dirDone ? '有反馈，看一眼' : '派出去的都正常']] : [])];
  return (
    <>
      <div className="pagehead td-head"><div><div className="eyebrow">Mes tâches</div><h1 tabIndex={0}>我的待办 <Info>当前岗位：{ROLES[role].label}。上面点哪一格就看哪一格；一件事一行，{wide ? '右边是它的明细' : '点开看明细'}。做完自动消失，对应页面和侧栏的红数字一起少。</Info></h1></div>
        <div className="row">{anyOpen && <button type="button" className="btn sm" onClick={() => { setOpen({}); try { localStorage.removeItem('la9s.todo.open'); } catch { /* */ } }}>全部收起</button>}
          {admin && <button type="button" className="btn sm" onClick={() => setRouteOpen(true)}>⚙<span className="hide-m"> 归谁</span></button>}</div>
        {data && <div className="td-guide" role="tablist">{G.map(([k, l, n, d]) => <button type="button" role="tab" aria-selected={cur === k} key={k} className={`tc-${k} ${cur === k ? 'on' : ''} ${n ? '' : 'zero'}`} onClick={() => { setPick(k); window.scrollTo({ top: 0 }); }}><b>{n}</b><span>{l}<small>{d}</small></span></button>)}</div>}</div>
      <PushNudge />
      {!data ? <div className="card"><div className="empty">加载中…</div></div> : <div className={`td-page ${wide ? 'td-wide' : ''}`}>
        <div className="td-left">
          {SEC.map(([k, , tip]) => (
            <div key={k} className={`td-sec tc-${k}`} style={cur !== k ? { display: 'none' } : undefined}>
              {!narrow && <div className="td-tip">{tip}</div>}
              {k === 'red' && !admin && S('red', 'directives', '中方给我的指令', <DirectiveBoard />)}
              {things.filter((x) => x.lv === k).map((x) => { const inl = !wide && !admin && x.rows.length <= 3 && k !== 'green';
                return <Slot key={x.key} id={'o:' + x.key} fixed={x.rows.length} title={`订单 · ${x.label}`} unit="张" to="orders" ico="orders" open={isOpen('o:' + x.key)} wide={wide} pane={pane} flip={flip} narrow={narrow} inline={inl} go={go}>{x.rows.map(row)}</Slot>; })}
              {items[k].filter(Boolean)}
              {lines(k).map((l) => <ModLine key={l.k} ico l={l} go={goLine(l)} />)}
              {cnt(k) === 0 && <div className="td-none">✓ 这里没有事</div>}
              {all(k).some((l) => l.seen) && <details className="td-seen"><summary>今天先放下的 {all(k).filter((l) => l.seen).length} 件（明天没办完自己回来）</summary>{all(k).filter((l) => l.seen).map((l) => <div key={l.k} className="row between"><span>{l.label}</span><button type="button" className="btn sm" onClick={() => unseen(l)}>放回待办</button></div>)}</details>}
            </div>
          ))}
        </div>
        {wide && <div className={`td-pane tc-${cur}`} style={cur === 'dir' ? { display: 'none' } : undefined} ref={setPane}>{!shown && <div className="td-none">{cnt(cur) ? '左边点一件，直接去对应的页面处理' : '没有要看的明细'}</div>}</div>}
        {admin && <div ref={dirRef} className="stack td-dirs" style={{ gap: 12, scrollMarginTop: 80, ...(cur !== 'dir' ? { display: 'none' } : {}) }}><DirectiveBoard /><ReceiptDigest /><ChangeNotices /></div>}
      </div>}
      {routeOpen && <RouteModal cur={routeSet || {}} onClose={() => setRouteOpen(false)} />}
    </>
  );
}

// 448: 待办里除了订单以外的每一类事 —— 归哪些岗位 (默认值; 中方在「⚙ 归谁」里改, 存 org_settings todo_route)
const L = ['admin', 'manager', 'sales_manager'];
export const SLOTS = {
  anomaly: { label: '异常的单', roles: ['admin', 'manager', 'sales_manager', 'hotline', 'finance', 'sales', 'picker'] },
  directives: { label: '中方给我的指令 / 定期任务', roles: ['manager', 'sales_manager', 'hotline', 'finance', 'sales', 'picker', 'cn_support', 'cn_business', 'cn_finance'] },
  returns: { label: '退货没走完', roles: ['admin', 'manager', 'sales_manager', 'hotline', 'finance'] },
  money: { label: '钱要跟进的', roles: ['admin', 'finance'] },
  issues: { label: '员工上报的问题', roles: L },
  approvals: { label: '等我批的（订单 / 改价 / 退货 / 资金）', roles: ['admin'] },
  cash: { label: '资金账户要处理的', roles: ['admin'] },
  guest: { label: '游客询价', roles: ['hotline', 'manager', 'admin', 'sales_manager'] },
  pw: { label: '客户改了密码', roles: ['admin'] },
  fob_release: { label: 'FOB 等放货', roles: ['admin'] },
  inquiry: { label: '询单', roles: ['admin', 'hotline', 'sales', 'sales_manager', 'manager'] },
  addons: { label: '追加的货', roles: ['admin', 'manager', 'picker', 'hotline', 'sales_manager'] },
  tasks: { label: '派出去的任务', roles: ['admin', 'manager', 'sales_manager', 'hotline', 'finance', 'sales', 'picker'] },
  decide: { label: '等你批的事', roles: ['admin'] },
  collect: { label: '客户该付没付（应收）', roles: ['admin', 'finance'] },
  open_items: { label: '没了结的事（签收 / 差异 / 收款 / 多付）', roles: ['admin', 'finance'] },
  purchase: { label: '采购与到货', roles: ['manager', 'cn_support'] },
  po_eta: { label: '采购单快到港', roles: ['manager', 'cn_support'] },
  cn_offer: { label: '备货申请等国内商务回复', roles: ['cn_business'] },
  cn_pay: { label: '采购单货款没付清', roles: ['cn_finance'] },
  holds: { label: '冻结的库存', roles: ['admin', 'manager'] },
  follow: { label: '今天要回访的客户', roles: ['hotline', 'sales', 'manager'] },
  wants: { label: '想要的货到了，问还要吗', roles: ['hotline', 'manager'] },
  paynotice: { label: '客户说付了、还没对上', roles: ['hotline', 'finance'] },
  pr: { label: '采购 / 物资申请', roles: ['manager', 'finance'] },
  fob_price: { label: 'FOB 等定价', roles: ['admin'] },
  kd: { label: '录金蝶', roles: ['finance'] },
  kd_recon: { label: '对账：金蝶要改', roles: ['finance'] },
  kd_audit: { label: '金蝶等审核', roles: ['manager', 'finance'] },
  att_appeal: { label: '打卡申诉等批', roles: ['admin'] },
  compat_pending: { label: '通用机型等确认', roles: ['admin'] },
  tier: { label: '客户档位要核对', roles: ['admin'] },
  volume: { label: '客户拿货量变化', roles: ['admin'] },
};

// 一类事 = 一行: 有事才出现, 点一下展开看明细 / 处理. 里面没东西时整行不出现.
const ITEM = '.todo-row, .todo-line, .t2-item, tbody tr[data-row]';
const BUSY = ITEM + ', .card-h .pill.red, .card-h .pill.amber, .card-h .pill.blue';   // 常驻的板块 (空着也画一张卡) 靠这个判断「里面有没有事」
// 650：fixed = 已经知道有几条（订单）；inline = 就两三条，直接摊开不用点（员工）；to = 对应的页面
const ICO = { directives: 'todo', anomaly: 'orders', issues: 'todo', addons: 'orders', tasks: 'todo', m_other: 'cash' };
const WQ = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(min-width: 1180px)') : null;
function useWide() { const [w, setW] = useState(!!WQ?.matches); useEffect(() => { if (!WQ) return undefined; const f = () => setW(WQ.matches); WQ.addEventListener?.('change', f); return () => WQ.removeEventListener?.('change', f); }, []); return w; }
function Slot({ id, sec, title, children, to, open, flip, onHas, narrow, inline, fixed, unit = '条', go, wide, pane, ico }) {
  const ref = useRef(null); const [n, setN] = useState(''); const [has, setHas] = useState(!!fixed); const [pre, setPre] = useState('');
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return undefined;
    // 里面没有一行一行的事（只有卡片标题上的红 / 黄小块）时，拿小块上的数当这一行的数
    const chk = () => { const b = !!fixed || !!el.querySelector(BUSY); setHas(b); const rows = el.querySelectorAll(ITEM); const k = rows.length;
      setN(k ? `${k} 条` : ([...el.querySelectorAll('.card-h .pill.red, .card-h .pill.amber, .card-h .pill.blue')].map((x) => (x.textContent || '').match(/\d[\d,]*\s*[条笔单张个人项天位]?/)?.[0]).find(Boolean) || ''));
      const f = rows[0]?.querySelector('b'); setPre(f ? [...rows].slice(0, 3).map((x) => x.querySelector('b')?.textContent?.trim()).filter(Boolean).join('、').slice(0, 60) : ''); };
    chk(); const mo = new MutationObserver(chk); mo.observe(el, { childList: true, subtree: true, characterData: true }); return () => mo.disconnect();
  }, [fixed, wide, pane]);
  useEffect(() => { onHas?.(id, sec, has); }, [has, id, sec, onHas]);
  useEffect(() => () => onHas?.(id, sec, false), [id, sec, onHas]);
  const num = fixed ? `${fixed} ${unit}` : n; const sheet = narrow && open && has && !inline;
  // 做完最后一条，弹出来的那张自己关掉
  useEffect(() => { if (narrow && open && !has) flip(id, false); }, [narrow, open, has]);   // eslint-disable-line react-hooks/exhaustive-deps
  useBackClose(sheet, () => flip(id, false));
  const away = () => { markFrom({ label: title, to }); go(to); };
  return (
    <div className="slot" style={has ? null : { display: 'none' }}>
      <div className={`row between todo-row slot-h td-line ${wide && open ? 'sel' : ''}`} role="button" aria-expanded={!!open || !!inline} onClick={inline ? undefined : () => flip(id, wide ? true : !open)}>
        <span className="td-ico"><RouteIcon route={ico || 'todo'} size={20} /></span>
        <span className="slot-t"><b>{narrow ? title.replace(/（.*）/, '') : title}</b>{num && <span className="td-num">{num}</span>}{(!open || wide) && !inline && pre && <span className="slot-pre">{pre}</span>}</span>
        {!inline && <span className="slot-x">{narrow || wide ? '›' : open ? '收起 ⌃' : '明细 ⌄'}</span>}</div>
      {sheet && <div className="slot-veil" onClick={() => flip(id, false)} />}
      {wide ? pane && createPortal(<div style={open && has ? null : { display: 'none' }}><div className="slot-sh"><b>{title}</b>{num && <span className="td-num">{num}</span>}<span className="grow" />{to && <button type="button" className="btn sm" onClick={away}>去对应页面 ›</button>}</div><div ref={ref} className="todo-merge slot-b">{children}</div></div>, pane)
        : <div className={sheet ? 'slot-sheet' : ''} role={sheet ? 'dialog' : undefined} aria-label={sheet ? title : undefined}>
          {sheet && <div className="slot-sh"><b>{title}</b>{num && <span className="td-num">{num}</span>}<span className="grow" />{to && <button type="button" className="btn sm" onClick={away}>去对应页面 ›</button>}<button type="button" className="btn sm" aria-label="关闭" onClick={() => flip(id, false)}>✕</button></div>}
          <div ref={ref} className="todo-merge slot-b" style={open || inline ? null : { display: 'none' }}>{children}</div>
        </div>}
    </div>);
}

function RouteModal({ cur, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const [v, setV] = useState(() => Object.fromEntries(Object.entries(SLOTS).map(([k, x]) => [k, cur[k] || x.roles])));
  const staff = Object.entries(ROLES).filter(([k]) => !['boss', 'clerk'].includes(k)).map(([k, x]) => ({ v: k, l: x.label }));
  const save = async () => { try { await call(role, `select app.set_org_setting($1,$2,$3)`, [org, 'todo_route', JSON.stringify(v)]); toast('已保存，所有人的待办马上按这个来'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title="待办里每类事归谁" wide onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" onClick={save}>保存</button></>}>
      <div className="hint hi">订单按流程自动走到下一个人，不用在这里设。这里只管订单以外的事：归哪个岗位，就只出现在哪个岗位的待办里。<Assumed>现在只能按岗位分（例：录金蝶 → 财务）。按具体的人分（例：只给王振宇）要等工号登录做好，一人一个账号以后才分得出来。</Assumed></div>
      <div className="route-grid">{Object.entries(SLOTS).map(([k, x]) => (
        <div key={k} className="field"><label>{x.label}</label><MultiChoice value={v[k]} onChange={(nv) => setV({ ...v, [k]: nv })} options={staff} /></div>))}</div>
    </Modal>);
}

// 0118 (12-01)：员工在登录页点了「忘记密码」→ 中方这里出现，点名字去档案重设；他自己想起来了就点「不用了」
function ResetReqLines() {
  const { org, role, tick, toast, refresh, openArchive } = useApp();
  const { data } = useData(() => call(role, `select * from app.staff_reset_open($1)`, [org]).catch(() => []), [org, role, tick]);
  if (!data?.length) return null;
  const drop = async (e, r) => { e.stopPropagation(); try { await call(role, `select app.staff_reset_dismiss($1)`, [r.id]); toast('好，不用重设'); refresh(); } catch (er) { toast(friendlyError(er), 'err'); } };
  return data.map((r) => (
    <div key={r.id} className="row between todo-row" onClick={() => openArchive?.({ kind: 'employee', id: r.employee_id })}>
      <div><span className="pill red">忘记密码</span> <b style={{ fontSize: 15 }}><EmpLink id={r.employee_id} name={r.name} /></b> <span className="mono small">{r.login}</span> <span className="small muted">{dt(r.requested_at)} 在登录页点的 · 点开档案重设一个新密码告诉他</span></div>
      <button type="button" className="btn sm" onClick={(e) => drop(e, r)}>不用了</button>
    </div>));
}
