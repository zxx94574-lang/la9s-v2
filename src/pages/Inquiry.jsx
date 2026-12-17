// 询单 (Frank 11-18 391–394, 方案 docs/整合方案-接单询单账号.md): 没有定价权的人的统一前门.
// 游客 / 客户账号 / 外跑销售 → 询单 (IQ-年月日-序号, 不带价) → 中方看一眼定价、转成报价 → 通知建单的人 → 后面流程不变.
// 这个页面: 员工建询单 (销售只列自己名下的客户) + 询单列表 (中方: 转成报价; 大家: 标已联系 / 没成交).
// 游客和客户账号用的是同一个询单表, 入口在 Guest.jsx / Portal.jsx.
import { Fold } from '../components/DashBlocks.jsx';
import ScopeChip from '../components/ScopeChip.jsx';
import { hasAny, seesPrice, TIERS } from '../lib/domain.js';
import { Icon } from '../components/Icons.jsx';
import { InqLink, useGateCfg, whoApproves, GateGear } from '../components/NewCustGate.jsx';
import { createPortal } from 'react-dom';
import { hideQty, stockLevel } from '../lib/stockLevel.js';
import { regBase } from '../lib/optRegistry.js';
import { RuleGear, useRuleValues, ruleNum } from '../components/Rules.jsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { q, call } from '../db/client.js';
import * as Q from '../db/queries.js';
import { useApp, useData, Pill, Modal, Info, Assumed, DatePicker, Shared, TierPill, Choice, copyToClipboard, usePeriod, PeriodBar } from '../components/ui.jsx';
import { AvailPill } from '../components/DocPeek.jsx';
import Grid from '../components/Grid.jsx';
import CustomerSelect from '../components/CustomerSelect.jsx';
import ModelPicker from '../components/ModelPicker.jsx';
import FreeItem from '../components/FreeItem.jsx';
import { OptNote, OptChoice } from '../components/Opts.jsx';
import { ProspectModal } from '../components/Crm.jsx';
import { dt, dDate, qty, money, friendlyError } from '../lib/format.js';
import { ModelLink, CustLink, EmpLink, DealLink } from '../components/Archives.jsx';
import { fmtPhone } from '../lib/phone.js';
import { GUEST_LEVELS } from './Guest.jsx';
import { MetricStrip } from '../components/Metric.jsx';
import SumBar from '../components/SumBar.jsx';
import { useBackClose } from '../lib/backStack.js';
import { useWip, WipBar } from '../components/Wip.jsx';
import { WantLines, inqText, CopyInq } from '../components/WantLines.jsx';
import { VisitModal } from './Visits.jsx';
import { workMinutes, fmtMin } from '../lib/worktime.js';

export const INQ_STATUS = { new: ['① 新询单', 'red'], contacted: ['② 已联系', 'amber'], quoted: ['③ 已报价', 'blue'], converted: ['④ 已转订单', 'green'], lost: ['没成交', 'gray'], invalid: ['无效', 'gray'] };
// 12-15 Frank：系统状态（上面那排按钮按它筛）≠ 实际阶段（INQ_STATUS）。成交 = 已经变成订单
export const INQ_SYS = { open: ['进行中', 'amber'], won: ['成交', 'green'], lost: ['没成交', 'gray'], void: ['作废', 'red'] };
export const inqSys = (i) => (i.status === 'invalid' ? 'void' : i.status === 'lost' ? 'lost' : (i.status === 'converted' || i.deal_id) ? 'won' : 'open');
export const INQ_SOURCE = { guest: ['游客', 'amber'], customer: ['客户账号', 'blue'], staff: ['员工', 'gray'] };
const LOST = ['客户不想要了', '价格谈不拢', '没货', '联系不上'];
const INVALID = ['恶意刷单', '重复的', '测试', '填错了'];
const YANGO = [{ v: 'customer', l: '客户付' }, { v: 'us', l: '我们付' }, { v: 'pickup', l: '自己来拿' }];
const WAVE = [{ v: '', l: '没说' }, { v: 'customer', l: '客户付' }, { v: 'us', l: '我们付' }];
const N = (v) => Number(v || 0);
export const inqListSql = `
select i.*, c.name as customer_name, c.code, c.temp_code, c.tier, c.tier_confirmed_at, c.tier_wanted, c.status as cust_status, e.short_name as owner_name, d.biz_no, d.status as deal_status,
  (select coalesce(m.employee_id::text, '') from app.members m where m.user_id = i.created_by and m.org_id = i.org_id limit 1) as creator_emp
from app.inquiries i left join app.customers c on c.id = i.customer_id left join app.employees e on e.id = i.owner_employee_id left join app.deals d on d.id = i.deal_id
where i.org_id = $1 and ((i.created_at >= $2::date and i.created_at < ($3::date + 1)) or i.status in ('new', 'contacted') or (i.push_req_at is not null and i.push_dec_at is null))
order by i.created_at desc`;   // 607：按时间段取（没处理的不管哪天都带上，页签上的数要它们），不再只取最近 500 张
const whoOf = (i) => (i.customer_id ? i.customer_name : `${i.guest_info?.contact || ''}${i.guest_info?.shop ? ` · ${i.guest_info.shop}` : ''}`);
const pendingOf = (i) => !!i.push_req_at && !i.push_dec_at;   // 0161：在等审批（Wholesale / S 新客户）
// 客户档位定了没（老客户 / 员工选的 Repair、Retail / 批过）
const tierOk = (i) => !!i.customer_id && !!i.tier && (i.cust_status === 'active' || !!i.tier_confirmed_at);

// 603（12-10 Frank）：「要什么」照订单的明细格 —— ☰ + 一句短话，鼠标移上去看具体型号和数量
function InqPeek({ inq, byId, catName }) {
  const { role } = useApp(); const hq = hideQty(role);
  const [at, setAt] = useState(null); const btn = useRef(); const timer = useRef();
  const ls = (inq.lines || []).map((l) => { const p = l.product_id ? byId[l.product_id] : null; return { cat: p ? p.category : catName[l.category_id] || '', model: p ? p.model : l.model, code: p?.code, grade: l.grade, qty: N(l.qty), avail: p ? N(p.avail) : null, nocode: !p }; });
  const total = ls.reduce((a, l) => a + l.qty, 0);
  const open = () => { const r = btn.current?.getBoundingClientRect(); if (!r) return; const w = Math.min(420, window.innerWidth - 16); const below = window.innerHeight - r.bottom > 220 || r.top < 220;
    setAt({ left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)), w, ...(below ? { top: r.bottom + 6, maxH: window.innerHeight - r.bottom - 16 } : { bottom: window.innerHeight - r.top + 6, maxH: r.top - 16 }) }); };
  const shut = () => { clearTimeout(timer.current); setAt(null); };
  useEffect(() => { if (!at) return undefined; const sc = (e) => { if (!e.target.closest?.('.peek')) shut(); }; window.addEventListener('scroll', sc, true); return () => window.removeEventListener('scroll', sc, true); }, [at]);
  return (<>
    <button type="button" ref={btn} className={`peek-eye ${at ? 'on' : ''}`} aria-label="看这张询单要什么"
      onMouseEnter={() => { clearTimeout(timer.current); timer.current = setTimeout(open, 120); }} onMouseLeave={() => { clearTimeout(timer.current); timer.current = setTimeout(shut, 150); }}
      onClick={(e) => { e.stopPropagation(); if (at) shut(); else open(); }}>☰</button>
    <span className="peek-sum">{ls.length} 型号 · <b>{qty(total)}</b> 片</span>
    {at && createPortal(
      <div className="peek" style={{ left: at.left, width: at.w, top: at.top, bottom: at.bottom, maxHeight: Math.max(160, at.maxH) }} onMouseEnter={() => clearTimeout(timer.current)} onMouseLeave={shut} onClick={(e) => e.stopPropagation()}>
        <div className="peek-h"><b className="mono">{inq.iq_no}</b><Pill tone={INQ_STATUS[inq.status][1]}>{INQ_STATUS[inq.status][0]}</Pill><span className="grow" /><span className="small">{whoOf(inq)}</span></div>
        <table className="peek-t"><thead><tr><th>#</th><th>种类</th><th>型号</th><th className="r">要</th><th className="r">可售</th></tr></thead>
          <tbody>{ls.map((l, k) => <tr key={k}><td>{k + 1}</td><td>{l.cat}</td><td>{l.model}{l.grade ? ` · ${l.grade}` : ''}{l.nocode ? <span className="pill amber" style={{ marginLeft: 6 }}>没编码</span> : null}</td><td className="r">{qty(l.qty)}</td><td className="r">{l.avail == null ? '—' : hq ? (([, t, c]) => <span className={`pill ${c}`}>{t}</span>)(stockLevel(l.avail)) : qty(l.avail)}</td></tr>)}</tbody>
          <tfoot><tr><td colSpan={3}>合计</td><td className="r"><b>{qty(total)}</b></td><td /></tr></tfoot></table>
        {inq.note ? <div className="small muted" style={{ padding: '6px 12px' }}>备注：{inq.note}</div> : null}
      </div>, document.body)}
  </>);
}

export default function Inquiry({ embedded, from, to } = {}) {   // from / to：嵌在订单总览里时跟右上角的时间段（按建单日期）；没处理的条数（页签上的数）不受时间段影响
  const { org, role, toast, refresh, tick, go } = useApp();
  const [tab, setTab] = useState('list');   // 12-15：进来先看列表，建询单是页头按钮
  const [sysF, setSysF] = useState('');
  // 12-03 Frank：填一项存一项，换手机 / 断网回来接着填；没填完不能开新的（要么提交，要么作废写原因）
  const W = useWip('inquiry', { cust: '', lines: [], note: '', wantOn: '', yango: 'customer', wave: '' }, (v) => !v.cust && !(v.lines || []).length && !v.note);
  const { cust, lines, note, wantOn, yango, wave } = W.v;
  const setCust = (x) => W.set({ cust: x }); const setLines = (f) => W.set((v) => ({ ...v, lines: typeof f === 'function' ? f(v.lines) : f }));
  const setNote = (x) => W.set({ note: x }); const setWantOn = (x) => W.set({ wantOn: x }); const setYango = (x) => W.set({ yango: x }); const setWave = (x) => W.set({ wave: x });
  const [inv, setInv] = useState(null); const [visitFor, setVisitFor] = useState(null);
  const [newP, setNewP] = useState(false); const [done, setDone] = useState(null);
  const [kpi, setKpi] = useState(false); useBackClose(kpi, () => setKpi(false));   // 12-16 Frank：指标默认只看一行总览，☰ 点开才是指标条 + 按人看的表
  const RV = useRuleValues(['inq.fast_min', 'inq.push_hours']); const FM = ruleNum(RV, 'inq.fast_min') || 30;
  const [why, setWhy] = useState(null);
  const [conv, setConv] = useState(null); const [lost, setLost] = useState(null); const [mineOnly, setMineOnly] = useState(role === 'sales');
  // 607（Frank 12-10）：单独打开也有日期条（默认本月）；嵌在订单总览里跟那边的时间段
  const P = usePeriod('inquiry');
  const f0 = embedded ? from : P.from; const t0 = embedded ? to : P.to;
  const [who, setWho] = useState('');   // 按人看：点了人名只看他的
  const { data: list } = useData(() => q(inqListSql, [org, f0 || '2000-01-01', t0 || '2999-12-31']), [org, f0, t0, tick]);
  const { data: base } = useData(async () => {
    const [customers, cat, categories, [me]] = await Promise.all([q(Q.customers, [org]), call(role, `select * from app.inquiry_catalog($1) order by cat_sort, model`, [org]), q(Q.categories, [org]),
      call(role, `select app.current_employee($1) as id, (select coalesce(short_name, full_name) from app.employees where id = app.current_employee($1)) as name, app.gate_can($1, 'quote') as can_q`, [org]).catch(() => [{}])]);
    const catalog = cat.map((p) => ({ ...p, stock: [{ on_hand: N(p.avail), reserved: 0 }], prices: {}, shared_models: p.shared_models || [] }));
    return { customers: customers.map((c) => ({ ...c, code: c.code || c.temp_code })), catalog, categories, me: me?.id || null, myName: me?.name || '', canQ: !!me?.can_q };
  }, [org, role, tick]);
  const data = useMemo(() => (base && list ? { ...base, list } : null), [base, list]);
  // 别的页面点了询单号（InqLink）→ 跳过来打开那一张
  useEffect(() => {
    if (!data) return;
    let id = null; try { id = sessionStorage.getItem('la9s.inq.open'); } catch { /* 读不了就算了 */ }
    if (!id) return;
    try { sessionStorage.removeItem('la9s.inq.open'); } catch { /* 删不了就算了 */ }
    const row = data.list.find((x) => x.id === id);
    if (row) { setTab('list'); setConv(row); }
  }, [data]);
  const stats = useMemo(() => { const m = new Date().toISOString().slice(0, 7); const l = (data?.list || []).filter((i) => String(i.created_at).slice(0, 7) === m && i.status !== 'invalid'); const dn = l.filter((i) => i.status === 'converted').length; const end = l.filter((i) => ['converted', 'lost'].includes(i.status)).length; return { n: l.length, dn, lost: l.filter((i) => i.status === 'lost').length, open: l.filter((i) => ['new', 'contacted'].includes(i.status)).length, rate: end ? Math.round((dn / end) * 100) : null }; }, [data]);
  if (!data) return <div className="empty">加载中…</div>;
  // 销售只列自己名下的客户 (+ 还没归属的潜客); 主管 / 热线 / 中方看全部
  const own = data.customers;   // 12-03：只看自己客户的人，数据库只给他自己（主管：手下的）客户，这里不用再筛
  const ok = cust && lines.some((l) => N(l.qty) > 0);
  const submit = async () => {
    if (!cust) return toast('先选客户', 'err');
    if (!lines.some((l) => N(l.qty) > 0)) return toast('至少一行要填数量', 'err');
    try {
      const [{ id }] = await call(role, `select app.submit_inquiry($1,$2,$3,$4) as id`, [org, cust, JSON.stringify(lines.filter((l) => N(l.qty) > 0).map((l) => (l.product_id ? { product_id: l.product_id, qty: N(l.qty) } : { category_id: l.category_id, model: l.model, grade: l.grade, qty: N(l.qty), note: l.free_note }))), note || null]);
      await call(role, `select app.inquiry_extra($1,$2,$3,$4)`, [id, wantOn || null, yango, wave]);
      const [r] = await q(`select iq_no from app.inquiries where id = $1`, [id]);
      const c = data.customers.find((x) => x.id === cust);
      setDone({ id, iq_no: r.iq_no, cust, text: inqText({ iq_no: r.iq_no, code: c?.code, name: c?.name, city: c?.city, zone: c?.zone, market: c?.market, staff: data.myName, lines, note, want_on: wantOn }) });
      await W.clear(); refresh();
    } catch (e) { toast(friendlyError(e), 'err'); }
  };
  const mark = async (i, st, reason) => { try { await call(role, `select app.inquiry_mark($1,$2,$3)`, [i.id, st, reason || null]); toast(st === 'contacted' ? '已标记：联系过客户了' : '已记为没成交'); setLost(null); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  const voidInq = async (i, act, reason) => { try { await call(role, `select app.inquiry_void($1,$2,$3)`, [i.id, act, reason || null]); toast(act === 'restore' ? '已恢复' : '已标无效，不算进转化率'); setInv(null); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  // 列表里复制：型号从物料表里查回来
  const byId = Object.fromEntries(data.catalog.map((p) => [p.id, p])); const catName = Object.fromEntries(data.categories.map((c) => [c.id, c.name]));
  const copyInq = async (i) => {
    const c = data.customers.find((x) => x.id === i.customer_id);
    const ls = (i.lines || []).map((l) => (l.product_id ? { ...l, model: byId[l.product_id]?.model || '?', category: byId[l.product_id]?.category } : { ...l, category: catName[l.category_id] }));
    const ok = await copyToClipboard(inqText({ iq_no: i.iq_no, code: c?.code || i.code || i.temp_code, name: c?.name || whoOf(i), city: c?.city, zone: c?.zone, market: c?.market, staff: i.owner_name, from: i.visit_id ? 'visit' : i.hotline_call_id ? 'call' : '', lines: ls, note: i.note, want_on: i.want_on }));
    toast(ok ? '已复制，去 WhatsApp 群里粘贴' : '复制不了，换个浏览器试试', ok ? undefined : 'err');
  };
  const inRange = (i) => { const from = f0, to = t0; if (!from) return true; const d = new Date(i.created_at); const s = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; return s >= from && s <= to; };
  const personOf = (i) => i.owner_employee_id || i.creator_emp || '';
  const inPer = data.list.filter((i) => inRange(i));
  const rows0 = inPer.filter((i) => (!mineOnly || !data.me || i.owner_employee_id === data.me || i.creator_emp === data.me) && (!who || personOf(i) === who));
  const sysN = rows0.reduce((a, i) => { a[inqSys(i)] += 1; return a; }, { open: 0, won: 0, lost: 0, void: 0 });
  const rows = sysF ? rows0.filter((i) => inqSys(i) === sysF) : rows0;
  // 607 按人看：按建询单的日期归时间段；人 = 跟单销售，没有就算建单的人；无效的不算
  const people = (() => {
    const m = new Map(); const nm = Object.fromEntries((data.list || []).filter((i) => i.owner_employee_id).map((i) => [i.owner_employee_id, i.owner_name]));
    for (const i of inPer) {
      if (i.status === 'invalid') continue;
      const id = personOf(i); const x = m.get(id) || { id, name: nm[id] || (id ? (id === data.me ? data.myName : '?') : '没挂人（游客 / 客户自己）'), n: 0, won: 0, lost: 0, open: 0, q: 0, fast: 0, why: {} };
      x.n++; if (i.status === 'converted' || i.deal_id) x.won++; else if (i.status === 'lost') { x.lost++; const r = i.lost_reason || '没写'; x.why[r] = (x.why[r] || 0) + 1; } else x.open++;
      if (i.quoted_at) { x.q++; if (workMinutes(i.created_at, i.quoted_at) <= FM) x.fast++; }
      m.set(id, x);
    }
    return [...m.values()].sort((a, b) => b.n - a.n);
  })();
  const pc = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
  const T = people.reduce((a, x) => ({ n: a.n + x.n, won: a.won + x.won, lost: a.lost + x.lost, open: a.open + x.open, q: a.q + x.q, fast: a.fast + x.fast }), { n: 0, won: 0, lost: 0, open: 0, q: 0, fast: 0 });
  const tag = embedded ? '' : (P.period === 'all' ? '全部' : P.period === 'month' ? '本月' : P.label);
  // 620：没成交原因 —— 全员前几名写在「按人看」上面，点某人的「没成交」数看他的
  const whyAll = people.reduce((a, x) => { for (const [k, v] of Object.entries(x.why)) a[k] = (a[k] || 0) + v; return a; }, {});
  const whyTop = Object.entries(whyAll).sort((a, b) => b[1] - a[1]);
  const whyText = (w) => Object.entries(w).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · ');
  const peopleCfg = people.length > 1 || (people.length === 1 && people[0].id !== data.me) ? { title: '按人看', pick: who, onPick: (id) => { setWho(id); setTab('list'); }, rows: people.map((x) => ({ ...x, rate: pc(x.won, x.n), frate: pc(x.fast, x.q) })),
    cols: [{ key: 'name', label: '谁', w: 150 }, { key: 'n', label: '询单', w: 70, type: 'number' }, { key: 'won', label: '成单', w: 70, type: 'number' }, { key: 'lost', label: '没成交', w: 80, type: 'number', render: (x) => (x.lost ? <button type="button" className="linkbtn" title={whyText(x.why)} onClick={() => setWhy(x)}>{x.lost}</button> : 0) }, { key: 'open', label: '还在跟', w: 70, type: 'number' },
      { key: 'rate', label: '成交率', w: 80 }, { key: 'frate', label: `${FM} 分钟内出价`, w: 110 }],
    sub: whyTop.length ? `没成交原因：${whyTop.slice(0, 4).map(([k, v]) => `${k} ${v}`).join(' · ')}${whyTop.length > 4 ? ' …' : ''}` : '',
    foot: { name: `${people.length} 人合计`, n: T.n, won: T.won, lost: T.lost, open: T.open, rate: pc(T.won, T.n), frate: pc(T.fast, T.q) } } : null;
  const cols = [
    { key: 'iq_no', label: '询单号', w: 130, mono: true, value: (i) => i.iq_no, render: (i) => <InqLink id={i.id} no={i.iq_no} onOpen={() => setConv(i)} /> },
    { key: 'sys', label: '询单状态', w: 96, value: (i) => INQ_SYS[inqSys(i)][0], render: (i) => <Pill tone={INQ_SYS[inqSys(i)][1]}>{INQ_SYS[inqSys(i)][0]}</Pill> },
    { key: 'status', label: '阶段', w: 130, value: (i) => (pendingOf(i) ? '等审批' : INQ_STATUS[i.status][0]),
      render: (i) => (pendingOf(i) ? <Pill tone="amber">等审批 · {TIERS[i.push_req_tier] || i.push_req_tier}</Pill> : <>{<Pill tone={INQ_STATUS[i.status][1]}>{INQ_STATUS[i.status][0]}</Pill>}{i.push_dec_ok === false && ['new', 'contacted'].includes(i.status) ? <Pill tone="gray">审批没过</Pill> : null}</>) },
    { key: 'source', label: '谁建的', w: 110, value: (i) => (i.visit_id ? '拜访' : i.hotline_call_id ? '回访' : INQ_SOURCE[i.source][0]), render: (i) => <><Pill tone={INQ_SOURCE[i.source][1]}>{INQ_SOURCE[i.source][0]}</Pill>{i.visit_id ? <span className="small muted"> · 拜访</span> : i.hotline_call_id ? <span className="small muted"> · 回访</span> : null}</> },
    { key: 'who', label: '客户', w: 220, value: whoOf, render: (i) => (i.customer_id
      ? <span className="cell2"><span className="cell2-a one"><CustLink id={i.customer_id} name={i.customer_name} /> {i.tier && <TierPill tier={i.tier} />}</span><span className="cell2-b">{[i.code || i.temp_code, i.cust_status === 'prospect' ? '潜客' : null].filter(Boolean).join(' · ')}</span></span>
      : <span className="cell2"><span className="cell2-a one">{whoOf(i)}</span><span className="cell2-b">{i.guest_info?.phone ? fmtPhone(i.guest_info.phone) : '游客'}</span></span>) },
    { key: 'lines', label: '要什么', w: 200, value: (i) => (i.lines || []).map((l) => (l.product_id ? byId[l.product_id]?.model : l.model) || '').join(' '),
      render: (i) => <span className="deal-link"><InqPeek inq={i} byId={byId} catName={catName} /></span> },
    { key: 'owner_name', label: '跟单销售', w: 100, render: (i) => (i.owner_employee_id ? <EmpLink id={i.owner_employee_id} name={i.owner_name} /> : <span className="muted">—</span>) },
    { key: 'created_at', label: '什么时候', w: 130, render: (i) => dt(i.created_at) },
    { key: 'biz_no', label: '订单', w: 140, render: (i) => (i.deal_id ? <DealLink id={i.deal_id} no={i.biz_no} /> : '') },
    { key: 'want_on', label: '什么时候要', w: 110, render: (i) => (i.want_on ? dDate(i.want_on) : '') },
    { key: 'lost_reason', label: '没成交 / 无效原因', w: 150, value: (i) => i.lost_reason || i.invalid_reason || '' },
    { key: 'note', label: '备注', w: 180 },
  ];
  return (
    <>
      {!embedded && <div className="pagehead"><div><div className="eyebrow">Demandes</div>
        <h1>询单 <Info>询单 = 客户想要什么、还没成报价。游客、开了账号的大客户、外跑销售、热线、主管都从这里进。建了之后在「询单列表」点这张的「下推成报价」：客户档位定了（老客户、Repair / Retail）直接成报价，价格按档位自动带；新客户要定 Wholesale 的交审批。改价、特价还是中方定。</Info> <RuleGear anchor="inquiry-rules" title="询单规则" ids={['inq.fast_min', 'inq.push_hours']} /> <ScopeChip kind="own" /></h1></div>
        <PeriodBar p={P}><button type="button" className="btn primary" title="新客户才从这里进：先建潜客，接着填他要什么。老客户直接在「订单」里点「＋新订单」。" onClick={() => setNewP(true)}><Icon name="userplus" size={16} /> 新客户（潜客）</button></PeriodBar></div>}
      {!embedded && <div className="inq-sum"><SumBar items={[
        { k: '询单', v: qty(rows0.length), unit: '张', tip: '按建询单的日期算，时间段就是右上角选的那段', on: !sysF, onClick: () => setSysF('') },
        { k: '成交', v: qty(sysN.won), unit: '张', tone: sysN.won ? 'green' : null, on: sysF === 'won', onClick: () => setSysF(sysF === 'won' ? '' : 'won') },
        { k: '没成交', v: qty(sysN.lost), unit: '张', on: sysF === 'lost', onClick: () => setSysF(sysF === 'lost' ? '' : 'lost') },
        { k: '还在跟', v: qty(sysN.open), unit: '张', tone: sysN.open ? 'amber' : null, on: sysF === 'open', onClick: () => setSysF(sysF === 'open' ? '' : 'open') },
        { k: '成交率', v: rows0.length - sysN.void ? `${Math.round(sysN.won / (rows0.length - sysN.void) * 100)}%` : '—', tip: '成交 ÷（询单 − 作废）' },
      ]} /><Fold open={kpi} onClick={() => setKpi(!kpi)} label="指标明细：成交率 / 出价速度 / 按人看" /></div>}
      {!embedded && kpi && <MetricStrip tag={tag} ids={['inq.win', 'inq.fast']} from={P.from} to={P.to} people={peopleCfg} />}
      {tab === 'new' && <div className="row" style={{ margin: '4px 0 8px' }}><button type="button" className="btn sm ghost" onClick={() => setTab('list')}>← 回到询单列表</button></div>}
      {tab === 'new' && <div className="card">
        {done && <div className="card-b inq-done">✓ 询单已提交，单号 <b className="mono">{done.iq_no}</b>。下一步：在「询单列表」点这张的「下推成报价」。
          <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}><CopyInq text={done.text} /><button type="button" className="btn sm" onClick={() => setVisitFor(done)}>顺便记一次拜访</button><button type="button" className="btn sm ghost" onClick={() => { setDone(null); setTab('list'); }}>看询单列表 →</button></div></div>}
        <div className="card-b" style={{ paddingBottom: 0 }}><WipBar w={W} kind="inquiry" what={data.customers.find((c) => c.id === cust)?.name} /></div>
        <div className="card-b row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <div className="grow" style={{ maxWidth: 460 }}><CustomerSelect onlyActive={false} customers={own} value={cust} onChange={setCust} /></div>
          {hasAny(role, ['sales', 'recycler']) && role !== 'admin' && <Info>这里只列你名下的客户（主管：你手下人的客户）。</Info>}
        </div>
        <div className="card-b" style={{ paddingTop: 0 }}><WantLines cat={data} lines={lines} onChange={setLines} id="inq-lines" /></div>
        <div className="card-b form-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(270px, 1fr))', gap: '10px 18px', alignItems: 'end' }}>
          <div className="field"><label>什么时候要</label><DatePicker value={wantOn} onChange={setWantOn} /></div>
          <div className="field"><label>Yango 运费 <Info>默认客户付。只有单特别大才由我们付；客户自己来拿就没有运费。</Info></label><OptChoice optKey="inq_yango" title="Yango 运费谁付" options={YANGO} value={yango} onChange={setYango} /></div>
          <div className="field"><label>Wave 手续费</label><OptChoice optKey="inq_wave" title="Wave 手续费谁付" options={WAVE} value={wave} onChange={setWave} /></div>
          <div className="field"><label>备注</label><input className="in" value={note} onChange={(e) => setNote(e.target.value)} /></div>
          <div className="field"><div className="row" style={{ gap: 6 }}><button type="button" className="btn primary grow" disabled={!ok} title={ok ? "" : !cust ? "还差：先选客户" : "还差：加型号并填需求数量"} onClick={submit}>提交询单</button><Info>询单不带价、不预占库存。提交后在「询单列表」点「下推成报价」：价格按客户档位自动带；之后接着「确认客户 → 下推找货 → 发销售单给客户确认」。新客户要定 Wholesale 的先交审批。</Info></div></div>
        </div>
      </div>}
      {tab === 'list' && <div className="card">
        <div className="light-wrap"><div className="row light-bar">
          <button type="button" className={`chip ${!sysF ? 'on' : ''}`} onClick={() => setSysF('')}>全部 <b>{rows0.length}</b></button>
          {Object.entries(INQ_SYS).map(([k, [l, tone]]) => <button type="button" key={k} className={`chip ${sysF === k ? 'on' : ''}`} onClick={() => setSysF(sysF === k ? '' : k)}><Pill tone={tone}>{l}</Pill> <b>{sysN[k]}</b></button>)}
        </div></div>
        <Grid id="inquiries" columns={cols} rows={rows} empty={sysF ? `这段时间没有「${INQ_SYS[sysF][0]}」的询单` : '还没有询单'}
          tools={<label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} />只看我跟的</label>}
          rowActions={[
            { label: '转成报价（定价）', tone: 'primary', when: (i) => role === 'admin' && ['new', 'contacted'].includes(i.status), run: (i) => setConv(i) },
            // 602（12-10 Frank）：谁建的都能往下推，不用等中方；Wholesale / S 新客户要审批（604 / 605）
            { label: '下推成报价', tone: 'primary', when: (i) => role !== 'admin' && ['new', 'contacted'].includes(i.status) && !pendingOf(i), run: (i) => setConv(i) },
            { label: '批 / 不批', tone: 'primary', when: (i) => role !== 'admin' && data.canQ && pendingOf(i), run: (i) => setConv(i) },
            { label: '看要什么', when: (i) => !['new', 'contacted'].includes(i.status) || (role !== 'admin' && pendingOf(i) && !data.canQ), run: (i) => setConv(i) },
            { label: '复制到 WhatsApp 群', run: (i) => copyInq(i) },
            { label: '联系过了', when: (i) => i.status === 'new', run: (i) => mark(i, 'contacted') },
            { label: '没成交', when: (i) => ['new', 'contacted', 'quoted'].includes(i.status), run: (i) => setLost({ i, reason: '' }) },
            { label: '无效', when: (i) => role === 'admin' && ['new', 'contacted', 'lost'].includes(i.status), run: (i) => setInv({ i, reason: '' }) },
            { label: '恢复', when: (i) => role === 'admin' && ['invalid', 'lost'].includes(i.status) && !i.deal_id, run: (i) => voidInq(i, 'restore') },
          ]} />
      </div>}
      {conv && <ConvertModal inq={data.list.find((x) => x.id === conv.id) || conv} canQ={data.canQ} catalog={data.catalog} categories={data.categories} onClose={() => setConv(null)} />}
      {why && <Modal title={`${why.name} · 没成交 ${why.lost} 张的原因`} onClose={() => setWhy(null)} footer={<button type="button" className="btn" onClick={() => setWhy(null)}>关闭</button>}>
        <div className="stack" style={{ gap: 6 }}>{Object.entries(why.why).sort((a, b) => b[1] - a[1]).map(([k, v]) => <div key={k} className="row" style={{ gap: 8 }}><span className="grow">{k}</span><b>{v}</b><span className="muted small">{Math.round((v / why.lost) * 100)}%</span></div>)}
          <button type="button" className="linkbtn" style={{ alignSelf: 'flex-start' }} onClick={() => { setWho(why.id); setTab('list'); setWhy(null); }}>去列表看他的询单 ›</button></div></Modal>}
      {lost && <Modal title={`没成交 · ${lost.i.iq_no}`} onClose={() => setLost(null)} footer={<><button type="button" className="btn" onClick={() => setLost(null)}>取消</button><button type="button" className="btn primary" onClick={() => (lost.reason ? mark(lost.i, 'lost', lost.reason) : toast('选一个原因', 'err'))}>记为没成交</button></>}>
        <div className="stack"><div className="small muted">为什么没成？以后看「询单转化」和客户档案用。{lost.i.status === 'quoted' ? '已经转成报价的，请到订单里作废那张单（这里会自动跟着变成没成交）。' : ''}</div>
          <OptNote optKey="inq_lost" title="询单没成交的原因" options={LOST} value={lost.reason} onChange={(v) => setLost({ ...lost, reason: v })} /></div>
      </Modal>}
      {inv && <Modal title={`无效 · ${inv.i.iq_no}`} risk="yellow" onClose={() => setInv(null)} footer={<><button type="button" className="btn" onClick={() => setInv(null)}>取消</button><button type="button" className="btn primary" onClick={() => (inv.reason ? voidInq(inv.i, 'invalid', inv.reason) : toast('选一个原因', 'err'))}>标成无效</button></>}>
        <div className="stack"><div className="small muted">无效 = 这张根本不算询单（刷单、重复、测试、填错），不算进转化率。真想买但没成的，用「没成交」。标错了可以恢复。</div>
          <OptNote optKey="inq_invalid" title="询单无效的原因" options={INVALID} value={inv.reason} onChange={(v) => setInv({ ...inv, reason: v })} /></div>
      </Modal>}
      {visitFor && <VisitModal initCust={visitFor.cust} linkInq={visitFor.id} onClose={() => setVisitFor(null)} />}
      {newP && <ProspectModal onClose={() => setNewP(false)} onDone={(x) => { try { sessionStorage.setItem('la9s.quote.customer', x.id); } catch { /* */ } go('quote/new'); }} />}
    </>
  );
}

// 一张询单的弹窗（点询单号 / 工具条都开它），按身份和状态给不同的按钮：
//  中方：看一眼、价格可改、客户档位没定的顺手定 → 转成报价（有人在等审批时也能退回）
//  员工（602）：下推成报价 —— 档位定了的直接成；没定的选 Repair / Retail 直接成，选 Wholesale 交审批（604 / 605）
//  审批人：批（定档 + 成报价）/ 不批（写原因）
//  其他：只看
function ConvertModal({ inq, canQ, catalog, categories, onClose }) {
  const { org, role, toast, refresh, go } = useApp();
  const cfg = useGateCfg();
  const byId = useMemo(() => Object.fromEntries(catalog.map((p) => [p.id, p])), [catalog]);
  const admin = role === 'admin';
  const open = ['new', 'contacted'].includes(inq.status);
  const pending = pendingOf(inq);
  const okTier = tierOk(inq);
  const mode = !open ? 'view' : admin ? 'admin' : pending ? (canQ ? 'decide' : 'wait') : 'push';
  const { data: auto } = useData(async () => {
    if (!inq.customer_id || !seesPrice(role)) return {};
    const ids = (inq.lines || []).map((l) => l.product_id).filter(Boolean);
    if (!ids.length) return {};
    const rs = await call(role, `select p.id, app.tier_price_staff(p.id, $1, 'XOF') as price from app.products p where p.id = any($2::uuid[])`, [inq.customer_id, ids]).catch(() => []);
    return Object.fromEntries(rs.map((r) => [r.id, r.price == null ? null : Number(r.price)]));
  }, [inq.id, org]);
  const [px, setPx] = useState({});
  const wantDefault = inq.push_req_tier || inq.tier_wanted || (!inq.customer_id ? ({ REPAIR: 'REPAIR', RETAIL: 'RETAIL', WHOLESALE: 'WHOLESALE' }[String(inq.guest_info?.level || '').toUpperCase()] || '') : '');
  const [tier, setTier] = useState(wantDefault);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const needTier = open && !okTier && mode !== 'wait';
  const tierOpts = (admin ? ['S', 'WHOLESALE', 'RETAIL', 'REPAIR'] : ['REPAIR', 'RETAIL', 'WHOLESALE']).map((t) => [t, TIERS[t]]);
  const toApprove = mode === 'push' && needTier && tier === 'WHOLESALE' && !canQ;
  const rows = (inq.lines || []).map((l, i) => ({ ...l, _i: i, p: byId[l.product_id], cat: l.product_id ? byId[l.product_id]?.category : (categories.find((c) => c.id === l.category_id)?.name || '') }));
  const priceOf = (r) => (px[r._i] !== undefined ? px[r._i] : (auto?.[r.product_id] ?? ''));
  const total = rows.reduce((a, r) => a + N(priceOf(r)) * N(r.qty), 0);
  const done = (id, msg) => { toast(msg); refresh(); onClose(); if (id) go('deal/' + id); };
  const run = async (fn) => { if (busy) return; setBusy(true); try { await fn(); } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); } };
  const goConv = () => run(async () => {
    if (needTier && !tier) throw new Error('VALIDATION: 先选这个客户的档位');
    const prices = rows.filter((r) => px[r._i] !== undefined && px[r._i] !== '' && N(px[r._i]) !== N(auto?.[r.product_id])).map((r) => ({ idx: r._i, price: N(px[r._i]), note: '询单定价' }));
    const [{ id }] = await call(role, `select app.inquiry_convert($1,$2,$3) as id`, [inq.id, JSON.stringify(prices), needTier ? tier : null]);
    done(id, '已转成报价，建单的人会看到「价格出来了」');
  });
  const goPush = () => run(async () => {
    if (needTier && !tier) throw new Error('VALIDATION: 先选这个客户的档位');
    const [{ r }] = await call(role, `select app.inquiry_push($1,$2,$3) as r`, [inq.id, needTier ? tier : null, note.trim() || null]);
    if (r.state === 'pending') done(null, `已提交审批，等 ${whoApproves(cfg, 'quote')} 批；批了你这里会出现「价格出来了」`);
    else done(r.deal_id, '已成报价，接着确认客户 → 下推找货');
  });
  const decide = (ok) => run(async () => {
    if (!ok && !note.trim()) throw new Error('VALIDATION: 不批要写原因');
    const [{ id }] = await call(role, `select app.inquiry_push_decide($1,$2,$3,$4) as id`, [inq.id, ok, ok ? (tier || null) : null, note.trim() || null]);
    if (ok) done(id, '已批：档位定好，转成了报价'); else done(null, '已退回，提交的人那里有提醒');
  });
  const title = mode === 'admin' ? '转成报价' : mode === 'push' ? '下推成报价' : mode === 'decide' ? '审批' : '询单';
  const footer = (
    <>{mode === 'view' || mode === 'wait' ? <button type="button" className="btn" onClick={onClose}>关闭</button> : <button type="button" className="btn" onClick={onClose}>取消</button>}
      <span className="grow" />
      {seesPrice(role) && open && mode !== 'wait' && total > 0 && <span className="small muted">合计 {money(total)} XOF</span>}
      {mode === 'admin' && pending && <button type="button" className="btn" disabled={busy} onClick={() => decide(false)}>不批（退回）</button>}
      {mode === 'admin' && <button type="button" className="btn primary" disabled={busy} onClick={goConv}>{busy ? '处理中…' : '转成报价'}</button>}
      {mode === 'push' && <button type="button" className="btn primary" disabled={busy || (needTier && !tier)} title={!busy && needTier && !tier ? '还差：选档位' : ''} onClick={goPush}>{busy ? '处理中…' : toApprove ? `提交审批（${whoApproves(cfg, 'quote')}批）` : '下推成报价'}</button>}
      {mode === 'decide' && <><button type="button" className="btn" disabled={busy} onClick={() => decide(false)}>不批</button><button type="button" className="btn primary" disabled={busy || !tier} title={!busy && !tier ? '还差：选档位' : ''} onClick={() => decide(true)}>{busy ? '处理中…' : `批：定 ${TIERS[tier] || '…'} 并成报价`}</button></>}
    </>);
  return (
    <Modal wide title={`${title} · ${inq.iq_no}`} onClose={onClose} footer={footer}>
      <div className="stack">
        <div className="kv-row"><span><Pill tone={INQ_SOURCE[inq.source][1]}>{INQ_SOURCE[inq.source][0]}</Pill> <Pill tone={INQ_STATUS[inq.status][1]}>{INQ_STATUS[inq.status][0]}</Pill></span>
          <span>客户 {inq.customer_id ? <CustLink id={inq.customer_id} name={inq.customer_name} /> : <b>{whoOf(inq)}</b>}{!inq.customer_id && inq.guest_info?.phone ? ` · ${fmtPhone(inq.guest_info.phone)}` : ''}{inq.guest_info?.city ? ` · ${inq.guest_info.city}` : ''}</span>
          {inq.customer_id ? <span className="small muted">档位 <TierPill tier={inq.tier} empty="没定" />{!okTier ? <span className="pill amber" style={{ marginLeft: 6 }}>还没定</span> : null}</span> : <span className="pill amber">游客 · 自报 {GUEST_LEVELS.find((x) => x.v === inq.guest_info?.level)?.l.split(' · ')[0] || '没填'}</span>}
          <span className="small muted">{dt(inq.created_at)}</span>{inq.deal_id && <span>订单 <DealLink id={inq.deal_id} no={inq.biz_no} /></span>}</div>
        {pending && <div className="banner info">⏳ {dt(inq.push_req_at)} 提交了审批：想定 <TierPill tier={inq.push_req_tier} />{inq.push_req_note ? `（${inq.push_req_note}）` : ''}，等 {whoApproves(cfg, 'quote')} 批。<GateGear /></div>}
        {inq.push_dec_ok === false && open && !pending && <div className="banner warn loss-bar">上次审批没过：{inq.push_dec_note || '—'}。可以改个档位再推。</div>}
        {needTier && <div className="field req"><label>这个客户的档位 <Info>Repair shop、Retail shop 选了就直接成报价，不用评（新客户第一次出货要批）。Wholesale shop 要 {whoApproves(cfg, 'quote')} 批，批之前按 Repair 价。S 档只有中方能给。</Info></label>
          <Choice value={tier} onChange={setTier} options={tierOpts} flat />
          {mode === 'push' && tier === 'WHOLESALE' && !canQ && <span className="hint">选了 Wholesale：点下面「提交审批」，{whoApproves(cfg, 'quote')}那里会有提醒，批了自动成报价。</span>}</div>}
        {(toApprove || mode === 'decide' || (mode === 'admin' && pending)) && <div className="field"><label>{mode === 'push' ? '说明（给批的人看，可不填）' : '说明（不批要写原因）'}</label><input className="in" value={note} onChange={(e) => setNote(e.target.value)} placeholder={mode === 'push' ? '例：两个档口，月拿货 600 片左右' : '例：先按 Retail 做两个月再看'} /></div>}
        {inq.note && <div className="hint">备注：{inq.note}</div>}
        <Grid id="inq-conv" noTools rows={rows} rowKey={(r) => String(r._i)} columns={[
          { key: 'code', label: '编码', w: 80, mono: true, value: (r) => r.p?.code || '没编码', render: (r) => r.p?.code || <Pill tone="amber">没编码</Pill> },
          { key: 'cat', label: '种类', w: 100 },
          { key: 'model', label: '型号', w: 150, value: (r) => r.p?.model || r.model, render: (r) => (r.p ? <><ModelLink id={r.product_id} model={r.p.model} />{r.p.variant ? <span className="pill blue" style={{ marginLeft: 6 }}>{r.p.variant}</span> : null}</> : <span>{r.model}{r.grade ? ` · ${r.grade}` : ''}{r.note ? <span className="small muted"> · {r.note}</span> : null}</span>) },
          { key: 'qty', label: '要几片', w: 70, type: 'number', render: (r) => qty(r.qty) },
          { key: 'avail', label: '可售', w: 80, value: (r) => (r.p ? N(r.p.avail) : null), render: (r) => (!r.p ? '—' : hideQty(role) ? (([, t, c]) => <span className={`pill ${c}`}>{t}</span>)(stockLevel(r.p.avail)) : N(r.p.avail) >= N(r.qty) ? qty(r.p.avail) : <span className="red-t2">{qty(r.p.avail)}</span>) },
          ...(seesPrice(role) ? [
            { key: 'price', label: admin ? '单价' : '单价（按档位）', w: 130, type: 'money', value: (r) => priceOf(r), render: (r) => (r.p ? (priceOf(r) !== '' ? <>{money(priceOf(r))}{px[r._i] !== undefined && N(px[r._i]) !== N(auto?.[r.product_id]) ? <span className="pill amber" style={{ marginLeft: 6 }}>中方改价</span> : null}</> : <span className="muted">没价</span>) : <span className="muted">没编码，转成报价后再处理</span>),
              ...(mode === 'admin' ? { edit: (r) => (r.p ? { type: 'number', value: priceOf(r), onChange: (v) => setPx((x) => ({ ...x, [r._i]: String(v ?? '').replace(/[^\d.]/g, '') })) } : null) } : {}) }] : []),
        ]} />
        {mode === 'admin' && <div className="small muted">点「转成报价」= 生成一张报价（订单号 CISO…），价格按上面的；欠款 / 亏钱这些审批照旧会拦。之后热线、主管或这个客户的归属销售接着确认客户、下推找货。<Assumed>客户账号自己下的询单也先到这里过你一眼（方案 A）；没编码的行会带进报价里当「补录需求」，不算钱。</Assumed></div>}
        {mode === 'push' && <div className="small muted">下推 = 生成一张报价，价格按客户档位自动带（改价、特价还是中方定）。{needTier ? '' : '这个客户档位已经定了，直接成报价。'}{inq.customer_id && inq.cust_status !== 'active' ? ' 新客户第一次出货要批。' : ''}</div>}
      </div>
    </Modal>);
}

// 待办里的两块: 中方「新询单」; 建单的人「价格出来了」
export function InquiryTodo() {
  const { org, role, go, tick, refresh } = useApp();
  const { data } = useData(async () => {
    const [me] = await call(role, `select app.current_employee($1) as id`, [org]).catch(() => [{}]);
    const list = await q(`select i.id, i.iq_no, i.status, i.source, i.created_at, i.deal_id, i.seen_at, i.owner_employee_id, i.guest_info, c.name as customer_name, d.biz_no,
        (select m.employee_id from app.members m where m.user_id = i.created_by and m.org_id = i.org_id limit 1) as creator_emp
      from app.inquiries i left join app.customers c on c.id = i.customer_id left join app.deals d on d.id = i.deal_id
      where i.org_id = $1 and (i.status in ('new','contacted') or (i.status = 'quoted' and i.seen_at is null)) order by i.created_at`, [org]);
    const stale = await call(role, `select * from app.inq_stale($1)`, [org]).catch(() => []);   // 621：没人跟进的（同侧栏红块）
    return { list, me: me?.id || null, stale };
  }, [org, role, tick]);
  if (!data || !hasAny(role, ['admin', 'manager', 'sales_manager', 'hotline', 'sales'])) return null;
  const fresh = data.list.filter((i) => ['new', 'contacted'].includes(i.status));
  const priced = data.list.filter((i) => i.status === 'quoted' && (role === 'sales' ? (!data.me || i.owner_employee_id === data.me || i.creator_emp === data.me) : role !== 'admin'));
  const seen = async (i) => { await call(role, `select app.inquiry_mark($1,'seen')`, [i.id]).catch(() => {}); refresh(); go('deal/' + i.deal_id); };
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="card-h"><h2>询单</h2><Pill tone={fresh.length ? 'red' : 'gray'}>{fresh.length} 张还没下推</Pill>{priced.length > 0 && <Pill tone="blue">{priced.length} 张价格出来了</Pill>}
        <span className="grow" /><button type="button" className="btn sm" onClick={() => go('inquiry')}>去询单页 →</button></div>
      {(fresh.length > 0 || priced.length > 0 || data.stale.length > 0) ? <div className="card-b stack" style={{ gap: 4 }}>
        {data.stale.map((i) => <div key={'s' + i.id} className="row small" style={{ gap: 8 }}><Pill tone="red">{i.kind === 'new' ? `${fmtMin(i.mins)}没人联系` : `联系后 ${fmtMin(i.mins)}没下推`}</Pill><InqLink id={i.id} no={i.iq_no} /><span>{i.who}</span><span className="muted">{i.owner_name || '没挂人'}</span></div>)}
        {priced.map((i) => <div key={i.id} className="row small" style={{ gap: 8 }}><Pill tone="blue">价格出来了</Pill><InqLink id={i.id} no={i.iq_no} /><span>{i.customer_name || i.guest_info?.contact}</span><span className="grow" /><button type="button" className="btn sm primary" onClick={() => seen(i)}>打开报价 {i.biz_no} →</button></div>)}
        {fresh.filter((i) => !data.stale.some((x) => x.id === i.id)).slice(0, 6).map((i) => <div key={i.id} className="row small" style={{ gap: 8 }}><Pill tone={INQ_STATUS[i.status][1]}>{INQ_STATUS[i.status][0]}</Pill><InqLink id={i.id} no={i.iq_no} /><Pill tone={INQ_SOURCE[i.source][1]}>{INQ_SOURCE[i.source][0]}</Pill><span>{i.customer_name || i.guest_info?.contact}</span><span className="muted">{dt(i.created_at)}</span></div>)}
        {fresh.length > 6 && <div className="small muted">…还有 {fresh.length - 6} 张，去询单页看</div>}
      </div> : <div className="card-b small muted">没有等处理的询单。</div>}
    </div>);
}
// 选项设置页读默认值（11-28）
regBase('inq_invalid', () => INVALID);
regBase('inq_lost', () => LOST);
regBase('inq_wave', () => WAVE);
regBase('inq_yango', () => YANGO);
