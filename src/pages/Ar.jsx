// 应收与催账（公司《应收账款管理制度》2026-12-01 生效；Frank 11-30）
// 应收 = 出库 − 收款，全部从系统单据算（lib/arCalc.js），不手填。页签：应收看板 / 催账 / 备案 / 交接 / 扣款测算 / 飞书核对。
// 复用现成的：客户总账（逐笔明细）、出库拦截 + 订单上的中方放行、和金蝶对应收（金蝶同步页）、移交客户。
import { useMV, mvx, curNow, MoneyBtn } from '../components/MoneyView.jsx';
import { CnTransit } from '../components/DebtGate.jsx';
import React, { useMemo, useState } from 'react';
import { q, call, callValue } from '../db/client.js';
import * as Q from '../db/queries.js';
import { useApp, useData, Modal, Pill, TierPill, Info, Assumed, FRow, Choice, PhotoInput, CopyButton, ConfirmBtn, MoneyIn, DatePicker, MonthPicker, Thumb } from '../components/ui.jsx';
import Grid from '../components/Grid.jsx';
import SumBar from '../components/SumBar.jsx';
import { CreditCard, CreditPill, useCreditAll, CreditTodo } from '../components/CreditReview.jsx';
import { VERDICT } from '../lib/creditReview.js';
import { CustLink, EmpLink, DealLink } from '../components/Archives.jsx';
import { TIERS, hasAny } from '../lib/domain.js';
import { money, qty, today, dDate, dt, friendlyError } from '../lib/format.js';
import { saveFile } from '../lib/saveFile.js';
import { customerAr, penaltyOf, policyOf, dunMessage, hasContact, parseFeishu, feishuDiff, toCsv, shortName, BUCKETS, CREDIT_TYPE, FILING, FILING_TONE, DUN_TPL } from '../lib/arCalc.js';

const N = (v) => Number(v || 0);
const BT = ['', '', 'amber', 'amber', 'red', 'red'];   // 账龄档的颜色：3 个月起黄，9 个月起红
const MANAGE = ['manager', 'sales_manager', 'country_manager', 'finance'];
const LANGS = [{ v: 'fr', l: '法语' }, { v: 'en', l: '英语' }, { v: 'zh', l: '中文' }];
const ST = { todo: ['gray', '没发'], sent: ['amber', '已发，等确认'], confirmed: ['green', '客户已确认'] };

// 应收的全部数据：客户 + 每张没收清的单 → 每位客户的账龄 / 超范围金额
export function useAr() {
  const { org, role, tick } = useApp();
  const { data } = useData(async () => {
    const [rows, pol, tpl] = await Promise.all([call(role, `select * from app.ar_board($1)`, [org]),
      q(`select value from app.org_settings where org_id = $1 and key = 'ar_policy'`, [org]), q(`select value from app.org_settings where org_id = $1 and key = 'dun_templates'`, [org])]);
    return { rows, policy: policyOf(pol[0]?.value), tpls: tpl[0]?.value || {} };
  }, [org, role, tick]);
  return useMemo(() => {
    if (!data) return null;
    const td = today();
    const list = data.rows.map((c) => ({ ...c, due: N(c.due), total: N(c.total), paid: N(c.paid), ar: customerAr(c, c.deals, td) }));
    for (const c of list) c.oldest = c.ar.oldest;
    return { list, policy: data.policy, tpls: data.tpls, td };
  }, [data]);
}

// 没了结的事（0111，0113 改顺序）：退货没跟客户对清 / 等中方确认 / 没检、收货差异、没签收、收款没确认、多付挂着、有欠款本月没对账
export const OPEN_KIND = {
  return_wait: ['退货等中方确认', '退货', '客户已经认了（或这张原则上不认）。中方打开订单 → 退货那一步，点「确认」或「不认」。没确认：账不减、这张退货单不关'],
  return_inspect: ['退货确认了，货还没检', '退货', '打开订单 → 退货那一步，仓库检好货 / 坏货'],
  return_recon: ['退货没跟客户对账', '退货', '打开订单 → 退货那一步，把退货后的 Balance 发给客户，放客户确认截图，点「对账完成」。必须收到退货当天做完；过了当天这位客户出不了货。对清以后中方才确认'],
  cash_overdue: ['现金客户过夜没结清', '收款', '没设账期 = 现金客户，当天出的货当天结清。现在已经停发货：马上收清；确实要给账期，中方到客户档案设账期'],
  disc_open: ['收货差异没处理', '差异', '打开订单 → 签收那一步，中方定认不认'],
  unsigned: ['出库没签收', '签收', '跟客户确认收到的数量，在订单上填签收（没签收的单不能对账）'],
  receipt_unverified: ['收款没确认到账', '收款', '到「收款与冲账」确认这笔钱到没到'],
  prepaid: ['客户多付的钱挂着', '多付', '下次出库自动抵；客户要退就在客户页退款'],
  no_statement: ['有欠款，本月没对账', '对账', '到「催账」页签给他发对账消息'],
};
const BLOCK_DUN = ['return_recon', 'return_wait', 'disc_open', 'unsigned'];   // 这几种没处理，欠款数还会变，先别发对账
export function useOpen() {
  const { org, role, tick } = useApp();
  const { data } = useData(() => call(role, `select * from app.ar_open_items($1)`, [org]), [org, role, tick]);
  return data;
}
const dayTone = (d) => (d > 14 ? 'red' : d > 3 ? 'amber' : 'gray');
// 退货对账必须当天：过了收货那天就是红的；中方确认拖过一天也红
const itemTone = (x) => (x.kind === 'cash_overdue' ? 'red' : x.kind === 'return_recon' || x.kind === 'return_wait' ? (x.days >= 1 ? 'red' : 'amber') : dayTone(x.days));
const itemName = (x) => (x.kind === 'return_recon' && x.days >= 1 ? '退货超过当天没对账' : OPEN_KIND[x.kind]?.[0]);

const AgeBar = ({ ar }) => (ar.due > 0 ? <span className="ar-bar" title={BUCKETS.map((b, i) => `${b[2]} ${money(ar.buckets[i])}`).join('\n')}>
  {ar.buckets.map((v, i) => (v > 0 ? <i key={i} className={`ar-b${i}`} style={{ flexGrow: v }} /> : null))}</span> : null);
const FilingPill = ({ c }) => <Pill tone={c.ar.alarm ? 'red' : FILING_TONE[c.hq_filing]}>{c.ar.alarm ? '未备案有欠款' : FILING[c.hq_filing]}</Pill>;

export default function Ar() {
  const { role, go } = useApp();
  const A = useAr();
  const [tab, setTabRaw] = useState(() => { try { return sessionStorage.getItem('la9s.ar.tab') || 'board'; } catch { return 'board'; } });
  const setTab = (k) => { setTabRaw(k); try { sessionStorage.setItem('la9s.ar.tab', k); } catch { /* */ } };
  const admin = role === 'admin';
  const tabs = [['board', '应收看板'], ['open', '没了结的'], ['dun', '催账'], ['filing', '备案'], hasAny(role, MANAGE) && ['handover', '交接'], admin && ['penalty', '扣款测算'], hasAny(role, ['finance']) && ['feishu', '飞书核对']].filter(Boolean);
  const cur = tabs.some(([k]) => k === tab) ? tab : 'board';
  return (
    <>
      <div className="pagehead"><div><div className="eyebrow">Créances</div><h1>应收与催账
        <Info>应收从货出库那一刻算起，数都是系统里的出库和收款算出来的，不手填。收款默认冲最老的单，所以每张单欠多少、欠了多久都有。逐笔明细在「客户总账」，和金蝶对应收在「金蝶同步」。</Info></h1></div>
        <div className="row period-bar p1"><button type="button" className="btn sm" onClick={() => go('kingdee')}>和金蝶对应收 ›</button><MoneyBtn /></div></div>
      <div className="tabs" style={{ marginBottom: 12 }}>{tabs.map(([k, l]) => <button type="button" key={k} className={cur === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
      {!A ? <div className="empty">加载中…</div>
        : cur === 'board' ? <Board A={A} />
          : cur === 'open' ? <OpenItems A={A} setTab={setTab} />
          : cur === 'dun' ? <Dun A={A} />
            : cur === 'filing' ? <Filing A={A} />
              : cur === 'handover' ? <Handover A={A} />
                : cur === 'penalty' ? <Penalty A={A} />
                  : <Feishu A={A} />}
    </>);
}

// ───────── 应收看板 ─────────
function Board({ A }) {
  useMV();   // 653：币种 / 写法跟着右上角的全局按钮
  const { go } = useApp();
  const CR = useCreditAll(A.list);
  const [sf, setSf] = useState('');
  const owe = A.list.filter((c) => c.due > 0);
  const F = { cash: (c) => c.ar.cashOver > 0, owe: (c) => c.due > 0, overdue: (c) => c.ar.overdueAmt > 0, limit: (c) => c.ar.overLimit > 0, alarm: (c) => c.ar.alarm, pre: (c) => c.due < 0, cr: (c) => !!CR?.by[c.id] };
  const rows = (sf ? A.list.filter(F[sf]) : A.list.filter((c) => c.due !== 0)).sort((x, y) => y.due - x.due);
  const tg = (k) => () => setSf(sf === k ? '' : k);
  const sum = (f) => A.list.reduce((t, c) => t + f(c), 0);
  const cols = [
    { key: 'code', label: '编码', w: 78, render: (c) => <b className="mono">{c.code}</b> },
    { key: 'name', label: '客户', w: 170, render: (c) => <><CustLink id={c.id} name={c.name} /> <span className="muted small">{c.city}</span></> },
    { key: 'country', label: '国家', w: 64, value: (c) => c.country || String(c.code || '').slice(0, 2) },   // 多哥 / 马里 / 布基纳的客户：点表头按国家筛或分组
    { key: 'tier', label: '档位', w: 96, value: (c) => TIERS[c.tier], render: (c) => <TierPill tier={c.tier} /> },
    { key: 'owner', label: '负责销售', w: 86, render: (c) => (c.owner_id ? <EmpLink id={c.owner_id} name={c.owner} /> : '') },
    { key: 'due', label: `未付 ${curNow()}`, w: 120, type: 'money', value: (c) => c.due, render: (c) => <b className={c.due > 0 ? 'red-t2' : 'green-t2'}>{c.due < 0 ? `多付 ${mvx(-c.due)}` : mvx(c.due)}</b> },
    { key: 'bar', label: '账龄', w: 120, sortable: false, value: (c) => c.oldest ?? -1, render: (c) => <AgeBar ar={c.ar} /> },
    { key: 'oldest', label: '最老', w: 92, type: 'number', value: (c) => c.oldest ?? '', render: (c) => (c.oldest == null ? '' : c.ar.near3m ? <Pill tone="red">{c.oldest} 天 · 快 3 个月</Pill> : `${c.oldest} 天`) },
    ...BUCKETS.map((b, i) => ({ key: `m${i}`, label: b[2], w: 96, type: 'money', value: (c) => c.ar.buckets[i] || '', render: (c) => (c.ar.buckets[i] ? <span className={BT[i] ? `${BT[i]}-t2` : ''}>{money(c.ar.buckets[i])}</span> : '') })),
    { key: 'filing', label: 'HQ 备案', w: 112, value: (c) => (c.ar.alarm ? '未备案有欠款' : FILING[c.hq_filing]), render: (c) => <FilingPill c={c} /> },
    { key: 'cr', label: '账期评估', w: 130, value: (c) => (CR?.by[c.id] ? VERDICT[CR.by[c.id].verdict][1] : ''), render: (c) => <CreditPill r={CR?.by[c.id]} /> },
    { key: 'type', label: '信用', w: 170, value: (c) => (c.ar.cashOver > 0 ? '现结 · 过夜没结清' : CREDIT_TYPE[c.ar.type]), render: (c) => <>{c.ar.cashOver > 0 ? <Pill tone="red">现结 · 过夜没结清 · 停发货</Pill> : CREDIT_TYPE[c.ar.type]}{c.ar.filed && <span className="muted small"> {c.credit_limit != null ? `额度 ${money(c.credit_limit)}` : ''}{c.credit_days != null ? ` ${c.credit_days} 天` : ''}</span>}{c.has_agreement && <Pill tone="blue">协议 · 只提醒</Pill>}</> },
    { key: 'out', label: '超范围', w: 110, type: 'money', value: (c) => c.ar.outAmt || '', render: (c) => (c.ar.outAmt ? <span className="red-t2">{money(c.ar.outAmt)}</span> : '') },
    { key: 'last_statement', label: '最近对账', w: 130, value: (c) => c.last_statement || '', render: (c) => (c.last_statement ? <>{dDate(c.last_statement)} <Pill tone={ST[c.last_statement_status]?.[0]}>{ST[c.last_statement_status]?.[1]}</Pill></> : <span className="muted">没发过</span>) },
    { key: 'promise_on', label: '答应付款', w: 130, value: (c) => c.promise_on || '', render: (c) => (c.promise_on ? <span className={dDate(c.promise_on) < A.td ? 'red-t2' : ''}>{dDate(c.promise_on)}{c.promise_amount ? ` · ${money(c.promise_amount)}` : ''}</span> : '') },
  ];
  return (
    <>
      <div className="xmod"><CnTransit /><CreditTodo go={go} /></div>
      <SumBar items={[
        { k: '现金客户过夜没结清', v: qty(A.list.filter(F.cash).length), unit: '位', sub: `${mvx(sum((c) => c.ar.cashOver))} ${curNow()} · 已停发货`, tone: A.list.some(F.cash) ? 'red' : null, on: sf === 'cash', onClick: tg('cash'),
          tip: '没设账期的客户都是现金客户：当天出的货当天结清。过了夜还有没结清的（差 1 块也算），这位客户就不再出货，收清才放开，中方也不能放行。确实要给账期，在客户档案里设账期。' },
        { k: '未付总额', v: mvx(sum((c) => Math.max(0, c.due))), unit: curNow(), sub: `${owe.length} 位客户欠款`, tone: owe.length ? 'red' : null, on: sf === 'owe', onClick: tg('owe') },
        { k: '超账期', v: mvx(sum((c) => c.ar.overdueAmt)), unit: curNow(), sub: `${A.list.filter(F.overdue).length} 位 · 有逾期就停发货`, tone: A.list.some(F.overdue) ? 'red' : null, on: sf === 'overdue', onClick: tg('overdue') },
        { k: '超额度', v: qty(A.list.filter(F.limit).length), unit: '位', sub: `超出 ${mvx(sum((c) => c.ar.overLimit))} ${curNow()}`, tone: A.list.some(F.limit) ? 'red' : null, on: sf === 'limit', onClick: tg('limit') },
        { k: '未备案却有欠款', v: qty(A.list.filter(F.alarm).length), unit: '位', sub: `${mvx(sum((c) => (c.ar.alarm ? c.due : 0)))} ${curNow()} · 没备案 = 现结`, tone: A.list.some(F.alarm) ? 'red' : null, on: sf === 'alarm', onClick: tg('alarm'),
          tip: '制度：没有 HQ 备案的客户一律是现结客户，不该有欠款。查出没审批的应收算国家经理重大失职——要么收回来，要么到上面的「备案」页签补备案。点这个数看是哪几位。' },
        { k: '账期评估', v: qty(A.list.filter((c) => CR?.by[c.id]?.verdict === 'can_credit').length), unit: '位可考虑给', sub: `再观察 ${A.list.filter((c) => CR?.by[c.id]?.verdict === 'watch').length} · 维持现金 ${A.list.filter((c) => CR?.by[c.id]?.verdict === 'keep_cash').length} · 建议收紧 ${A.list.filter((c) => CR?.by[c.id]?.verdict === 'tighten').length}`, tone: A.list.some((c) => CR?.by[c.id]?.verdict === 'tighten') ? 'red' : null, on: sf === 'cr', onClick: tg('cr'),
          tip: '从每位客户在系统里的第一张出库单起算，看提货量、付款、稳定性，给一个建议。点这个数列出所有出过货的客户，「账期评估」那一列是结论；点客户名进档案看明细和给客户看的那一页。给不给账期还是你定。' },
        { k: '多付待处理', v: qty(A.list.filter(F.pre).length), unit: '位', sub: `${mvx(sum((c) => Math.max(0, -c.due)))} ${curNow()} · 下次出库自动抵`, tone: null, on: sf === 'pre', onClick: tg('pre') },
      ]} />
      <div className="card">
        <Grid id="ar-board" pin="name" mFirst={['due']} columns={cols} rows={rows} onRowClick={(c) => go('customer/' + c.id)} empty="没有欠款，也没有多付的客户 ✓"
          foot={(rs) => ({ code: `${rs.length} 位`, due: money(rs.reduce((t, c) => t + Math.max(0, c.due), 0)), out: money(rs.reduce((t, c) => t + c.ar.outAmt, 0)),
            ...Object.fromEntries(BUCKETS.map((b, i) => [`m${i}`, money(rs.reduce((t, c) => t + c.ar.buckets[i], 0))])) })} />
      </div>
    </>);
}

// ───────── 没了结的：所有「半截的事」按挂了多久排，谁的客户、多少钱、下一步去哪 ─────────
function OpenItems({ A, setTab }) {
  const { go } = useApp();
  const open = useOpen();
  const [g, setG] = useState(''); const [who, setWho] = useState('');
  if (!open) return <div className="empty">加载中…</div>;
  const owners = [...new Map(open.filter((x) => x.owner_id).map((x) => [x.owner_id, x.owner])).entries()].map(([v, l]) => ({ v, l }));
  const base = open.filter((x) => !who || (who === '-' ? !x.owner_id : x.owner_id === who));
  const rows = base.filter((x) => !g || OPEN_KIND[x.kind]?.[1] === g).map((x, i) => ({ ...x, id: `${x.kind}-${x.customer_id}-${x.deal_id || ''}-${x.ref || ''}-${i}` }));
  const grp = (k) => base.filter((x) => OPEN_KIND[x.kind]?.[1] === k);
  const cell = (k, label, sub) => { const r = grp(k); const old = r.reduce((m, x) => Math.max(m, x.days), 0);
    return { k: label, v: qty(r.length), unit: '件', sub: r.length ? `${sub} · 最久 ${old} 天` : sub, tone: r.some((x) => itemTone(x) === 'red') ? 'red' : r.length ? 'amber' : null, on: g === k, onClick: () => setG(g === k ? '' : k) }; };
  const todo = (x) => (x.deal_id ? go('deal/' + x.deal_id) : x.kind === 'no_statement' ? setTab('dun') : x.kind === 'receipt_unverified' ? go('receipts') : go('customer/' + x.customer_id));
  const csv = async () => { await saveFile(`没了结的-${A.td}.csv`, new Blob(['\ufeff' + toCsv([['挂了几天', '什么事', 'Code', '客户', '负责销售', '订单', '单号', '金额 XOF', '从哪天起', '下一步'],
    ...rows.map((x) => [x.days, OPEN_KIND[x.kind]?.[0], x.code, x.name, x.owner || '', x.biz_no || '', x.ref || '', x.amount ?? '', dDate(x.since), OPEN_KIND[x.kind]?.[2]])])], { type: 'text/csv;charset=utf-8' })); };
  return (
    <>
      <SumBar items={[cell('退货', '退货没走完', '没批 / 没检 / 没对账'), cell('差异', '收货差异', '客户说数量不对'), cell('签收', '出库没签收', '超过 2 天'),
        cell('收款', '收款没确认', '超过 2 天'), cell('多付', '多付的钱挂着', `${money(grp('多付').reduce((t, x) => t + N(x.amount), 0))} XOF`), cell('对账', '本月没对账', '有欠款的客户')]}
        note={<>账对不上，几乎都是因为这里的事拖着没做完。每件写了挂了几天、下一步去哪，做完自动从这里消失。</>} />
      <div className="card"><div className="card-h"><h2>{rows.length} 件没了结 <span className="muted small">挂得最久的排最前</span></h2>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><Choice value={who} onChange={setWho} options={[...owners, { v: '-', l: '没人负责的' }]} flat={false} placeholder="全部销售员" empty="全部销售员" />
          <button type="button" className="btn sm" disabled={!rows.length} onClick={csv}>导出 CSV</button></div></div>
        <Grid id="ar-open" pin="name" mFirst={['days', 'what']} rows={rows} empty="没有拖着的事 ✓" onRowClick={todo} columns={[
          { key: 'days', label: '挂了', w: 84, type: 'number', value: (x) => x.days, render: (x) => <Pill tone={itemTone(x)}>{x.days} 天</Pill> },
          { key: 'what', label: '什么事', w: 190, value: itemName, render: (x) => <b className={x.kind === 'return_recon' && x.days >= 1 ? 'red-t2' : ''}>{itemName(x)}</b> },
          { key: 'name', label: '客户', w: 170, render: (x) => <CustLink id={x.customer_id} name={x.name} /> },
          { key: 'owner', label: '负责销售', w: 90, render: (x) => (x.owner_id ? <EmpLink id={x.owner_id} name={x.owner} /> : <span className="muted">没人</span>) },
          { key: 'amount', label: '金额 XOF', w: 120, type: 'money', value: (x) => N(x.amount), render: (x) => (x.amount != null ? money(x.amount) : '') },
          { key: 'biz_no', label: '订单', w: 130, render: (x) => (x.deal_id ? <DealLink id={x.deal_id} no={x.biz_no} /> : '') },
          { key: 'next', label: '下一步', w: 330, sortable: false, value: (x) => OPEN_KIND[x.kind]?.[2], render: (x) => <span className="small">{OPEN_KIND[x.kind]?.[2]}</span> },
          { key: 'ref', label: '单号', w: 120 },
          { key: 'since', label: '从哪天起', w: 100, render: (x) => dDate(x.since) },
          { key: 'code', label: '编码', w: 78, render: (x) => <span className="mono">{x.code}</span> },
        ]} foot={(rs) => ({ what: `${rs.length} 件` })} />
      </div>
    </>);
}

// ───────── 催账：勾客户 → 生成消息 → 复制到群 / 导出待发名单 → 标已发 → 客户确认留证据 ─────────
function Dun({ A }) {
  const { org, role, toast, refresh, tick } = useApp();
  const admin = role === 'admin';
  const [lang, setLang] = useState('fr'); const [min, setMin] = useState(1); const [minAge, setMinAge] = useState(0); const [fresh, setFresh] = useState(false);
  const [sel, setSel] = useState(() => new Set()); const [tplOpen, setTplOpen] = useState(false); const [confirm, setConfirm] = useState(null); const [back, setBack] = useState(false);
  const [busy, setBusy] = useState(false);
  const { data: sts } = useData(() => q(`select s.*, c.code, c.name from app.ar_statements s join app.customers c on c.id = s.customer_id where s.org_id = $1 and s.created_at > now() - interval '45 days' order by s.created_at desc, s.due desc`, [org]), [org, tick]);
  const open = useOpen();
  const blocked = useMemo(() => { const m = new Map(); for (const x of open || []) if (BLOCK_DUN.includes(x.kind)) m.set(x.customer_id, [...(m.get(x.customer_id) || []), OPEN_KIND[x.kind][0]]); return m; }, [open]);
  const tpl = A.tpls[lang] || DUN_TPL[lang];
  const groupOf = (c) => c.whatsapp_group || shortName(c.name);
  const cand = A.list.filter((c) => c.due >= Math.max(1, N(min)) && (c.oldest ?? 0) >= N(minAge) && (!fresh || !c.last_statement)).sort((x, y) => y.due - x.due);
  const picked = cand.filter((c) => sel.has(c.id) && !blocked.has(c.id));
  const tgl = (id) => !blocked.has(id) && setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const free = cand.filter((c) => !blocked.has(c.id));
  const allOn = free.length > 0 && free.every((c) => sel.has(c.id));
  const make = async () => {
    setBusy(true);
    try {
      const net = (c) => c.total - N(c.returned);   // 累计采购要扣掉退货，不然退的货会被算成「已付」
      const rows = picked.map((c) => ({ customer_id: c.id, total: net(c), paid: net(c) - c.due, due: c.due, lang, group_name: groupOf(c), message: dunMessage(tpl, lang, { ...c, total: net(c), paid: net(c) - c.due }, A.td) }));
      const b = await callValue(role, `select app.ar_statement_batch($1,$2,$3)`, [org, A.td, JSON.stringify(rows)]);
      toast(`已生成 ${rows.length} 条催账消息（批次 ${b}），在下面逐条复制到客户群`); setSel(new Set()); refresh();
    } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  const mark = async (s, st, proof, note) => { try { await call(role, `select app.ar_statement_mark($1,$2,$3,$4)`, [s.id, st, proof || null, note || null]); toast(st === 'sent' ? `${s.name} 标成已发` : st === 'confirmed' ? `${s.name} 的确认记下了` : `${s.name} 退回没发`); refresh(); return true; } catch (e) { toast(friendlyError(e), 'err'); return false; } };
  const todo = (sts || []).filter((s) => s.status === 'todo');
  const exportCsv = async () => {
    const csv = '﻿' + toCsv([['Code', '群名', '消息全文'], ...todo.map((s) => [s.code, s.group_name || shortName(s.name), s.message])]);
    const r = await saveFile(`待发名单-${A.td}.csv`, new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    if (r === 'saved') toast(`导出了 ${todo.length} 条待发消息`);
  };
  return (
    <>
      <div className="card"><div className="card-h"><h2>挑客户 <span className="muted small">未付是 0 或多付的客户不发催账消息</span></h2>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><Choice value={lang} onChange={setLang} options={LANGS} />{admin && <button type="button" className="btn sm" onClick={() => setTplOpen(true)}>改消息模板</button>}</div></div>
        <div className="card-b">
          <div className="row ar-filters" style={{ gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
            <label className="row" style={{ gap: 6 }}><span className="small">未付 ≥</span><MoneyIn className="in" style={{ width: 130 }} value={min} onChange={(e) => setMin(e.target.value)} /><span className="small muted">XOF</span></label>
            <label className="row" style={{ gap: 6 }}><span className="small">最老一笔 ≥</span><input className="in" inputMode="numeric" style={{ width: 80 }} value={minAge} onChange={(e) => setMinAge(e.target.value.replace(/[^\d]/g, ''))} /><span className="small muted">天</span></label>
            <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={fresh} onChange={(e) => setFresh(e.target.checked)} /><span className="small">只看没发过的</span></label>
            <span className="grow" />
            <button type="button" className="btn primary" disabled={!picked.length || busy} title={picked.length ? '' : '先在下面勾选客户'} onClick={make}>{picked.length ? `生成 ${picked.length} 条消息` : '生成消息'}</button>
          </div>
          <Grid id="ar-dun-pick" noTools maxHeight={360} rows={cand} empty="没有符合条件的客户" columns={[
            { key: 'on', label: <input type="checkbox" aria-label="全选" checked={allOn} onChange={() => setSel(allOn ? new Set() : new Set(free.map((c) => c.id)))} />, w: 44, sortable: false, render: (c) => <input type="checkbox" aria-label={`选 ${c.name}`} disabled={blocked.has(c.id)} checked={sel.has(c.id) && !blocked.has(c.id)} onChange={() => tgl(c.id)} onClick={(e) => e.stopPropagation()} /> },
            { key: 'code', label: '编码', w: 78, render: (c) => <b className="mono">{c.code}</b> },
            { key: 'name', label: '客户', w: 170, render: (c) => <CustLink id={c.id} name={c.name} /> },
            { key: 'due', label: '未付 XOF', w: 120, type: 'money', value: (c) => c.due, render: (c) => <b className="red-t2">{money(c.due)}</b> },
            { key: 'block', label: '能不能发', w: 200, value: (c) => (blocked.has(c.id) ? '先处理' : '可以'), render: (c) => (blocked.has(c.id) ? <Pill tone="red" title="这些没处理完，欠款数还会变，现在发对账客户会不认。到「没了结的」页签处理">先处理：{[...new Set(blocked.get(c.id))].join('、')}</Pill> : <Pill tone="green">可以发</Pill>) },
            { key: 'oldest', label: '最老', w: 80, type: 'number', value: (c) => c.oldest ?? '', render: (c) => (c.oldest == null ? '' : `${c.oldest} 天`) },
            { key: 'group', label: 'WhatsApp 群名', w: 190, value: groupOf, render: (c) => <GroupCell c={c} /> },
            { key: 'last_statement', label: '上次对账', w: 150, value: (c) => c.last_statement || '', render: (c) => (c.last_statement ? <>{dDate(c.last_statement)} <Pill tone={ST[c.last_statement_status]?.[0]}>{ST[c.last_statement_status]?.[1]}</Pill></> : <span className="muted">没发过</span>) },
            { key: 'owner', label: '负责销售', w: 90 },
          ]} onRowClick={(c) => tgl(c.id)} />
        </div></div>

      <div className="card"><div className="card-h"><h2>发出去的消息 <span className="muted small">近 45 天 · {todo.length} 条没发</span>
        <Info>系统不替你发 WhatsApp（非官方接口会封号，官方接口不支持群）。这里逐条「复制消息」「复制群名」到 WhatsApp 里发；或者导出待发名单，发完用「批量标已发」填回来。客户回了 OK，点「客户已确认」传截图——这是客户承认欠款的证据。</Info></h2>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><button type="button" className="btn sm" disabled={!todo.length} title={todo.length ? '' : '没有待发的消息'} onClick={exportCsv}>导出待发名单 CSV</button>
          <button type="button" className="btn sm" disabled={!todo.length} title={todo.length ? '' : '没有待发的消息'} onClick={() => setBack(true)}>批量标已发</button></div></div>
        <div className="card-b ar-msgs">
          {!(sts || []).length && <div className="muted small">还没生成过催账消息。</div>}
          {(sts || []).map((s) => (
            <div key={s.id} className={`ar-msg ${s.status}`}>
              <div className="ar-msg-h"><b className="mono">{s.code}</b> <CustLink id={s.customer_id} name={s.name} /> <b className="red-t2">{money(s.due)}</b> <Pill tone={ST[s.status][0]}>{ST[s.status][1]}</Pill>
                <span className="muted small">截至 {dDate(s.as_of)}{s.sent_at ? ` · 发于 ${dt(s.sent_at)}` : ''}{s.confirmed_at ? ` · 确认于 ${dt(s.confirmed_at)}` : ''}</span>
                {s.confirm_proof && <Thumb src={s.confirm_proof} size={30} label={`${s.name} 对账确认`} />}{s.confirm_note && <span className="small muted">「{s.confirm_note}」</span>}</div>
              <pre className="ar-msg-b">{s.message}</pre>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <CopyButton text={s.message} label="复制消息" done="消息已复制" className="btn sm primary" />
                <CopyButton text={s.group_name || shortName(s.name)} label={`复制群名「${s.group_name || shortName(s.name)}」`} done="群名已复制" />
                {s.status === 'todo' && <button type="button" className="btn sm" onClick={() => mark(s, 'sent')}>标记已发</button>}
                {s.status === 'sent' && <button type="button" className="btn sm" onClick={() => mark(s, 'todo')}>退回没发</button>}
                {s.status !== 'confirmed' && <button type="button" className="btn sm" onClick={() => setConfirm(s)}>客户已确认…</button>}
              </div>
            </div>))}
        </div></div>
      {tplOpen && <TplModal A={A} lang={lang} onClose={() => setTplOpen(false)} />}
      {confirm && <ConfirmModal s={confirm} onClose={() => setConfirm(null)} onOk={async (proof, note) => { if (await mark(confirm, 'confirmed', proof, note)) setConfirm(null); }} />}
      {back && <BackModal todo={todo} onClose={() => setBack(false)} onOk={async (ids) => { for (const s of todo.filter((x) => ids.has(x.id))) await call(role, `select app.ar_statement_mark($1,'sent',null,null)`, [s.id]).catch(() => {}); toast(`${ids.size} 条标成已发`); setBack(false); refresh(); }} />}
    </>);
}
function GroupCell({ c }) {
  const { role, toast, refresh } = useApp();
  const [v, setV] = useState(null);
  const save = async () => { const x = (v ?? '').trim(); setV(null); if (x === (c.whatsapp_group || '')) return; try { await call(role, `select app.set_customer_group($1,$2)`, [c.id, x]); toast(`${c.name} 的群名记下了`); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return <input className="in ar-grp" aria-label={`${c.name} 的 WhatsApp 群名`} value={v ?? (c.whatsapp_group || '')} placeholder={shortName(c.name)} onClick={(e) => e.stopPropagation()} onChange={(e) => setV(e.target.value)} onBlur={() => v != null && save()} onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); }} />;
}
function TplModal({ A, lang: l0, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const [lang, setLang] = useState(l0); const [tpls, setTpls] = useState(A.tpls);
  const text = tpls[lang] ?? DUN_TPL[lang]; const bad = hasContact(text);
  const save = async () => { try { await call(role, `select app.set_org_setting($1,'dun_templates',$2)`, [org, JSON.stringify(tpls)]); toast('催账消息模板存好了'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title="催账消息模板" onClose={onClose} wide footer={<><button type="button" className="btn" onClick={() => setTpls({ ...tpls, [lang]: undefined })}>这个语言恢复默认</button><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button>
      <button type="button" className="btn primary" disabled={LANGS.some((x) => hasContact(tpls[x.v] ?? DUN_TPL[x.v]))} title="模板里不能有我们的地址、电话等联系方式" onClick={save}>保存</button></>}>
      <div className="stack" style={{ gap: 10 }}>
        <Choice value={lang} onChange={setLang} options={LANGS} />
        <textarea className="in" style={{ minHeight: 280, width: '100%' }} value={text} onChange={(e) => setTpls({ ...tpls, [lang]: e.target.value })} aria-label="模板内容" />
        <div className="small muted">可以用的占位符：{'{nom} {code} {total} {recu} {reste} {date} {age}'}。称呼一律 Patron / 老板，用自己的口吻，员工写「mon employé / 我的员工」。</div>
        {bad && <div className="small red-t2">模板里好像有地址、电话或网址——给客户的消息不放我们的联系方式，删掉才能保存。</div>}
      </div>
    </Modal>);
}
function ConfirmModal({ s, onClose, onOk }) {
  const [proof, setProof] = useState(''); const [note, setNote] = useState('');
  return (
    <Modal title={`${s.name} 确认了欠款 ${money(s.due)} XOF`} onClose={onClose} footer={<><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button>
      <button type="button" className="btn primary" disabled={!proof && !note.trim()} title="传截图，或写清楚客户怎么确认的" onClick={() => onOk(proof, note)}>记下确认</button></>}>
      <div className="fgrid">
        <FRow label="备注"><input className="in" value={note} onChange={(e) => setNote(e.target.value)} placeholder="例：电话里确认，说 5 号付" /></FRow>
        <FRow label="确认截图"><PhotoInput value={proof} onChange={setProof} label="客户回「OK」的聊天截图 / 签字的确认函" /></FRow>
      </div>
      <div className="small muted" style={{ marginTop: 8 }}>截图和备注至少填一个。这条记录就是「客户承认欠这么多」的证据，以后有争议拿它说话。</div>
    </Modal>);
}
function BackModal({ todo, onClose, onOk }) {
  const [text, setText] = useState('');
  const codes = new Set(text.toUpperCase().match(/[A-Z]{2}\d{3,}/g) || []);
  const hit = todo.filter((s) => (text.trim() ? codes.has(String(s.code).toUpperCase()) : true));
  return (
    <Modal title="批量标已发" onClose={onClose} footer={<><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!hit.length} onClick={() => onOk(new Set(hit.map((s) => s.id)))}>把这 {hit.length} 条标成已发</button></>}>
      <div className="stack" style={{ gap: 8 }}>
        <div className="small muted">把发完的客户编码贴进来（一行一个，或整份名单贴回来都行）；空着 = 待发的 {todo.length} 条全部标已发。</div>
        <textarea className="in" style={{ minHeight: 120, width: '100%' }} value={text} onChange={(e) => setText(e.target.value)} placeholder={'CI0039\nCI0066'} aria-label="已发的客户编码" />
        {text.trim() && <div className="small">认出 {codes.size} 个编码，其中 {hit.length} 条在待发名单里。</div>}
      </div>
    </Modal>);
}

// ───────── 备案：没备案 = 现结；提交资料 → HQ 审批（在系统外走）→ 这里记结果 ─────────
function Filing({ A }) {
  const { role } = useApp();
  const [sf, setSf] = useState(''); const [edit, setEdit] = useState(null);
  const canSubmit = hasAny(role, ['manager', 'sales_manager', 'country_manager']);
  const cnt = (k) => A.list.filter((c) => c.hq_filing === k).length;
  const rows = A.list.filter((c) => (sf === 'alarm' ? c.ar.alarm : sf ? c.hq_filing === sf : (c.hq_filing !== 'none' || c.due > 0))).sort((x, y) => (y.ar.alarm - x.ar.alarm) || (y.due - x.due));
  const tg = (k) => () => setSf(sf === k ? '' : k);
  return (
    <>
      <SumBar items={[
        { k: '未备案却有欠款', v: qty(A.list.filter((c) => c.ar.alarm).length), unit: '位', tone: A.list.some((c) => c.ar.alarm) ? 'red' : null, sub: '要么收回，要么补备案', on: sf === 'alarm', onClick: tg('alarm') },
        { k: '审批中', v: qty(cnt('pending')), unit: '位', tone: cnt('pending') ? 'amber' : null, sub: '等 HQ 结果', on: sf === 'pending', onClick: tg('pending') },
        { k: '已备案', v: qty(cnt('approved')), unit: '位', tone: null, sub: '可以按额度 / 账期赊账', on: sf === 'approved', onClick: tg('approved') },
        { k: '已驳回', v: qty(cnt('rejected')), unit: '位', tone: null, sub: '按现结', on: sf === 'rejected', onClick: tg('rejected') },
      ]} note={<>流程：业务主管 / 经理提交 → 国家经理审核 → HQ 业务分管领导审核 → 总经理批准，抄送财务。<Assumed>HQ 的审批先按「在系统外走（飞书 / 邮件）」做：这里只传资料、记状态和结果、留每一步的记录。要在系统里逐级点审批，告诉我再加。</Assumed></>} />
      <div className="card">
        <Grid id="ar-filing" pin="name" rows={rows} empty="没有要处理的备案" onRowClick={(c) => setEdit(c)} columns={[
          { key: 'code', label: '编码', w: 78, render: (c) => <b className="mono">{c.code}</b> },
          { key: 'name', label: '客户', w: 170, render: (c) => <CustLink id={c.id} name={c.name} /> },
          { key: 'tier', label: '档位', w: 96, value: (c) => TIERS[c.tier], render: (c) => <TierPill tier={c.tier} /> },
          { key: 'filing', label: 'HQ 备案', w: 120, value: (c) => (c.ar.alarm ? '未备案有欠款' : FILING[c.hq_filing]), render: (c) => <FilingPill c={c} /> },
          { key: 'hq_filed_on', label: '备案日期', w: 100, render: (c) => dDate(c.hq_filed_on) },
          { key: 'due', label: '未付 XOF', w: 120, type: 'money', value: (c) => c.due, render: (c) => (c.due > 0 ? <b className="red-t2">{money(c.due)}</b> : '') },
          { key: 'credit_limit', label: '额度 XOF', w: 110, type: 'money', value: (c) => c.credit_limit ?? '', render: (c) => (c.credit_limit != null ? money(c.credit_limit) : '') },
          { key: 'credit_days', label: '账期 天', w: 80, type: 'number', value: (c) => c.credit_days ?? '' },
          { key: 'agree', label: '协议客户', w: 150, value: (c) => (c.has_agreement ? '是' : ''), render: (c) => (c.has_agreement ? <><Pill tone="blue">只提醒不拦</Pill> <span className="small muted">{c.agreement_basis}</span></> : '') },
          { key: 'owner', label: '负责销售', w: 90 },
          { key: 'act', label: '', w: 96, sortable: false, render: (c) => <button type="button" className="btn sm" onClick={(e) => { e.stopPropagation(); setEdit(c); }}>{c.hq_filing === 'none' || c.hq_filing === 'rejected' ? (canSubmit || role === 'admin' ? '提交备案' : '查看') : '查看 / 记结果'}</button> },
        ]} />
      </div>
      {edit && <FilingModal c={A.list.find((x) => x.id === edit.id) || edit} onClose={() => setEdit(null)} />}
    </>);
}
export function FilingModal({ c, onClose }) {
  const { role, toast, refresh } = useApp();
  const admin = role === 'admin'; const canSubmit = hasAny(role, ['manager', 'sales_manager', 'country_manager']);
  const { data } = useData(() => q(`select hq_filing_docs as docs, hq_filing_log as log, credit_limit, credit_days, has_agreement, agreement_basis, owner_employee_id from app.customers where id = $1`, [c.id]), [c.id]);
  const d = data?.[0];
  const [docs, setDocs] = useState(null); const [note, setNote] = useState(''); const [limit, setLimit] = useState(null); const [days, setDays] = useState(null);
  const [agree, setAgree] = useState(null); const [basis, setBasis] = useState(null); const [on, setOn] = useState(today());
  if (!d) return <Modal title={c.name} onClose={onClose}><div className="empty">加载中…</div></Modal>;
  const ds = docs ?? d.docs ?? []; const lim = limit ?? (d.credit_limit ?? ''); const dy = days ?? (d.credit_days ?? '');
  const ag = agree ?? !!d.has_agreement; const bs = basis ?? (d.agreement_basis || '');
  const run = async (fn, ok) => { try { await fn(); toast(ok); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  const saveTerms = async () => {
    if (String(lim) !== String(d.credit_limit ?? '') || String(dy) !== String(d.credit_days ?? '')) await call(role, `select app.set_customer_terms($1,$2,$3,$4,$5)`, [c.id, lim === '' ? null : N(lim), dy === '' ? null : N(dy), !!d.has_agreement, d.owner_employee_id]);
    if (ag !== !!d.has_agreement || bs !== (d.agreement_basis || '')) await call(role, `select app.set_customer_agreement($1,$2,$3)`, [c.id, ag, bs]);
  };
  const set = (st, ok) => run(async () => { if (admin) await saveTerms(); await call(role, `select app.set_customer_filing($1,$2,$3,$4,$5)`, [c.id, st, note || null, JSON.stringify(ds), st === 'approved' ? on : null]); }, ok);
  return (
    <Modal title={<>{c.name} <span className="muted small">{c.code}</span> <Pill tone={FILING_TONE[c.hq_filing]}>{FILING[c.hq_filing]}</Pill></>} onClose={onClose} wide
      footer={<>{admin && c.hq_filing !== 'none' && <ConfirmBtn className="btn" title="撤回成未备案？" body="这位客户会回到「没备案 = 现结」。记录会留着。" onOk={() => set('none', `${c.name} 撤回成未备案`)}>撤回成未备案</ConfirmBtn>}
        <span className="grow" />
        {admin && <button type="button" className="btn" onClick={() => run(saveTerms, '额度 / 账期 / 协议存好了')}>只存额度和协议</button>}
        {(canSubmit || admin) && c.hq_filing !== 'approved' && <button type="button" className="btn" disabled={!ds.length} title={ds.length ? '' : '先传资料'} onClick={() => set('pending', `${c.name} 的备案提交了，等 HQ 结果`)}>提交备案</button>}
        {admin && <button type="button" className="btn" disabled={!note.trim()} title="驳回要写原因" onClick={() => set('rejected', `${c.name} 备案驳回`)}>HQ 驳回</button>}
        {admin && <button type="button" className="btn primary" disabled={lim === '' && dy === ''} title="先填 HQ 批的额度或账期" onClick={() => set('approved', `${c.name} 备案通过`)}>HQ 批准</button>}</>}>
      <div className="ar-two">
        <div className="stack" style={{ gap: 10 }}>
          <h4>资料 <span className="muted small">营业执照、资产证明等</span></h4>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>{ds.map((x, i) => <span key={i} className="ar-doc"><Thumb src={x} size={56} label={`${c.name} 备案资料 ${i + 1}`} />{(canSubmit || admin) && <button type="button" className="x" aria-label="删掉这张" onClick={() => setDocs(ds.filter((_, j) => j !== i))}>×</button>}</span>)}</div>
          {(canSubmit || admin) && <PhotoInput value="" onChange={(v) => v && setDocs([...ds, v])} label="加一张资料" camera />}
          <FRow label="说明"><input className="in" value={note} onChange={(e) => setNote(e.target.value)} placeholder="提交说明 / HQ 的意见 / 驳回原因" /></FRow>
          {admin && <FRow label="批准日期"><DatePicker value={on} onChange={setOn} /></FRow>}
        </div>
        <div className="stack" style={{ gap: 10 }}>
          <h4>HQ 批的范围 <span className="muted small">只有中方能改</span></h4>
          <FRow label="额度 XOF"><MoneyIn className="in" disabled={!admin} value={lim} onChange={(e) => setLimit(e.target.value)} placeholder="不填 = 不按额度管" /></FRow>
          <FRow label="账期 天"><input className="in" inputMode="numeric" disabled={!admin} value={dy} onChange={(e) => setDays(e.target.value.replace(/[^\d]/g, ''))} placeholder="不填 = 不按账期管" /></FRow>
          <FRow label="协议客户"><label className="row" style={{ gap: 6 }}><input type="checkbox" disabled={!admin} checked={ag} onChange={(e) => setAgree(e.target.checked)} /><span className="small">只提醒、不拦出库</span></label></FRow>
          {ag && <FRow label="协议依据" req><input className="in" disabled={!admin} value={bs} onChange={(e) => setBasis(e.target.value)} placeholder="哪份协议 / 谁批的" /></FRow>}
          <h4>记录</h4>
          <div className="ar-log">{(d.log || []).length ? [...d.log].reverse().map((x, i) => <div key={i} className="small"><span className="muted">{dt(x.at)}</span> {x.who || ''}：{FILING[x.from]} → <b>{FILING[x.to]}</b>{x.note ? `（${x.note}）` : ''}</div>) : <span className="small muted">还没有备案记录</span>}</div>
        </div>
      </div>
    </Modal>);
}

// ───────── 交接：销售离职 / 调岗——主管提交，国家经理 / 中方审核，通过才移客户 ─────────
function Handover({ A }) {
  const { org, role, toast, refresh, tick } = useApp();
  const { data } = useData(() => Promise.all([q(Q.employees, [org]), q(`select h.*, f.short_name as from_name, t.short_name as to_name, s.short_name as sup_name from app.ar_handovers h
    left join app.employees f on f.id = h.from_employee_id left join app.employees t on t.id = h.to_employee_id left join app.employees s on s.id = h.supervisor_employee_id where h.org_id = $1 order by h.created_at desc limit 50`, [org])]), [org, tick]);
  const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [sup, setSup] = useState(''); const [note, setNote] = useState(''); const [open, setOpen] = useState(null); const [rej, setRej] = useState('');
  const emps = (data?.[0] || []).map((e) => ({ v: e.id, l: e.short_name || e.full_name }));
  const openAll = useOpen();
  const openN = (cid) => (openAll || []).filter((x) => x.customer_id === cid && x.kind !== 'no_statement').length;
  const mine = A.list.filter((c) => c.owner_id === from).sort((x, y) => y.due - x.due);
  const mineOpen = mine.reduce((t, c) => t + openN(c.id), 0);
  const canDecide = hasAny(role, ['country_manager']);
  const submit = async () => { try { await call(role, `select app.ar_handover_submit($1,$2,$3,$4,$5)`, [org, from, to, sup || null, note]); toast('交接提交了，等国家经理 / 中方审核；审核通过客户才移给接任人'); setFrom(''); setTo(''); setNote(''); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  const decide = async (h, ok) => { try { await call(role, `select app.ar_handover_decide($1,$2,$3)`, [h.id, ok, ok ? null : rej]); toast(ok ? `${h.from_name} 名下的客户已移给 ${h.to_name}` : '交接退回了'); setOpen(null); setRej(''); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  const csv = async (name, rows) => { await saveFile(`应收交接-${name}-${A.td}.csv`, new Blob(['﻿' + toCsv([['Code', '客户', '未付 XOF', '最老欠款 天', '最近对账', '客户确认过的对账', '催收记录 条'], ...rows.map((r) => [r.code, r.name, r.due, r.oldest_days ?? r.oldest ?? '', dDate(r.last_statement) || '', dDate(r.statement_confirmed || r.last_confirmed) || '', r.collections ?? ''])])], { type: 'text/csv;charset=utf-8' })); };
  return (
    <>
      <div className="card"><div className="card-h"><h2>新交接 <span className="muted small">交接不清不能离岗；接任人负责后续催收</span></h2></div>
        <div className="card-b"><div className="fgrid">
          <FRow label="交出的人" req><Choice value={from} onChange={setFrom} options={emps} flat={false} placeholder="离职 / 调岗的销售" /></FRow>
          <FRow label="接任的人" req><Choice value={to} onChange={setTo} options={emps.filter((e) => e.v !== from)} flat={false} placeholder="谁接手这些客户" /></FRow>
          <FRow label="监交人"><Choice value={sup} onChange={setSup} options={emps} flat={false} placeholder="本地销售主管" empty="不填" /></FRow>
          <FRow label="说明"><input className="in" value={note} onChange={(e) => setNote(e.target.value)} placeholder="例：Koffi 12 月 15 日离职" /></FRow>
        </div>
        {from && <>
          <div className="row" style={{ margin: '12px 0 6px', gap: 10, flexWrap: 'wrap' }}><b>{emps.find((e) => e.v === from)?.l} 名下 {mine.length} 位客户，未付合计 {money(mine.reduce((t, c) => t + Math.max(0, c.due), 0))} XOF</b>
            <span className="grow" /><button type="button" className="btn sm" disabled={!mine.length} onClick={() => csv(emps.find((e) => e.v === from)?.l, mine)}>导出应收清单 CSV</button></div>
          <Grid id="ar-ho-pre" noTools maxHeight={300} rows={mine} empty="他名下没有客户" columns={[
            { key: 'code', label: '编码', w: 78 }, { key: 'name', label: '客户', w: 170, render: (c) => <CustLink id={c.id} name={c.name} /> },
            { key: 'due', label: '未付 XOF', w: 120, type: 'money', value: (c) => c.due, render: (c) => (c.due > 0 ? <b className="red-t2">{money(c.due)}</b> : money(c.due)) },
            { key: 'oldest', label: '最老', w: 80, type: 'number', value: (c) => c.oldest ?? '', render: (c) => (c.oldest == null ? '' : `${c.oldest} 天`) },
            { key: 'last_statement', label: '最近对账', w: 110, render: (c) => dDate(c.last_statement) || <span className="red-t2">没对过</span> },
            { key: 'last_confirmed', label: '客户确认过', w: 110, render: (c) => dDate(c.last_confirmed) || <span className="muted">没有</span> },
            { key: 'last_collect', label: '最近催收', w: 110, render: (c) => dDate(c.last_collect) },
            { key: 'open', label: '没了结', w: 90, type: 'number', value: (c) => openN(c.id), render: (c) => (openN(c.id) ? <Pill tone="red">{openN(c.id)} 件</Pill> : '') },
          ]} />
          {mineOpen > 0 && <div className="ar-alarm" role="alert" style={{ marginTop: 10 }}><b>他名下还有 {mineOpen} 件没了结的事</b>（退货、差异、没签收、多付…）。交接前先在「没了结的」页签里选他的名字，一件一件处理完；带着半截的事交出去，接任的人对不上账。</div>}
        </>}
        <div className="actbar" style={{ marginTop: 12 }}><button type="button" className="btn primary" disabled={!from || !to} title="先选交出的人和接任的人" onClick={submit}>提交交接</button></div></div></div>
      <div className="card"><div className="card-h"><h2>交接记录</h2></div>
        <Grid id="ar-ho" noTools rows={data?.[1] || []} empty="还没有交接" onRowClick={(h) => setOpen(h)} columns={[
          { key: 'created_at', label: '提交', w: 130, render: (h) => dt(h.created_at) },
          { key: 'from_name', label: '交出', w: 90 }, { key: 'to_name', label: '接任', w: 90 }, { key: 'sup_name', label: '监交', w: 90 },
          { key: 'n', label: '客户', w: 70, type: 'number', value: (h) => (h.snapshot || []).length },
          { key: 'due', label: '未付 XOF', w: 120, type: 'money', value: (h) => (h.snapshot || []).reduce((t, x) => t + Math.max(0, N(x.due)), 0), render: (h) => money((h.snapshot || []).reduce((t, x) => t + Math.max(0, N(x.due)), 0)) },
          { key: 'status', label: '状态', w: 110, render: (h) => <Pill tone={{ submitted: 'amber', approved: 'green', rejected: 'red' }[h.status]}>{{ submitted: '等审核', approved: '已交接', rejected: '退回' }[h.status]}</Pill> },
          { key: 'note', label: '说明', w: 220, render: (h) => [h.note, h.decide_note].filter(Boolean).join(' · ') },
        ]} /></div>
      {open && <Modal title={`${open.from_name} → ${open.to_name} 的应收交接`} wide onClose={() => { setOpen(null); setRej(''); }}
        footer={<><button type="button" className="btn" onClick={() => csv(open.from_name, open.snapshot || [])}>导出这份清单 CSV</button><span className="grow" />
          {open.status === 'submitted' && (canDecide || role === 'admin') && <><input className="in" style={{ width: 200 }} value={rej} onChange={(e) => setRej(e.target.value)} placeholder="不通过写哪里没交清" aria-label="不通过的原因" />
            <button type="button" className="btn" disabled={!rej.trim()} title="写哪里没交清" onClick={() => decide(open, false)}>退回</button>
            <ConfirmBtn className="btn primary" title={`把 ${open.from_name} 名下的客户全部移给 ${open.to_name}？`} body="审核通过后客户的负责销售马上换人，以后的催收和激励都算接任人的。" onOk={() => decide(open, true)}>审核通过，移交客户</ConfirmBtn></>}</>}>
        <div className="small muted" style={{ marginBottom: 8 }}>提交那一刻的应收清单（存档，不随后面的变动改）。</div>
        <Grid id="ar-ho-snap" noTools maxHeight={380} rows={(open.snapshot || []).map((x) => ({ ...x, id: x.customer_id }))} columns={[
          { key: 'code', label: '编码', w: 78 }, { key: 'name', label: '客户', w: 170, render: (c) => <CustLink id={c.customer_id} name={c.name} /> },
          { key: 'due', label: '未付 XOF', w: 120, type: 'money', value: (c) => N(c.due), render: (c) => money(c.due) },
          { key: 'oldest_days', label: '最老 天', w: 80, type: 'number' }, { key: 'last_statement', label: '最近对账', w: 110, render: (c) => dDate(c.last_statement) },
          { key: 'statement_confirmed', label: '客户确认过', w: 110, render: (c) => dDate(c.statement_confirmed) }, { key: 'collections', label: '催收记录', w: 80, type: 'number' },
        ]} />
      </Modal>}
    </>);
}

// ───────── 月度扣款测算（只中方）─────────
function Penalty({ A }) {
  const { org, role, toast, refresh, tick } = useApp();
  const [month, setMonth] = useState(A.td.slice(0, 7)); const [pol, setPol] = useState(null);
  const { data: snaps } = useData(() => q(`select month::text as month, data, created_at from app.ar_penalty_snaps where org_id = $1 order by month desc limit 24`, [org]), [org, tick]);
  const P = useMemo(() => penaltyOf(A.list.filter((c) => c.ar.outAmt > 0).map((c) => ({ c, ar: c.ar })), A.policy), [A]);
  const isCur = month === A.td.slice(0, 7);
  const saved = (snaps || []).find((s) => s.month.slice(0, 7) === month)?.data;
  const prev = (snaps || []).find((s) => s.month.slice(0, 7) < month)?.data;
  const show = isCur ? P : saved;
  const save = async () => { try { await call(role, `select app.ar_penalty_save($1,$2,$3)`, [org, `${month}-01`, JSON.stringify({ ...P, policy: A.policy, as_of: A.td })]); toast(`${month} 的扣款测算存好了`); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <>
      <div className="card"><div className="card-h"><h2>{month} 扣款测算 <span className="muted small">只算超出 HQ 批的额度 / 账期的那部分；只有中方看得到</span>
        <Assumed>我先这么定的：① 不满一个月的利息按天折（月数 = 超出的天数 ÷ 30）；② 没备案客户的欠款全部算超范围，从出库那天起算；③ 备了案的，超账期的单整张算、超额度多出来的从最老的单上算，两样不重复算；④ 金额用西法。哪条不对告诉我。</Assumed></h2>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><MonthPicker value={month} onChange={setMonth} /><button type="button" className="btn sm" onClick={() => setPol(A.policy)}>改参数</button>
          {isCur && <button type="button" className="btn sm primary" onClick={save}>{saved ? '用现在的数重存本月' : '存成本月快照'}</button>}</div></div>
        <div className="card-b">
          {!show ? <div className="muted">{month} 没有存过测算。只有当月能按现在的数算；以前的月份看当时存的快照。</div> : <>
            {show.undecided?.length > 0 && <div className="ar-alarm" role="alert"><b>{show.undecided.join('、')} 这一档扣多少还没定</b>（制度原文没写）：这些欠款的本金现在按 0 算，定了以后在「改参数」里填。</div>}
            <div className="bigsum ar-pen">
              <div className="sb-i static ar-main"><div className="k">合计要扣</div><div className={`v ${show.total ? 'red-t2' : ''}`}>{money(show.total)}<small> XOF</small></div>
                <div className="sb-sub">{prev ? `比上次存的 ${show.total - N(prev.total) >= 0 ? '多扣（要补）' : '少扣（要退）'} ${money(Math.abs(show.total - N(prev.total)))}` : '以前没存过，没法比'}</div></div>
              <div className="sb-i static"><div className="k">超范围金额</div><div className="v">{money(show.outAmt)}<small> XOF</small></div><div className="sb-sub">{show.rows.length} 笔</div></div>
              <div className="sb-i static"><div className="k">利息</div><div className="v">{money(show.interest)}<small> XOF</small></div><div className="sb-sub">月利率 {A.policy.interest_pct}%</div></div>
              <div className="sb-i static"><div className="k">本金扣款</div><div className="v">{money(show.principal)}<small> XOF</small></div><div className="sb-sub">按账龄档</div></div>
            </div>
            <h4 style={{ margin: '14px 0 6px' }}>谁承担</h4>
            <div className="ar-shares">{show.shares.map((s, i) => <div key={i}><span className="muted small">{s.title}{s.name ? ` · ${s.name}` : ''}{!s.name && s.pct === 0 ? '（没人，并给别人）' : ''}</span><b>{s.pct}%</b><b>{money(s.amount)} XOF</b>
              {prev?.shares?.[i] && <span className="small muted">{s.amount - N(prev.shares[i].amount) >= 0 ? '补' : '退'} {money(Math.abs(s.amount - N(prev.shares[i].amount)))}</span>}</div>)}</div>
            <h4 style={{ margin: '14px 0 6px' }}>明细</h4>
            <Grid id="ar-pen" rows={show.rows.map((r, i) => ({ ...r, id: `${r.deal_id}-${i}` }))} empty="没有超范围的欠款 ✓" maxHeight={420} columns={[
              { key: 'code', label: '编码', w: 78 }, { key: 'name', label: '客户', w: 160, render: (r) => <CustLink id={r.customer_id} name={r.name} /> },
              { key: 'biz_no', label: '订单', w: 130, render: (r) => <DealLink id={r.deal_id} no={r.biz_no} /> },
              { key: 'why', label: '为什么算', w: 86, render: (r) => <Pill tone={r.why === '没备案' ? 'red' : 'amber'}>{r.why}</Pill> },
              { key: 'out', label: '超范围 XOF', w: 120, type: 'money', value: (r) => r.out, render: (r) => money(r.out) },
              { key: 'age', label: '账龄 天', w: 80, type: 'number' }, { key: 'bracket', label: '档', w: 100 },
              { key: 'pct', label: '扣本金', w: 80, value: (r) => r.pct ?? -1, render: (r) => (r.pct == null ? <Pill tone="red">没定</Pill> : `${r.pct}%`) },
              { key: 'principal', label: '本金 XOF', w: 110, type: 'money', value: (r) => r.principal, render: (r) => money(r.principal) },
              { key: 'lateDays', label: '计息 天', w: 80, type: 'number' },
              { key: 'interest', label: '利息 XOF', w: 110, type: 'money', value: (r) => r.interest, render: (r) => money(r.interest) },
            ]} foot={(rs) => ({ code: `${rs.length} 笔`, out: money(rs.reduce((t, r) => t + r.out, 0)), principal: money(rs.reduce((t, r) => t + r.principal, 0)), interest: money(rs.reduce((t, r) => t + r.interest, 0)) })} />
          </>}
        </div></div>
      {pol && <PolicyModal pol={pol} onClose={() => setPol(null)} />}
    </>);
}
function PolicyModal({ pol: p0, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const [p, setP] = useState(() => JSON.parse(JSON.stringify(p0)));
  const sumPct = p.shares.reduce((t, s) => t + N(s.pct), 0);
  const save = async () => { try { await call(role, `select app.set_org_setting($1,'ar_policy',$2)`, [org, JSON.stringify(p)]); toast('应收制度参数存好了'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  const up = (k, i, f, v) => setP({ ...p, [k]: p[k].map((x, j) => (j === i ? { ...x, [f]: v } : x)) });
  return (
    <Modal title="应收制度参数" wide onClose={onClose} footer={<><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={sumPct !== 100} title="承担比例加起来要等于 100%" onClick={save}>保存</button></>}>
      <div className="ar-two">
        <div className="stack" style={{ gap: 10 }}>
          <h4>出库这道闸</h4>
          <label className="row" style={{ gap: 8, alignItems: 'flex-start' }}><input type="checkbox" checked={p.cash_overnight !== false} onChange={(e) => setP({ ...p, cash_overnight: e.target.checked })} style={{ marginTop: 3 }} />
            <span>没设账期 = 现金客户：<b>当天结清，过夜没结清就标红、不再出货</b><div className="small muted">差 1 块也算。收清自动放开；这条中方也不能放行，要给账期就到客户档案里设。</div></span></label>
          <label className="row" style={{ gap: 8, alignItems: 'flex-start' }}><input type="checkbox" checked={p.return_same_day !== false} onChange={(e) => setP({ ...p, return_same_day: e.target.checked })} />
            <span>退货必须当天对清：<b>过了收到退货当天没对账，这位客户不让出库</b><div className="small muted">对账要放客户确认的截图。对清了自动放开；中方可以在订单上放行并写原因。</div></span></label>
          <h4>拖几天算「没了结」</h4>
          <FRow label="出库没签收"><input className="in" inputMode="numeric" style={{ width: 100 }} value={p.unsigned_days ?? 2} onChange={(e) => setP({ ...p, unsigned_days: N(e.target.value.replace(/\D/g, '')) })} /><span className="small muted"> 天</span></FRow>
          <FRow label="收款没确认到账"><input className="in" inputMode="numeric" style={{ width: 100 }} value={p.unverified_days ?? 2} onChange={(e) => setP({ ...p, unverified_days: N(e.target.value.replace(/\D/g, '')) })} /><span className="small muted"> 天</span></FRow>
          <h4>利息</h4>
          <FRow label="月利率 %"><input className="in" inputMode="decimal" style={{ width: 100 }} value={p.interest_pct} onChange={(e) => setP({ ...p, interest_pct: e.target.value.replace(/[^\d.]/g, '') })} /></FRow>
          <h4>本金按账龄扣</h4>
          {p.brackets.map((b, i) => <FRow key={i} label={BUCKETS[i]?.[2] || `${b.lo}+ 个月`}><input className="in" inputMode="numeric" style={{ width: 100 }} value={b.pct ?? ''} placeholder="没定" onChange={(e) => up('brackets', i, 'pct', e.target.value === '' ? null : N(e.target.value.replace(/[^\d.]/g, '')))} /><span className="small muted"> %{b.pct == null ? '　制度原文没写这一档，先空着' : ''}</span></FRow>)}
        </div>
        <div className="stack" style={{ gap: 10 }}>
          <h4>谁承担 <span className={`small ${sumPct === 100 ? 'muted' : 'red-t2'}`}>合计 {sumPct}%</span></h4>
          {p.shares.map((s, i) => <div key={i} className="ar-share-row">
            <input className="in" value={s.title} onChange={(e) => up('shares', i, 'title', e.target.value)} aria-label="岗位" />
            <input className="in" value={s.name || ''} placeholder="是谁（空着 = 没人）" onChange={(e) => up('shares', i, 'name', e.target.value)} aria-label="姓名" />
            <input className="in" inputMode="numeric" style={{ width: 70 }} value={s.pct} onChange={(e) => up('shares', i, 'pct', N(e.target.value.replace(/[^\d.]/g, '')))} aria-label="比例 %" /><span className="small muted">%</span>
          </div>)}
          <div className="small muted">岗位没填人的，比例并给国家经理（制度：没有产品线销售经理的，那 40% 也由国家经理承担）。</div>
        </div>
      </div>
    </Modal>);
}

// ───────── 飞书核对：把飞书多维表格贴进来，和系统的数并排（只核对，不写进应收）─────────
function Feishu({ A }) {
  const { role, toast, refresh } = useApp();
  const [text, setText] = useState(''); const [busy, setBusy] = useState(false);
  const parsed = useMemo(() => (text.trim() ? parseFeishu(text.split(/\r?\n/).map((l) => l.split('\t'))) : []), [text]);
  const D = useMemo(() => (parsed?.length ? feishuDiff(parsed, A.list) : null), [parsed, A]);
  const fill = D ? D.rows.filter((r) => r.id && !r.group_now && r.group_default) : [];
  const fillGroups = async () => { setBusy(true); try { for (const r of fill) await call(role, `select app.set_customer_group($1,$2)`, [r.id, r.grp || r.group_default]); toast(`${fill.length} 位客户的群名填上了，去「催账」页逐个核对`); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); } };
  const cols = [
    { key: 'code', label: 'Code', w: 84 }, { key: 'nom', label: '飞书 Nom', w: 180 }, { key: 'sys_name', label: '系统客户', w: 160, render: (r) => (r.id ? <CustLink id={r.id} name={r.sys_name} /> : <Pill tone="red">系统里没有这个编码</Pill>) },
    { key: 'reste', label: '飞书未付', w: 120, type: 'money', value: (r) => r.reste, render: (r) => money(r.reste) },
    { key: 'sys_due', label: '系统未付', w: 120, type: 'money', value: (r) => r.sys_due ?? '', render: (r) => (r.sys_due == null ? '' : money(r.sys_due)) },
    { key: 'diff', label: '差（飞书 − 系统）', w: 140, type: 'money', value: (r) => r.diff ?? '', render: (r) => (r.diff == null ? '' : Math.abs(r.diff) < 1 ? <Pill tone="green">一致</Pill> : <b className="red-t2">{money(r.diff)}</b>) },
    { key: 'group_now', label: '系统里的群名', w: 160 }, { key: 'group_default', label: '默认群名（Nom 去掉 /编号）', w: 190, value: (r) => r.grp || r.group_default },
    { key: 'staff', label: '员工', w: 90 },
  ];
  return (
    <>
      <div className="card"><div className="card-h"><h2>贴飞书表 <span className="muted small">只用来核对；正式应收以系统里的出库和收款为准</span>
        <Info>在飞书多维表格里连表头选中 Code、Nom、Prix Total、Montant reçu、Rester à payer（可以带 员工、群名），复制，粘贴到下面。系统按 Code 对上客户，把两边的未付并排；不会改任何账。</Info></h2></div>
        <div className="card-b"><textarea className="in" style={{ width: '100%', minHeight: 110 }} value={text} onChange={(e) => setText(e.target.value)} placeholder="把飞书表格内容粘贴到这里" aria-label="飞书表格内容" />
          {text.trim() && !D && <div className="small red-t2" style={{ marginTop: 6 }}>没读到数据：复制时带上表头，至少要有 Code 和 Rester à payer 两列。</div>}</div></div>
      {D && <>
        <SumBar items={[
          { k: '读到', v: qty(D.rows.length), unit: '位', sub: `飞书未付合计 ${money(D.rows.reduce((t, r) => t + Math.max(0, r.reste), 0))}` },
          { k: '编码对不上', v: qty(D.unmatched.length), unit: '位', tone: D.unmatched.length ? 'red' : null, sub: '系统里没有这个编码，要你确认' },
          { k: '金额不一样', v: qty(D.mismatched.length), unit: '位', tone: D.mismatched.length ? 'red' : null, sub: `差额合计 ${money(D.mismatched.reduce((t, r) => t + r.diff, 0))}` },
          { k: '系统有、飞书没有', v: qty(D.onlySys.length), unit: '位', tone: D.onlySys.length ? 'amber' : null, sub: '系统里有余额，飞书表里没出现' },
        ]} />
        <div className="card"><div className="card-h"><h2>差异表</h2><div className="row" style={{ gap: 8 }}>
          <ConfirmBtn className="btn sm" disabled={!fill.length || busy} tip={fill.length ? '' : '没有要填的'} title={`给 ${fill.length} 位还没有群名的客户填上默认群名？`} body="默认群名 = 飞书 Nom 去掉「/编号」。填完请到「催账」页逐个核对，群名不对的直接在那里改。已经有群名的不动。" onOk={fillGroups}>把默认群名填给 {fill.length} 位没群名的</ConfirmBtn></div></div>
          <Grid id="ar-feishu" rows={[...D.unmatched, ...D.mismatched, ...D.rows.filter((r) => r.id && Math.abs(r.diff) < 1)].map((r) => ({ ...r, id: r.code }))} columns={cols} maxHeight={520} />
          {D.onlySys.length > 0 && <div className="card-b small">系统有余额、飞书表里没有的：{D.onlySys.map((c) => <span key={c.id} style={{ marginRight: 10 }}><CustLink id={c.id} name={`${c.code} ${c.name}`} /> {money(c.due)}</span>)}</div>}
        </div>
      </>}
    </>);
}

// ───────── 客户档案里的「应收」块：备案 / 信用 / 账龄 / 对账记录 / 催收记录 / 例外放行 ─────────
export function CustomerAr({ id }) {
  const { org, role, toast, refresh, tick } = useApp();
  const A = useAr();
  const { data } = useData(() => Promise.all([
    q(`select * from app.ar_statements where customer_id = $1 order by as_of desc, created_at desc limit 30`, [id]),
    q(`select k.*, e.short_name as emp from app.ar_collections k left join app.employees e on e.id = k.employee_id where k.customer_id = $1 order by k.on_date desc, k.created_at desc limit 30`, [id]),
    q(`select d.id, d.biz_no, d.credit_released_at as at, d.credit_release_note as note, (select coalesce(e.short_name, e.full_name) from app.members m join app.employees e on e.id = m.employee_id where m.user_id = d.credit_released_by limit 1) as who
       from app.deals d where d.customer_id = $1 and d.credit_released_at is not null order by d.credit_released_at desc limit 20`, [id]),
    q(Q.employees, [org])]), [id, org, tick]);
  const [filing, setFiling] = useState(false); const [add, setAdd] = useState(null);
  const openAll = useOpen();
  const c = A?.list.find((x) => x.id === id);
  if (!c || !data) return null;
  const mine = (openAll || []).filter((x) => x.customer_id === id);
  const [sts, cols, rels, emps] = data;
  const saveCol = async () => { try { await call(role, `select app.ar_collection_add($1,$2)`, [id, JSON.stringify(add)]); toast('催收记录记下了'); setAdd(null); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <div className="card" id="cust-ar">
      <div className="card-h"><h2>应收 <FilingPill c={c} /> <span className="muted small">{CREDIT_TYPE[c.ar.type]}{c.ar.filed && c.credit_limit != null ? ` · 额度 ${money(c.credit_limit)}` : ''}{c.ar.filed && c.credit_days != null ? ` · 账期 ${c.credit_days} 天` : ''}{c.has_agreement ? ` · 协议客户只提醒（${c.agreement_basis || '没写依据'}）` : ''}</span></h2>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><button type="button" className="btn sm" onClick={() => setFiling(true)}>备案 / 额度</button><button type="button" className="btn sm" onClick={() => setAdd({ on_date: today(), method: '电话' })}>＋ 催收记录</button></div></div>
      <div className="card-b">
        <CreditCard c={c} />
        {c.ar.alarm && <div className="ar-alarm" role="alert"><b>没备案却有欠款 {money(c.due)} XOF。</b>制度：没备案的客户一律现结。</div>}
        {mine.length > 0 && <div className="ar-open"><b>{mine.length} 件没了结</b>{mine.map((x, i) => <div key={i} className="ar-line"><Pill tone={itemTone(x)}>{x.days} 天</Pill><b>{itemName(x)}</b>{x.deal_id && <DealLink id={x.deal_id} no={x.biz_no} />}{x.amount != null && <span>{money(x.amount)}</span>}<span className="small muted">{OPEN_KIND[x.kind]?.[2]}</span></div>)}</div>}
        <div className="ar-buckets">{BUCKETS.map((b, i) => <div key={i}><span className="muted small">{b[2]}</span><b className={c.ar.buckets[i] && BT[i] ? `${BT[i]}-t2` : ''}>{c.ar.buckets[i] ? money(c.ar.buckets[i]) : '—'}</b></div>)}
          <div><span className="muted small">超范围</span><b className={c.ar.outAmt ? 'red-t2' : ''}>{c.ar.outAmt ? money(c.ar.outAmt) : '—'}</b></div></div>
        <div className="ar-two" style={{ marginTop: 12 }}>
          <div><h4>对账记录</h4>{sts.length ? sts.map((s) => <div key={s.id} className="ar-line"><span>{dDate(s.as_of)}</span><b>{money(s.due)}</b><Pill tone={ST[s.status][0]}>{ST[s.status][1]}</Pill>{s.confirm_proof && <Thumb src={s.confirm_proof} size={26} label="对账确认" />}{s.confirm_note && <span className="small muted">「{s.confirm_note}」</span>}</div>) : <div className="small muted">还没发过对账。有账期的客户至少每月对一次。</div>}</div>
          <div><h4>催收记录</h4>{cols.length ? cols.map((k) => <div key={k.id} className="ar-line"><span>{dDate(k.on_date)}</span><span>{k.emp || ''}{k.method ? ` · ${k.method}` : ''}</span>{k.promise_on && <Pill tone={dDate(k.promise_on) < today() ? 'red' : 'amber'}>答应 {dDate(k.promise_on)}{k.promise_amount ? ` 付 ${money(k.promise_amount)}` : ''}</Pill>}<span className="small">{k.result}</span></div>) : <div className="small muted">还没有催收记录。</div>}
            {rels.length > 0 && <><h4 style={{ marginTop: 10 }}>例外放行</h4>{rels.map((r) => <div key={r.id} className="ar-line"><span>{dDate(r.at)}</span><DealLink id={r.id} no={r.biz_no} /><span className="small">{r.who || ''}：{r.note}</span></div>)}</>}</div>
        </div>
      </div>
      {filing && <FilingModal c={c} onClose={() => setFiling(false)} />}
      {add && <Modal title={`${c.name} 催收记录`} onClose={() => setAdd(null)} footer={<><span className="grow" /><button type="button" className="btn" onClick={() => setAdd(null)}>取消</button><button type="button" className="btn primary" disabled={!add.result?.trim() && !add.promise_on} title="写结果，或填客户答应哪天付" onClick={saveCol}>记下</button></>}>
        <div className="fgrid">
          <FRow label="日期"><DatePicker value={add.on_date} onChange={(v) => setAdd({ ...add, on_date: v })} /></FRow>
          <FRow label="谁催的"><Choice value={add.employee_id || ''} onChange={(v) => setAdd({ ...add, employee_id: v })} options={emps.map((e) => ({ v: e.id, l: e.short_name || e.full_name }))} flat={false} placeholder="选员工" /></FRow>
          <FRow label="怎么联系的"><Choice value={add.method} onChange={(v) => setAdd({ ...add, method: v })} options={['电话', 'WhatsApp', '上门']} /></FRow>
          <FRow label="答应哪天付"><DatePicker value={add.promise_on || ''} onChange={(v) => setAdd({ ...add, promise_on: v })} /></FRow>
          <FRow label="答应付多少"><MoneyIn className="in" value={add.promise_amount || ''} onChange={(e) => setAdd({ ...add, promise_amount: e.target.value })} placeholder="XOF，可以不填" /></FRow>
          <FRow label="结果"><input className="in" value={add.result || ''} onChange={(e) => setAdd({ ...add, result: e.target.value })} placeholder="例：说货款月底到，到时再打" /></FRow>
        </div>
      </Modal>}
    </div>);
}
