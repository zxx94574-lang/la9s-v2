import ScopeChip from '../components/ScopeChip.jsx';
import SumBar from '../components/SumBar.jsx';
import { MetricStrip } from '../components/Metric.jsx';
import { readIntent, useIntent } from '../components/MobileSheet.jsx';
import { RuleGear } from '../components/Rules.jsx';
import React, { useEffect, useMemo, useState } from 'react';
import { sumMargin, MarginPill, useMarginRules } from '../components/Margin.jsx';
import { q, myUid } from '../db/client.js';
import * as Q from '../db/queries.js';
import { TierPill, Light, useApp, useData, Pill, useOutside, usePeriod, PeriodBar } from '../components/ui.jsx';
import { call } from '../db/client.js';
import { friendlyError, dDate, today } from '../lib/format.js';
import { ModelLink, CustLink, DealLink, DealPeek, setPeekHighlight } from '../components/Archives.jsx';
import Grid from '../components/Grid.jsx';

import { STATUS, TIERS, seesPrice, can, hasAny, dealLight, stuckOf, LIGHT_LABEL, STEPS, reachedStep, dealPay } from '../lib/domain.js';
import { money, qty, dt } from '../lib/format.js';

const GROUPS = [['', '全部状态'], ['open', '进行中'], ['quoted,hotline_ok', '只报价'], ['picking,picked', '找货中'], ['ordered', '待客户确认'], ['confirmed,reviewed', '待复检 / 待出库'], ['partial,shipped', '已出库'], ['unpaid', '已出库未收清'], ['cancelled', '已作废']];

const PAY_LABEL = { paid: '已付清', partial: '付了一部分', unpaid: '没付', none: '还没出库' };
export default function Orders() {
  const { org, go, role, toast, refresh } = useApp();
  // 看板上点某个颜色跳过来: 带时间段 + 灯色 (一次性)
  const [jump] = useState(() => { try { const j = JSON.parse(sessionStorage.getItem('la9s.orders.jump')); sessionStorage.removeItem('la9s.orders.jump'); return j; } catch { return null; } });
  const P = usePeriod('orders', 'month', jump?.from ? (jump.pk && jump.pk !== 'custom' ? { period: jump.pk } : { period: 'custom', custom: [jump.from, jump.to] }) : null);   // 11-25: 默认本月；智能搜索带 pk 就点亮对应按钮
  const [stepF, setStepF] = useState(jump?.step || '');   // 11-20: 规则参数「看卡在这一步的单」跳过来
  const { period, custom, setPeriod, setCustom } = P;
  const { from, to } = P;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [tier, setTier] = useState('');
  const [grp, setGrp] = useState('');
  const [light, setLight] = useState(jump?.light || '');   // 三色灯筛选
  const ref = useOutside(open, () => setOpen(false));
  // 12-15 Frank：询单并进「订单」入口（侧栏一个入口，顶上页签 订单 / 询单）；「已作废」页签并进「已取消」按钮
  const tab = 'all';
  useEffect(() => { if (readIntent('o:inq')) go('inquiry'); else if (readIntent('o:void')) setLight('cancelled'); else readIntent('o:all'); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  useIntent(['o:all', 'o:inq', 'o:void'], (k) => { if (k === 'o:inq') go('inquiry'); else if (k === 'o:void') setLight('cancelled'); });   // 618：「出库单 / BL」页签拿掉了（发货日期 / BL 号是订单表里的列）   // 11-26 手机「订单」卡片点进来直接到对应页签
  const { data } = useData(() => q(Q.orders, [org, from, to]), [org, from, to]);
  // 229 (Frank 11-11): 筛选条 —— 客户 / 档位 / 机型 / 付款, 可叠加; 「按机型看」给出片数和金额; 可存成筛选方案
  const olinesRaw = useData(() => q(Q.orderLines, [org, from, to]), [org, from, to]).data;
  const olines = useMemo(() => olinesRaw || [], [olinesRaw]);
  const [fcust, setFcust] = useState(jump?.cust ? [jump.cust] : []); const [ftier, setFtier] = useState(jump?.tier ? [jump.tier] : []); const [fmodel, setFmodel] = useState(jump?.model ? [jump.model] : []); const [fpay, setFpay] = useState(jump?.pay ? [jump.pay] : []); const [fcat, setFcat] = useState(jump?.cat || ''); const [femp, setFemp] = useState(jump?.emp || ''); const [fromAsk, setFromAsk] = useState(!!jump?.ask);   // 507: 档案「共 N 张」/ 指令「去做」跳过来带客户 / 机型
  // 507: 已经在订单总览, 又从档案「共 N 张」/ 指令跳过来 → 照样换筛选
  useEffect(() => { const f = () => { let j = null; try { j = JSON.parse(sessionStorage.getItem('la9s.orders.jump')); sessionStorage.removeItem('la9s.orders.jump'); } catch { /* ignore */ } if (!j) return;
    if (j.ask) { setFcust(j.cust ? [j.cust] : []); setFmodel(j.model ? [j.model] : []); setFcat(j.cat || ''); setFemp(j.emp || ''); setFromAsk(true); setLight(j.light || ''); setStepF(j.step || ''); setText(''); setFtier(j.tier ? [j.tier] : []); setFpay(j.pay ? [j.pay] : []); }
    else { if (j.cust) setFcust([j.cust]); if (j.model) setFmodel([j.model]); }
    if (j.from) { if (j.pk && j.pk !== 'custom') setPeriod(j.pk); else { setPeriod('custom'); setCustom([j.from, j.to]); } } };
    window.addEventListener('la9s-orders-jump', f); return () => window.removeEventListener('la9s-orders-jump', f); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const [mode, setMode] = useState('orders');
  const [gridShown, setGridShown] = useState(null);   // 表格里筛出来的行 + 机型条件 → 「按机型看」跟着同一套筛选
  const curFilter = { period, custom: period === 'custom' ? custom : null, light, fcust, ftier, fmodel, fpay, mode, text };
  const applyScheme = (f) => { if (f.period) setPeriod(f.period); if (f.period === 'custom' && f.custom) setCustom(f.custom); setLight(f.light || ''); setFcust(f.fcust || []); setFtier(f.ftier || []); setFmodel(f.fmodel || []); setFpay(f.fpay || []); setMode(f.mode || 'orders'); setText(f.text || ''); setTier(''); setGrp(''); };
  const catDeals = useMemo(() => new Set(olines.filter((l) => l.category === fcat).map((l) => l.deal_id)), [olines, fcat]);
  const catNames = useMemo(() => [...new Set(olines.map((l) => l.category).filter(Boolean))], [olines]);
  const modelDeals = useMemo(() => new Set(olines.filter((l) => fmodel.includes(l.model)).map((l) => l.deal_id)), [olines, fmodel]);
  // 613：金蝶列只中方 / 财务看；金蝶期初欠款本来就在金蝶里 = 已录
  const kdRole = hasAny(role, ['admin', 'finance']);
  const kdRaw = useData(() => (kdRole ? q(Q.dealKd, [org]) : Promise.resolve([])), [org, kdRole]).data;
  const kdMap = useMemo(() => new Map((kdRaw || []).map((r) => [r.deal_id, r.kd])), [kdRaw]);
  const kdOf = (d) => (d.kind === 'opening' ? 'done' : kdMap.get(d.id) || '');
  const KD = { todo: ['未录', 'amber'], done: ['已录', 'green'], diff: ['有差异', 'red'] };
  const [sel, setSel] = useState(() => new Set());
  // 待收款超期：现金客户（没设账期）过了出库当天，有账期的过了账期天数
  const overdue = (d) => { if (dealLight(d) !== 'unpaid') return false; const s0 = dDate(d.first_shipped_at || d.created_at); if (!s0) return false; const due = new Date(s0 + 'T00:00:00Z'); due.setUTCDate(due.getUTCDate() + Number(d.credit_days || 0)); return due.toISOString().slice(0, 10) < today(); };
  const rows = useMemo(() => (data || []).filter((d) => {
    if (d.biz_line === 'fob') return false;   // 647（Frank 12-21）：订单页只放本地的；FOB 的（金蝶人民币期初欠款）在 FOB 页
    if (stepF) { if (d.status === 'cancelled' || STEPS[reachedStep(d) + 1]?.key !== stepF) return false; }
    // 12-15 Frank：金蝶期初欠款不算进订单的状态数，单独一个「期初欠款」按钮
    if (light === 'opening') { if (d.kind !== 'opening') return false; } else if (d.kind === 'opening') return false;
    if (light === 'kdtodo') { if (d.status === 'cancelled' || kdOf(d) !== 'todo') return false; }
    else if (light === 'opening') { /* 上面已筛 */ }
    else if (light) { if (dealLight(d) !== light) return false; } else if (d.status === 'cancelled' && grp !== 'cancelled') return false;   // 作废的单默认在「已作废」页签; 选了红灯就显示
    if (tier && d.tier !== tier) return false;
    if (fcust.length && !fcust.includes(d.customer_id)) return false;
    if (ftier.length && !ftier.includes(d.tier)) return false;
    if (fpay.length && !fpay.includes(dealPay(d))) return false;
    if (fmodel.length && !modelDeals.has(d.id)) return false;
    if (fcat && !catDeals.has(d.id)) return false;
    if (femp && d.owner_employee_id !== femp) return false;
    if (grp === 'open' && ['shipped', 'cancelled'].includes(d.status)) return false;
    if (grp === 'unpaid' && !(['partial', 'shipped'].includes(d.status) && Number(d.due) > 0)) return false;
    if (grp && !['open', 'unpaid'].includes(grp) && !grp.split(',').includes(d.status)) return false;
    if (text) { const t = text.toUpperCase(); if (![d.biz_no, d.customer_name, d.customer_code, d.city, d.quote_no, d.so_no].some((x) => String(x || '').toUpperCase().includes(t))) return false; }
    return true;
  }), [data, text, tier, grp, light, fcust, ftier, fpay, fmodel, modelDeals, stepF, fcat, catDeals, femp, kdMap]);   // eslint-disable-line react-hooks/exhaustive-deps
  const price = seesPrice(role);
  const mRows = useData(() => (role === 'admin' ? call(role, `select deal_id, qty, revenue, cost, profit, cost_missing, cost_goods, sale, returned, adjust, freight, fee from app.margin_rows($1)`, [org]) : Promise.resolve([])), [org, role]).data;
  const margins = useMemo(() => { const by = {}; for (const r of mRows || []) (by[r.deal_id] ||= []).push(r); return Object.fromEntries(Object.entries(by).map(([k, v]) => [k, sumMargin(v)])); }, [mRows]);
  const { lowPct: mLow } = useMarginRules();
  const catsOf = useMemo(() => { const m = new Map(); for (const l of olines) { if (!l.category) continue; const set = m.get(l.deal_id) || new Set(); set.add(l.category); m.set(l.deal_id, set); } return new Map([...m].map(([k, v]) => [k, [...v].join(' / ')])); }, [olines]);
  const shipDue = (d) => (d.planned_ship_date && ['confirmed', 'reviewed', 'partial'].includes(d.status) && dDate(d.planned_ship_date) <= today() ? (dDate(d.planned_ship_date) < today() ? '过期未出库' : '今天该出库') : '');
  const cols = [
    { key: 'biz_no', label: '订单号', w: 150, render: (d) => <b><DealLink id={d.id} no={d.biz_no} /></b> },
    { key: 'created_at', label: '创建时间', w: 130, render: (d) => dt(d.created_at) },
    // 575 (Frank 12-05)：订单表瘦身 —— 客户四列并一格、「卡在哪一步」并进单据阶段、种类 / 机型 / 型号数 / 件数 / 异价并成「订单明细」、付款 + 未收并成「收款」。
    // 并掉的列没删，默认收在「已隐藏的列」里，要按城市 / 档位 / 机型分组筛选时叫出来。客户档案那边不动。
    { key: 'customer_name', label: '客户', w: 240, value: (d) => [d.customer_name, d.customer_code, d.city, TIERS[d.tier]].filter(Boolean).join(' '),
      render: (d) => <span className="cell2"><span className="cell2-a one"><CustLink id={d.customer_id} name={d.customer_name} /> <TierPill tier={d.tier} /></span><span className="cell2-b">{[d.customer_code, d.city].filter(Boolean).join(' · ')}</span></span> },
    { key: 'customer_code', label: '客户编码', w: 70, hidden: true },
    { key: 'city', label: '城市', w: 100, hidden: true },
    { key: 'tier', label: '档位', w: 100, hidden: true, value: (d) => TIERS[d.tier], render: (d) => <TierPill tier={d.tier} /> },
    { key: 'light', label: '订单状态', w: 96, hidden: true, value: (d) => LIGHT_LABEL[dealLight(d)], render: (d) => <Light v={dealLight(d)} /> },
    { key: 'status', label: '单据阶段', w: 210, value: (d) => [d.status === 'quoted' && d.tier_pending ? '等中方定档' : '', stuckOf(d), STATUS[d.status].label, Number(d.price_req_n) > 0 ? '改价待批' : '', shipDue(d), overdue(d) ? '超账期' : '', Number(d.unsigned_photo_n) > 0 ? '签收照片没回' : ''].filter(Boolean).join(' '),
      render: (d) => { const [main, sub] = stuckOf(d).split(' · '); const done = main === '已完成'; const due = shipDue(d); return (
        <span className="cell2"><span className="cell2-a">{d.status === 'quoted' && d.tier_pending ? <Pill tone="red">等中方定档</Pill> : <Pill tone={STATUS[d.status].tone}>{done ? STATUS[d.status].label : main}</Pill>}
          {Number(d.price_req_n) > 0 && <Pill tone="red">改价待批</Pill>}{due && <Pill tone={due === '过期未出库' ? 'red' : 'amber'}>{due}</Pill>}
          {overdue(d) && <Pill tone="red">超账期</Pill>}{Number(d.unsigned_photo_n) > 0 && <Pill tone="amber">签收照片没回</Pill>}</span>
          {sub && <span className="cell2-b">{sub}</span>}</span>); } },
    { key: 'detail', label: '订单明细', w: 170, value: (d) => [catsOf.get(d.id), d.models, d.odd_price ? '异价单' : ''].filter(Boolean).join(' '),
      render: (d) => <span className="deal-link"><DealPeek id={d.id} label={`${qty(d.line_count)} 型号 · ${qty(['quoted', 'hotline_ok'].includes(d.status) ? d.qty_req : d.qty_supply)} 片`} />{d.odd_price && <Pill tone="amber" title="有行的单价偏离档位价超过设定比例（比例在「物料与定价」标题旁 ⚙ 里改）。原因和中方备注在操作记录里。">异价</Pill>}</span> },
    { key: 'odd', label: '异价', w: 70, hidden: true, value: (d) => (d.odd_price ? '异价单' : '正常') },
    { key: 'cats', label: '种类', w: 130, hidden: true, value: (d) => catsOf.get(d.id) || '', render: (d) => <span className="small">{catsOf.get(d.id) || ''}</span> },
    { key: 'models', label: '机型', w: 220, hidden: true, value: (d) => d.models || '', render: (d) => <span className="small" title={d.models || ''}>{d.models || ''}</span> },
    { key: 'line_count', label: '型号数', w: 60, hidden: true },
    { key: 'qty', label: '件数', w: 70, hidden: true, render: (d) => qty(['quoted', 'hotline_ok'].includes(d.status) ? d.qty_req : d.qty_supply) },
    // 618：原来「出库单 / BL」页签的东西
    { key: 'last_shipped_at', label: '发货日期', w: 110, type: 'date', value: (d) => dDate(d.last_shipped_at) || '', render: (d) => (d.last_shipped_at ? dDate(d.last_shipped_at) : '') },
    { key: 'bl_nos', label: 'BL 号', w: 150, hidden: true, value: (d) => d.bl_nos || '', render: (d) => <span className="small mono" title={d.bl_nos || ''}>{d.bl_nos || ''}</span> },
    ...(kdRole ? [{ key: 'kd', label: '金蝶', w: 80, value: (d) => KD[kdOf(d)]?.[0] || '', render: (d) => { const k = KD[kdOf(d)]; return k ? <Pill tone={k[1]}>{k[0]}</Pill> : <span className="muted small">没签收</span>; } }] : []),
    { key: 'pay', label: price ? '付款' : '收款', w: 100, hidden: !!price, value: (d) => PAY_LABEL[dealPay(d)], render: (d) => { const k = dealPay(d); return k === 'none' ? <span className="muted small">还没出库</span> : <Pill tone={k === 'paid' ? 'green' : k === 'partial' ? 'amber' : 'red'}>{PAY_LABEL[k]}</Pill>; } },
    ...(price ? [
      { key: 'amount', label: '金额', w: 110, render: (d) => money(d.amount, d.currency) },
      { key: 'due', label: '收款', w: 130, render: (d) => { const k = dealPay(d); return k === 'none' ? <span className="muted small">还没出库</span> : Number(d.due) > 0 ? <span className="cell2"><b style={{ color: 'var(--red)' }}>{money(d.due)}</b><span className="cell2-b">{k === 'partial' ? '付了一部分，还差' : '没付'}</span></span> : <Pill tone="green">已收清</Pill>; } },
    ] : []),
    // 328: 毛利只中方看 (已出库的才有; 成本出库时锁定, 事后变动已扣)
    ...(role === 'admin' ? [
      { key: 'm_profit', label: '毛利', w: 110, type: 'number', sum: true, value: (d) => margins[d.id]?.profit ?? null, render: (d) => { const m = margins[d.id]; return m && m.revKnown ? <span className={m.profit < 0 ? 'red-t2' : ''}>{money(Math.round(m.profit))}</span> : ''; } },
      { key: 'm_pct', label: '毛利率', w: 90, type: 'number', value: (d) => margins[d.id]?.pct ?? null, render: (d) => { const m = margins[d.id]; return m ? <MarginPill pct={m.pct} lowPct={mLow} missing={!m.revKnown} /> : ''; } },
    ] : []),
  ];
  const active = text || tier || grp || light;
  const anyF = fcust.length || ftier.length || fmodel.length || fpay.length || text;
  const custOpts = useMemo(() => { const m = new Map(); for (const d of data || []) m.set(d.customer_id, `${d.customer_name}${d.city ? ' · ' + d.city : ''}`); return [...m].sort((a, b) => a[1].localeCompare(b[1])); }, [data]);
  const modelOpts = useMemo(() => [...new Set(olines.map((l) => l.model).filter(Boolean))].sort().map((m) => [m, m]), [olines]);
  // 按机型看: 筛出来的这些单里, 每个机型卖了多少片、多少钱 (已出库 − 已退货, 按成交价)
  const byModel = useMemo(() => {
    const base = gridShown?.rows || rows; const fm = gridShown?.models || [];
    const ok = new Map(base.map((d) => [d.id, d])); const m = new Map();
    for (const l of olines) { const d = ok.get(l.deal_id); if (!d || !l.model) continue; if (fm.length && !fm.includes(String(l.model).toUpperCase())) continue; if (fcat && l.category !== fcat) continue;
      const pcs = Number(l.qty_shipped) - Number(l.qty_returned); const k = l.model + '|' + (l.category || '');
      const r = m.get(k) || { key: k, model: l.model, category: l.category, product_id: l.product_id, pcs: 0, amount: 0, req: 0, unmet: 0, deals: new Set(), custs: new Set() };
      r.pcs += pcs; r.amount += pcs * Number(l.unit_price || 0); r.req += Number(l.qty_req);
      if (d.status !== 'cancelled' && (!l.product_id || !['quoted', 'hotline_ok'].includes(d.status))) r.unmet += Math.max(0, Number(l.qty_req) - Number(l.qty_supply));   // 没满足 = 找完货以后，要的比给的多出来的（和「未满足需求」同一个算法）
      r.deals.add(l.deal_id); r.custs.add(d.customer_id); m.set(k, r); }
    return [...m.values()].map((r) => ({ ...r, deal_n: r.deals.size, cust_n: r.custs.size })).sort((a, b) => b.pcs - a.pcs);
  }, [rows, olines, gridShown, fcat]);
  // 12-17 Frank：「按客户看」—— 上面日期 + 筛选范围里，每位客户几张单、要了多少片、出了多少片、销售额、还欠多少；中方多看毛利 / 毛利率。
  // 销售员只看得到自己名下客户的单（账号范围，数据库定的），所以他看到的就是「我手底下客户」的总览。
  const byCust = useMemo(() => {
    const base = (gridShown?.rows || rows).filter((d) => d.kind !== 'opening' && d.status !== 'cancelled'); const m = new Map();
    for (const d of base) {
      const r = m.get(d.customer_id) || { id: d.customer_id, name: d.customer_name, code: d.customer_code, tier: d.tier, city: d.city, owner: d.owner_name || '', n: 0, req: 0, pcs: 0, amount: 0, due: 0, fx: 0, profit: 0, known: 0, miss: 0, last: '' };
      r.n += 1; if (d.currency === 'XOF') r.due += Number(d.due || 0); else r.fx += 1;
      if (String(d.created_at) > r.last) r.last = String(d.created_at);
      const mg = margins[d.id]; if (mg) { r.profit += mg.profit; r.known += mg.revKnown; r.miss += mg.missingQty; }
      m.set(d.customer_id, r);
    }
    const ok = new Map(base.map((d) => [d.id, d]));
    for (const l of olines) { const d = ok.get(l.deal_id); if (!d) continue; const r = m.get(d.customer_id); const pcs = Number(l.qty_shipped) - Number(l.qty_returned);
      r.req += Number(l.qty_req || 0); r.pcs += pcs; if (d.currency === 'XOF') r.amount += pcs * Number(l.unit_price || 0); }
    return [...m.values()].map((r) => ({ ...r, pct: r.known ? r.profit / r.known * 100 : null })).sort((a, b) => b.amount - a.amount || b.n - a.n);
  }, [rows, olines, gridShown, margins]);
  const counts = useMemo(() => { const c = { done: 0, unpaid: 0, active: 0, cancelled: 0, kdtodo: 0, opening: 0, all: 0, fob: 0 }; for (const d of data || []) { if (d.biz_line === 'fob') { c.fob += 1; continue; } if (d.kind === 'opening') { c.opening += 1; continue; } c.all += 1; c[dealLight(d)] += 1; if (d.status !== 'cancelled' && (d.kind === 'opening' ? false : kdMap.get(d.id) === 'todo')) c.kdtodo += 1; } return c; }, [data, kdMap]);
  return (
    <>
      <div className="pagehead">
        <div><div className="eyebrow">Commandes</div><h1>订单总览 <ScopeChip kind="deal" /></h1><div className="sub">一行一个业务号，点开看完整工作流</div></div>
        <div className="row">
          {can(role, 'quote') || can(role, 'inquiry') ? <button type="button" className="btn primary lg" onClick={() => go('quote/new')}>＋ 新订单</button> : null}
          <PeriodBar p={P} />
        </div>
      </div>
      {tab === 'all' && (() => {   // 11-25 Frank：订单总览顶上的小总览，跟着下面的筛选一起变
        const qn = (d) => Number(['quoted', 'hotline_ok'].includes(d.status) ? d.qty_req : d.qty_supply) || 0;
        const xof = rows.filter((d) => d.currency === 'XOF'); const other = rows.length - xof.length;
        const unpaid = rows.filter((d) => ['partial', 'shipped'].includes(d.status) && Number(d.due) > 0 && d.currency === 'XOF');
        return <MetricStrip tag={P.period === 'month' ? '本月' : P.label} ids={['quote.open']} from={P.from} to={P.to} items={[
          { k: '订单', v: qty(rows.length), unit: '张', tip: '按下单日期算，时间段就是右上角选的那段' },
          { k: '片数', v: qty(rows.reduce((a, d) => a + qn(d), 0)), unit: '片' },
          price && { k: '订单金额', v: money(xof.reduce((a, d) => a + Number(d.amount || 0), 0)), unit: 'XOF', sub: other ? `另有 ${other} 张 CNY / USD 单没算进来` : null },
          price && { k: '出了库还没收清', v: money(unpaid.reduce((a, d) => a + Number(d.due || 0), 0)), unit: 'XOF', sub: `${unpaid.length} 张单`, tone: unpaid.length ? 'red' : null, on: grp === 'unpaid', onClick: () => setGrp(grp === 'unpaid' ? '' : 'unpaid') },
        ]} />;
      })()}
      {<div className="card">
        {/* 615 (Frank 12-12)：种类那一排拿掉（按种类看订单从经营总览跳过来，带的种类在下面「只看」条里，点 × 去掉）；按订单 / 按机型看挪到状态这一排右边 */}
        <div className="light-wrap"><div className="row light-bar">
          {[['', '全部'], ['active', '进行中'], ['unpaid', '待收款'], ['done', '已完成'], ['cancelled', '已取消']].map(([k, l]) => (
            <button type="button" key={k || 'all'} className={`chip ${light === k ? 'on' : ''}`} onClick={() => setLight(k)}>{k ? <Light v={k} /> : l} <b>{k ? counts[k] : counts.all}</b></button>))}
          {kdRole && <button type="button" className={`chip ${light === 'kdtodo' ? 'on' : ''}`} title="已经签收、还没录进金蝶的单（不等收完钱）" onClick={() => setLight(light === 'kdtodo' ? '' : 'kdtodo')}><Pill tone="amber">待录金蝶</Pill> <b>{counts.kdtodo}</b></button>}
          {counts.fob > 0 && <button type="button" className="chip" title="FOB 的单（金蝶导进来的人民币期初欠款）不放在订单页，点了去 FOB 页看" onClick={() => go('fob')}><Pill tone="amber">FOB 的单在 FOB 页</Pill> <b>{counts.fob}</b> ›</button>}
          {counts.opening > 0 && <button type="button" className={`chip ${light === 'opening' ? 'on' : ''}`} title="金蝶导进来的期初欠款单，不算进上面订单的状态数" onClick={() => setLight(light === 'opening' ? '' : 'opening')}><Pill tone="gray">金蝶期初欠款</Pill> <b>{counts.opening}</b></button>}
        </div><div className="seg sm ord-mode"><button type="button" className={mode === 'orders' ? 'on' : ''} onClick={() => setMode('orders')}>按订单看</button><button type="button" className={mode === 'models' ? 'on' : ''} onClick={() => setMode('models')}>按机型看</button><button type="button" className={mode === 'custs' ? 'on' : ''} onClick={() => setMode('custs')}>按客户看</button></div></div>
        {mode === 'custs' && <Grid id="orders-custs" rows={byCust} rowKey={(r) => r.id} empty="这些条件下没有客户下单" columns={[
          { key: 'name', label: '客户', w: 220, value: (r) => `${r.name} ${r.code || ''}`, render: (r) => <div className="cell2"><div className="cell2-a"><CustLink id={r.id} name={r.name} /> <TierPill tier={r.tier} /></div><div className="cell2-b">{[r.code, r.city].filter(Boolean).join(' · ')}</div></div> },
          { key: 'owner', label: '归属', w: 100, value: (r) => r.owner || '公司', render: (r) => r.owner || <span className="muted">公司</span> },
          { key: 'n', label: '单', w: 70, type: 'number', value: (r) => r.n, render: (r) => <button type="button" className="linkbtn" title="看这位客户的这几张单" onClick={() => { setFcust([r.id]); setMode('orders'); }}>{r.n}</button> },
          { key: 'req', label: '要的片数', w: 100, type: 'number', value: (r) => r.req, render: (r) => qty(r.req) },
          { key: 'pcs', label: '出库片数', w: 100, type: 'number', value: (r) => r.pcs, render: (r) => <b>{qty(r.pcs)}</b> },
          ...(price ? [{ key: 'amount', label: '销售额 XOF', w: 130, type: 'money', value: (r) => r.amount, render: (r) => <><b>{money(r.amount)}</b>{r.fx > 0 && <span className="pill gray" style={{ marginLeft: 4 }} title={`另有 ${r.fx} 张 CNY / USD 单没算进销售额和欠款`}>+{r.fx} 外币</span>}</> },
            { key: 'due', label: '还欠 XOF', w: 120, type: 'money', value: (r) => r.due, render: (r) => (r.due > 0 ? <b className="red-t2">{money(r.due)}</b> : <span className="muted">0</span>) }] : []),
          ...(can(role, 'see_cost') ? [{ key: 'profit', label: '毛利', w: 120, type: 'money', value: (r) => (r.known ? r.profit : null), render: (r) => (r.known ? <span className={r.profit < 0 ? 'red-t2' : ''}>{money(Math.round(r.profit))}</span> : <span className="muted">—</span>) },
            { key: 'pct', label: '毛利率', w: 90, type: 'number', value: (r) => r.pct, render: (r) => (r.known ? <MarginPill pct={r.pct} lowPct={mLow} /> : <span className="muted small">{r.pcs > 0 ? '成本缺失' : '—'}</span>) }] : []),
          { key: 'last', label: '最近下单', w: 110, value: (r) => r.last, render: (r) => dDate(r.last) },
        ]} foot={(rs) => { const P2 = rs.reduce((a, r) => a + r.profit, 0), K = rs.reduce((a, r) => a + r.known, 0); return { name: `${rs.length} 位客户`, n: rs.reduce((a, r) => a + r.n, 0), req: qty(rs.reduce((a, r) => a + r.req, 0)), pcs: qty(rs.reduce((a, r) => a + r.pcs, 0)),
          ...(price ? { amount: money(rs.reduce((a, r) => a + r.amount, 0)), due: money(rs.reduce((a, r) => a + r.due, 0)) } : {}), ...(can(role, 'see_cost') ? { profit: money(Math.round(P2)), pct: K ? <MarginPill pct={P2 / K * 100} lowPct={mLow} /> : '' } : {}) }; }} />}
        {mode === 'models' ? (
          <>
            <div className="bigsum">
              <div><div className="k">总片数（已出库 − 已退货）</div><div className="v">{qty(byModel.reduce((a, r) => a + r.pcs, 0))} <small>片</small></div></div>
              {price && <div><div className="k">总金额（按成交价）</div><div className="v">{money(byModel.reduce((a, r) => a + r.amount, 0))} <small>XOF</small></div></div>}
              <div><div className="k">机型</div><div className="v">{byModel.length}</div></div>
              <div><div className="k">订单</div><div className="v">{rows.length}</div></div>
            </div>
            <Grid id="orders-models" rows={byModel} rowKey={(r) => r.key} empty="这些条件下没有机型" columns={[
              { key: 'model', label: '机型', w: 170, render: (r) => <b>{r.product_id ? <ModelLink id={r.product_id} model={r.model} /> : r.model}</b> },
              { key: 'category', label: '种类', w: 110 },
              { key: 'pcs', label: '出库片数', w: 100, type: 'number', value: (r) => r.pcs, render: (r) => <b>{qty(r.pcs)}</b> },
              ...(price ? [{ key: 'amount', label: '金额 XOF', w: 130, type: 'money', value: (r) => r.amount, render: (r) => <b>{money(r.amount)}</b> }] : []),
              { key: 'req', label: '客户要的', w: 100, type: 'number', value: (r) => r.req, render: (r) => <span className={r.req > r.pcs ? 'amber-t2' : ''}>{qty(r.req)}</span> },
              { key: 'unmet', label: '没满足', w: 90, type: 'number', value: (r) => r.unmet, render: (r) => (r.unmet > 0 ? <b style={{ color: 'var(--red)' }}>{qty(r.unmet)}</b> : <span className="muted">0</span>) },
              { key: 'deal_n', label: '几张单', w: 80, type: 'number' },
              { key: 'cust_n', label: '几个客户', w: 90, type: 'number' },
            ]} foot={(rs) => ({ model: '合计', pcs: `${qty(rs.reduce((a, r) => a + r.pcs, 0))} 片`, req: qty(rs.reduce((a, r) => a + r.req, 0)), unmet: qty(rs.reduce((a, r) => a + r.unmet, 0)), deal_n: '', cust_n: '', ...(price ? { amount: money(rs.reduce((a, r) => a + r.amount, 0)) } : {}) })} />
          </>
        ) : null}
        {(fcust.length > 0 || fmodel.length > 0 || fcat || femp || ftier.length > 0 || fpay.length > 0) && <div className={`banner of-bar ${fromAsk ? 'ask' : ''}`} style={{ marginBottom: 8 }}>
          {fromAsk && <span className="pill blue">⌕ 智能搜索带过来的</span>}<span>只看</span>
          {fcust.map((c) => <span key={c} className="ask-chip">客户 {(custOpts.find((x) => x[0] === c)?.[1] || '').split(' · ')[0] || '…'}<button type="button" aria-label="去掉" onClick={() => setFcust(fcust.filter((x) => x !== c))}>×</button></span>)}
          {femp && <span className="ask-chip">销售员 {(data || []).find((d) => d.owner_employee_id === femp)?.owner_name || '…'} 名下<button type="button" aria-label="去掉" onClick={() => setFemp('')}>×</button></span>}
          {ftier.map((t) => <span key={t} className="ask-chip">档位 {TIERS[t] || t}<button type="button" aria-label="去掉" onClick={() => setFtier(ftier.filter((x) => x !== t))}>×</button></span>)}
          {fpay.map((t) => <span key={t} className="ask-chip">{PAY_LABEL[t] || t}<button type="button" aria-label="去掉" onClick={() => setFpay(fpay.filter((x) => x !== t))}>×</button></span>)}
          {fcat && <span className="ask-chip">种类 {fcat}<button type="button" aria-label="去掉" onClick={() => setFcat('')}>×</button></span>}
          {fmodel.map((m) => <span key={m} className="ask-chip">机型 {m}<button type="button" aria-label="去掉" onClick={() => setFmodel(fmodel.filter((x) => x !== m))}>×</button></span>)}
          <span className="small muted">{period === 'custom' && custom ? `${custom[0]} – ${custom[1]} · ` : ''}{rows.length} 张</span><span className="grow" />
          <button type="button" className="btn sm" onClick={() => { setFcust([]); setFmodel([]); setFcat(''); setFemp(''); setFtier([]); setFpay([]); setText(''); setLight(''); setStepF(''); setGrp(''); setFromAsk(false); }}>清除全部筛选</button></div>}
        {stepF && <div className="banner" style={{ marginBottom: 8 }}>只看现在卡在「{STEPS.find((x) => x.key === stepF)?.label}」这一步的单（{rows.length} 张） <button type="button" className="btn sm ghost" onClick={() => setStepF('')}>看全部 ×</button></div>}
        {mode === 'orders' && <Grid id="orders3" table="deals" listCard={{ title: 'customer_name', right: ['amount'], tags: ['status', 'detail', 'due'], foot: ['biz_no', 'created_at'], open: (d) => go('deal/' + d.id) }} selectable={{ selected: sel, onChange: setSel }}
          rowActions={light === 'cancelled' && can(role, 'restore') ? [{ label: '↺ 恢复这张单', tone: '', run: async (d) => { try { await call(role, `select app.restore_deal($1)`, [d.id]); toast(`${d.biz_no} 已恢复为报价`); refresh(); } catch (er) { toast(friendlyError(er), 'err'); } } }] : undefined}
          selActions={kdRole ? [{ label: '去录金蝶', title: '跳到「金蝶同步 → 出库单录金蝶」，只看选中的这几张', when: (d) => kdOf(d) === 'todo', run: (rs) => { try { sessionStorage.setItem('la9s.kd.deals', JSON.stringify(rs.map((d) => d.id))); } catch { /* ignore */ } setSel(new Set()); go('kingdee'); } }] : undefined}
          mFirst={['customer_name', 'status', 'amount', 'due']} columns={light ? cols.filter((c) => c.key !== 'light') : cols} rows={rows} onShown={(rs, conds, qq) => { const ms = conds.filter((c) => c.key === 'models').flatMap((c) => (c.op === 'in' ? c.vals || [] : c.op === 'contains' ? [c.a] : [])).map((v) => String(v || '').toUpperCase()).filter(Boolean); setPeekHighlight([...ms, qq]); setGridShown({ rows: rs, models: (conds.find((c) => c.key === 'models' && c.op === 'in')?.vals || []).map((v) => String(v).toUpperCase()) }); }} onRowClick={(d) => go('deal/' + d.id)} empty={!data ? '加载中…' : light ? `${custom && period === 'custom' ? `${custom[0]} 至 ${custom[1]} ` : '这个时间段'}没有「${LIGHT_LABEL[light] || '待录金蝶'}」的订单` : (data.length ? '没有符合条件的订单' : '这个时间段还没有订单')}
          foot={(rows) => ({ biz_no: `合计 ${rows.length} 单`, qty: `${qty(rows.reduce((a, d) => a + Number(['quoted', 'hotline_ok'].includes(d.status) ? d.qty_req : d.qty_supply), 0))} 件`,
            amount: price ? money(rows.reduce((a, d) => a + Number(d.amount), 0)) : '', due: price ? money(rows.reduce((a, d) => a + Math.max(0, Number(d.due)), 0)) : '' })} />}
      </div>}
    </>
  );
}

// 作废不是删除：一键恢复 (待改 16)
function VoidedList({ rows }) {
  const { role, toast, refresh, go } = useApp();
  return (
    <div className="card">
      <Grid id="orders-void" table="deals" rows={rows} onRowClick={(d) => go('deal/' + d.id)} empty="没有作废的订单"
        rowActions={can(role, 'restore') ? [{ label: '↺ 恢复这张单', tone: '', run: async (d) => { try { await call(role, `select app.restore_deal($1)`, [d.id]); toast(`${d.biz_no} 已恢复为报价`); refresh(); } catch (er) { toast(friendlyError(er), 'err'); } } }] : undefined} columns={[
        { key: 'biz_no', label: '订单号', w: 150, render: (d) => <b><DealLink id={d.id} no={d.biz_no} /></b> },
        { key: 'customer_name', label: '客户', w: 230, value: (d) => [d.customer_name, d.customer_code, d.city, TIERS[d.tier]].filter(Boolean).join(' '),
          render: (d) => <span className="cell2"><span className="cell2-a one"><CustLink id={d.customer_id} name={d.customer_name} /> {d.tier && <TierPill tier={d.tier} />}</span><span className="cell2-b">{[d.customer_code, d.city].filter(Boolean).join(' · ')}</span></span> },
        { key: 'updated_at', label: '作废时间', w: 130, render: (d) => dt(d.updated_at) },
        { key: 'reason', label: '原因', w: 160 },
      ]} />
      <div className="card-b hint hi">作废的单不删除：恢复后回到「已报价」，需要重新下推找货单（重新预占库存）。</div>
    </div>
  );
}
