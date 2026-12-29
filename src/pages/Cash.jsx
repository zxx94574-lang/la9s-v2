// 资金账户 / 公户 (Frank 2026-10-29)
// 公户在员工名下 → 到账先挂在账户上（不动客户欠款），中方认领到客户才冲账；热线报「客户说付了」自动找对得上的到账。
// 持有人最多压 500 万、最长 7 天（每个账户自己设）；交款要中方确认收到才算；支出超过审批线要中方批。
import { WithdrawModal, showSaved } from '../components/Fin653.jsx';
import { CashGapsCard, cnReceipts } from '../components/CashGaps.jsx';
import { RuleGear } from '../components/Rules.jsx';
import { regBase } from '../lib/optRegistry.js';
import { useControls, CONTROL_TABS, ControlPanels, ControlAlerts, RefundModal } from './CashControls.jsx';
import { OptChoice, useOpts } from '../components/Opts.jsx';
import HolderLedger, { VerifyHolderExpense } from '../components/HolderLedger.jsx';
import { PostRulesButton } from '../components/PostRules.jsx';
import RemitCard from '../components/Remit.jsx';
import { FobDirectCard } from '../components/FobDirect.jsx';
import { CustLink } from '../components/Archives.jsx';
import React, { useEffect, useMemo, useState } from 'react';
import { readIntent, useIntent } from '../components/MobileSheet.jsx';
import { q, call } from '../db/client.js';
import * as Q from '../db/queries.js';
import { useApp, useData, Pill, Modal, PhotoInput, DatePicker, Thumb, LazyThumb, BigNum, Choice, MoneyIn, Info, usePeriod, PeriodBar, useKeep, clearKeep, MoreMenu } from '../components/ui.jsx';
import Grid from '../components/Grid.jsx';
import CustomerSelect from '../components/CustomerSelect.jsx';
import { can, PAY_METHODS } from '../lib/domain.js';
import { money, dDate, today, friendlyError } from '../lib/format.js';
import { MetricStrip } from '../components/Metric.jsx';

export const EXPENSE_CATS = ['交通费（出租车 / Yango）', '话费 / 网费', '运费 / 清关', '房租', '工资 / 补贴', '餐费', '水电', '办公用品', '采购付款', '其他'];
const KIND_L = { opening: '期初', deposit: '到账', handover: '交款', expense: '支出', bank_out: '流水出账', transfer_out: '互转转出', transfer_in: '互转转入', count_adjust: '盘点调整' };
// 220: 流水分类照 Frank「基本信息」表 (中方在 选项设置 改: org_settings cash_classes)
export const CASH_CLASSES = { biz: ['备件', '回收', '商企', '配件'], flow: ['运营费用', '采购支出', '账户互转-收款', '账户互转-付款', '回款HQ', '收客户货款'],
  subject: ['办公费', '差旅费', '业务招待费', '生活费', '租赁费', '福利费', '本地物流费', '国际物流费', '人工成本', '维修费', '物料消耗', '退款', '其他'] };
const STATUS_L = { unclaimed: ['待认领', 'amber'], claimed: ['已认领', 'green'], other_income: ['其他收入', 'gray'], pending: ['待中方确认', 'amber'],
  confirmed: ['已确认', 'green'], approved: ['已批', 'green'], rejected: ['不同意', 'red'], unexplained: ['待说明', 'amber'], in_transit: ['在途', 'amber'] };
const ACC_KIND = { bank: '银行公户', cash: '现金', wave: 'Wave', orange: 'Orange', other: '其他' };

export default function Cash() {
  const { org, role, toast, refresh } = useApp();
  // 523: 从经营总览「日常开支」点进来 → 直接开「流水」页签、只看支出 (sessionStorage la9s.cash.kind, 用一次就清)
  const [onlyKind, setOnlyKind] = useState(() => { try { const k = sessionStorage.getItem('la9s.cash.kind') || ''; sessionStorage.removeItem('la9s.cash.kind'); return k; } catch { return ''; } });
  const [tab, setTab] = useState('moves');   // 12-04 Frank：流水表要一进来就看得到（以前藏在第 4 个页签）
  const [bizF, setBizF] = useState('');
  const P = usePeriod('cash'); const range = [P.from, P.to];
  const [modal, setModal] = useState(null);
  const [dragAcc, setDragAcc] = useState(null);
  const dropAcc = async (target) => {
    const ids = data.acc.map((a) => a.account_id); const from = ids.indexOf(dragAcc), to = ids.indexOf(target); setDragAcc(null);
    if (from < 0 || to < 0 || from === to) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    try { for (let i = 0; i < ids.length; i += 1) await call(role, `select app.set_cash_account_opts($1,$2)`, [ids[i], JSON.stringify({ sort: i + 1 })]); refresh(); } catch (e) { toast(friendlyError(e), 'err'); }
  };
  const { data } = useData(async () => {
    const [accAll, open, notices, moves, customers, [cls], pend, staff, cn] = await Promise.all([q(Q.cashHoldings, [org]), q(Q.cashOpen, [org]), q(Q.paymentNotices, [org]),
      q(Q.cashMoves, [org, range[0], range[1]]), q(Q.customers, [org]), q(`select value from app.org_settings where org_id = $1 and key = 'cash_classes'`, [org]),
      call(role, `select * from app.cash_pending($1)`, [org]).catch(() => []),
      q(`select id, short_name, sys_role from app.employees where org_id = $1 and deleted_at is null and coalesce(active, true) order by (sys_role in ('recycler','recycle_manager')) desc, short_name`, [org]).catch(() => []), cnReceipts(org, range[0], range[1])]);
    const pmap = Object.fromEntries((pend || []).map((x) => [x.account_id, x]));
    const acc = accAll.filter((a) => a.active !== false).map((a) => ({ ...a, pend_n: pmap[a.account_id]?.n || 0, pend_amount: Number(pmap[a.account_id]?.amount || 0) }));
    for (const m of moves) if (!m.biz_type && (m.receipt_id || m.customer_id)) { m.biz_type = '备件'; m.flow_class = m.flow_class || '收客户货款'; }   // 564: 系统里的收款默认「备件」
    return { acc, accAll, open, notices, moves: cn.length ? [...moves, ...cn].sort((a, b) => String(dDate(b.on_date)).localeCompare(String(dDate(a.on_date)))) : moves, customers, staff: staff || [], classes: { ...CASH_CLASSES, ...(cls?.value || {}) } };
  }, [org, range[0], range[1]]);
  const ctl = useControls();   // 220: 待核对到账 / 员工代收 / 对账盘点 / 月结 / 在途
  const custName = useMemo(() => Object.fromEntries((data?.customers || []).map((c) => [c.id, `${c.code || c.temp_code} ${c.name}`])), [data]);
  const canReg = can(role, 'cash_register'), canNotice = can(role, 'payment_notice');   // 11-26 手机「新建」卡片：登记支出 / 交款 / 客户说付了 直接弹出
  const intents = [...(canReg ? ['expense', 'handover', 'withdraw'] : []), ...(canNotice ? ['notice'] : [])];
  useEffect(() => { const k = intents.find((x) => readIntent(x)); if (k) setModal({ t: k }); }, [canReg, canNotice]);   // eslint-disable-line react-hooks/exhaustive-deps
  useIntent(intents, (k) => setModal({ t: k }));
  if (!data) return <div className="empty">加载中…</div>;
  const reg = can(role, 'cash_register'), dec = can(role, 'cash_decide'), notice = can(role, 'payment_notice');
  const openNotices = data.notices.filter((n) => n.status === 'open');
  const unclaimed = data.open.filter((m) => m.status === 'unclaimed');
  const pending = data.open.filter((m) => m.status === 'pending' || m.status === 'unexplained');
  const pubIds = new Set(data.acc.filter((x) => x.is_public).map((x) => x.account_id));
  const heldXof = (cur) => data.acc.filter((x) => x.is_public && x.currency === cur).reduce((t, x) => t + Number(x.balance || 0), 0);
  const st = (s) => { const [l, tone] = STATUS_L[s] || [s, 'gray']; return <Pill tone={tone}>{l}</Pill>; };

  const openCols = [
    { key: 'on_date', label: '日期', w: 100, render: (m) => dDate(m.on_date) },
    { key: 'account', label: '账户', w: 130 },
    { key: 'amount', label: '金额', w: 120, value: (m) => Number(m.amount), render: (m) => <b>{money(m.amount, m.currency)}</b> },
    { key: 'payer', label: '付款人（流水上）', w: 150 },
    { key: 'ref', label: '流水号', w: 110, render: (m) => <span className="mono small">{m.source === 'statement' && m.ref?.length === 32 ? '—' : m.ref}</span> },
    { key: 'proof', label: '凭证', w: 60, render: (m) => m.proof && <Thumb src={m.proof} size={30} /> },
    { key: 'match', label: '自动配对', w: 200, value: (m) => (m.matches || []).map((x) => custName[x.customer_id]).join(' / '),
      render: (m) => (m.matches?.length ? <span className="row" style={{ gap: 4 }}>{m.matches.map((x) => <Pill key={x.notice_id} tone={x.n > 1 ? 'amber' : 'green'}>{custName[x.customer_id]}{x.gap ? ` ±${x.gap}天` : ''}</Pill>)}</span> : <span className="muted small">没有对得上的付款通知</span>) },
    { key: 'act', label: '', w: 230, render: (m) => dec && <span className="row" style={{ gap: 4 }}>
      <button type="button" className="btn sm primary" onClick={() => setModal({ t: 'claim', m })}>认领到客户</button>
      <button type="button" className="btn sm" onClick={() => setModal({ t: 'other', m })}>不是客户的钱</button></span> },
  ];
  const pendCols = [
    { key: 'on_date', label: '日期', w: 100, render: (m) => dDate(m.on_date) },
    { key: 'kind', label: '类型', w: 90, value: (m) => KIND_L[m.kind], render: (m) => KIND_L[m.kind] },
    { key: 'account', label: '账户', w: 130 },
    { key: 'amount', label: '金额', w: 120, value: (m) => Number(m.amount), render: (m) => <b>{money(m.amount, m.currency)}</b> },
    { key: 'category', label: '科目', w: 140 },
    { key: 'note', label: '说明', w: 200 },
    { key: 'proof', label: '凭证', w: 60, render: (m) => m.proof && <Thumb src={m.proof} size={30} /> },
    { key: 'status', label: '状态', w: 100, render: (m) => st(m.status) },
    { key: 'act', label: '', w: 210, render: (m) => (dec || (m.kind === 'expense' && pubIds.has(m.account_id) && can(role, 'receipt'))) && (m.status === 'unexplained'
      ? <button type="button" className="btn sm primary" onClick={() => setModal({ t: 'explain', m })}>说明这笔出账</button>
      : m.kind === 'expense' && pubIds.has(m.account_id) ? <button type="button" className="btn sm primary" onClick={() => setModal({ t: 'hverify', m })}>核对（选分类）</button>
      : <span className="row" style={{ gap: 4 }}><button type="button" className="btn sm primary" onClick={() => decide(m, true)}>{m.kind === 'handover' ? '确认收到' : '同意'}</button>
        <button type="button" className="btn sm" onClick={() => setModal({ t: 'reject', m })}>不同意</button></span>) },
  ];
  const noticeCols = [
    { key: 'paid_on', label: '客户说哪天付', w: 110, render: (n) => dDate(n.paid_on) },
    { key: 'name', label: '客户', w: 180, value: (n) => `${n.code} ${n.name}`, render: (n) => <><span className="mono muted">{n.code}</span> <CustLink id={n.customer_id} name={n.name} /></> },
    { key: 'amount', label: '金额', w: 120, value: (n) => Number(n.amount), render: (n) => money(n.amount, n.currency) },
    { key: 'method', label: '方式', w: 80, value: (n) => PAY_METHODS[n.method] || n.method, render: (n) => PAY_METHODS[n.method] || n.method },
    { key: 'proof', label: '截图', w: 60, render: (n) => n.proof && <Thumb src={n.proof} size={30} /> },
    { key: 'note', label: '说明', w: 160 },
    { key: 'status', label: '状态', w: 140, render: (n) => (n.status === 'matched' ? <Pill tone="green">已认领</Pill> : Number(n.candidates) ? <Pill tone="blue">有对得上的到账</Pill> : <Pill tone="amber">还没看到到账</Pill>) },
  ];
  const moveCols = [
    { key: 'on_date', label: '日期', w: 100, render: (m) => dDate(m.on_date) },
    { key: 'account', label: '账户', w: 130 },
    { key: 'kind', label: '类型', w: 80, value: (m) => KIND_L[m.kind], render: (m) => KIND_L[m.kind] },
    { key: 'in', label: '进', w: 110, value: (m) => (m.sign > 0 ? Number(m.amount) : 0), render: (m) => (m.cn ? <span className="muted" title="国内收的人民币，不进本地账户，所以不算进余额">¥{money(m.amount, 'CNY')}</span> : m.sign > 0 ? money(m.amount, m.currency) : '') },
    { key: 'out', label: '出', w: 110, value: (m) => (m.sign < 0 ? Number(m.amount) : 0), render: (m) => (m.sign < 0 ? money(m.amount, m.currency) : m.sign === 0 && m.kind !== 'deposit' ? <span className="muted">{money(m.amount, m.currency)}（未生效）</span> : '') },
    { key: 'who', label: '客户 / 付款人', w: 200, value: (m) => m.customer || m.payer || '',
      render: (m) => (m.customer ? <><span className="mono muted">{m.code}</span> {m.customer} <span className="muted small">{m.rcv_no}</span></> : m.payer) },
    { key: 'note', label: '说明', w: 200, value: (m) => [m.qty && `${m.qty}@${m.staff || '—'}`, m.seller, m.note, m.decide_note].filter(Boolean).join(' · ') },
    { key: 'qty', label: '数量', w: 70, type: 'number', hidden: true, value: (m) => (m.qty == null ? null : Number(m.qty)) },
    { key: 'staff', label: '员工', w: 100, hidden: true },
    { key: 'biz_type', label: '业务类别', w: 100, edit: cls('biz_type', 'biz') },
    { key: 'flow_class', label: '收支大类', w: 130, edit: cls('flow_class', 'flow') },
    { key: 'category', label: '一级科目', w: 120, edit: cls('category', 'subject') },
    { key: 'by_name', label: '经手人', w: 100 },
    { key: 'status', label: '状态', w: 100, render: (m) => st(m.status) },
    { key: 'proof', label: '凭证', w: 60, value: (m) => (m.has_proof ? '有' : ''), render: (m) => <LazyThumb has={m.has_proof} load={async () => (await q(`select proof from app.cash_moves where id = $1`, [m.id]))[0]?.proof} /> },
  ];
  function cls(k, list) {
    return (m) => (!m.cn && (can(role, 'receipt') || role === 'admin') ? { type: 'select', value: m[k] || '', options: [['', '—'], ...data.classes[list].map((o) => [o, o]), ...(m[k] && !data.classes[list].includes(m[k]) ? [[m[k], m[k]]] : [])],
      onChange: async (v, meta) => { const n = { biz_type: m.biz_type, flow_class: m.flow_class, category: m.category, [k]: v };
        try { await call(role, `select app.classify_move($1,$2,$3,$4)`, [m.id, n.biz_type || '', n.flow_class || '', n.category || '']); m[k] = v; if (!meta?.batch || meta.last) { toast('已保存'); refresh(); } } catch (e) { toast(friendlyError(e), 'err'); } } } : null);
  }
  const decide = async (m, ok) => {
    try { const [{ s }] = await call(role, `select app.decide_move($1,$2,null) as s`, [m.id, ok]); toast(s === 'confirmed' ? '已确认收到交款' : '已同意'); refresh(); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };

  const TABS = [['moves', '账户流水', null], ['open', '待认领到账', unclaimed.length], ['pending', '待中方处理', pending.length], ['notices', '付款通知', openNotices.length], ...CONTROL_TABS(ctl)];
  const bizList = [...new Set([...data.classes.biz, ...data.moves.map((m) => m.biz_type).filter(Boolean)])];
  const movesShown = data.moves.filter((m) => (!onlyKind || m.kind === onlyKind) && (!bizF || (bizF === '-' ? !m.biz_type : m.biz_type === bizF)));
  const outSum = movesShown.reduce((x, m) => x + (m.sign < 0 ? Number(m.amount) : 0), 0), inSum = movesShown.reduce((x, m) => x + (m.sign > 0 ? Number(m.amount) : 0), 0);
  const oneCur = new Set(movesShown.map((m) => m.currency)).size <= 1 ? movesShown[0]?.currency : null;
  return (
    <>
      <div className="pagehead"><div><div className="eyebrow">Comptes de trésorerie</div><h1>资金账户 <RuleGear anchor="cash-rules" title="资金规则" ids={['cash.held', 'freight.acct']} />{role === 'admin' && <PostRulesButton />}</h1>
        <div className="sub">到账先挂在账户上，不动客户欠款；中方认领到客户才冲账。持有人压款超上限或超天数会标红；交款要中方确认收到才算交了。</div></div>
        <PeriodBar p={P} />
      </div>
      {/* 12-04 Frank「感觉不到重点」：记账的入口从日期条里拿出来，单独一排放在最上面；天天手记的「登记支出」「登记到账」两个大按钮一样大、带 − / ＋，交款小一号，其余收进「更多」 */}
      {(reg || notice || dec) && <div className="cash-acts">
        {reg && <button type="button" className="btn primary lg ca-main" onClick={() => setModal({ t: 'expense' })}><i>−</i>登记支出</button>}
        {reg && <button type="button" className="btn soft lg ca-main" onClick={() => setModal({ t: 'deposit' })}><i>＋</i>登记到账</button>}
        {reg && <button type="button" className="btn ca-side" onClick={() => setModal({ t: 'handover' })}>交款</button>}
        {!reg && notice && <button type="button" className="btn ca-side" onClick={() => setModal({ t: 'notice' })}>客户说付了</button>}
        {reg && <button type="button" className="btn ca-side" onClick={() => setModal({ t: 'withdraw' })}>提现</button>}
        <MoreMenu size="" label="更多 ▾" items={[reg && notice && ['客户说付了', () => setModal({ t: 'notice' })], reg && ['导入流水', () => setModal({ t: 'import' })],
          role === 'admin' && ['退款给客户', () => setModal({ t: 'refund' })], dec && ['账户设置', () => setModal({ t: 'account' })]]} />
      </div>}
      <MetricStrip tag={P.period === 'month' ? '本月' : P.label} ids={['cash.pending']} from={P.from} to={P.to} />
      <CashGapsCard />
      {data.acc.length === 0 && <div className="card card-b muted">还没有账户。中方点「账户设置」先建。</div>}
      {/* 414 (Frank 11-18): 自有账户 / 公户分两块; 卡片可以拖动换位置 (只中方, 顺序全公司一样); 待核对的收款在卡片上看得见 */}
      <div className="acc-blocks">
      {[['own', '公司自有账户', data.acc.filter((a) => !a.is_public)], ].map(([gk, gt, list]) => (list.length > 0 || gk === 'own') && (
        <div key={gk} className="acc-block">
          <div className="acc-block-t">{gt}<span className="small muted">{list.length} 个{dec ? ' · 按住卡片可以拖动换位置' : ''}</span></div>
          <div className="acc-cards">
            {list.map((a) => {
              const held = a.oldest_held_on ? Math.floor((Date.now() - new Date(a.oldest_held_on).getTime()) / 864e5) : 0;
              return (
                <div key={a.account_id} className={`kpi acc-card ${a.over_limit || a.over_days ? 'bad' : ''} ${dragAcc === a.account_id ? 'dragging' : ''}`} style={{ cursor: dec ? 'grab' : 'default' }}
                  draggable={dec} onDragStart={() => setDragAcc(a.account_id)} onDragEnd={() => setDragAcc(null)} onDragOver={(e) => { if (dragAcc && dragAcc !== a.account_id) e.preventDefault(); }} onDrop={() => dropAcc(a.account_id)}>
                  <div className="t"><span>{a.name}</span><span>{ACC_KIND[a.kind]}{Number(a.fee_pct) > 0 ? ` · 手续费 ${Number(a.fee_pct)}%` : ''}</span></div>
                  <BigNum size={26}>{money(a.balance, a.currency)}</BigNum>
                  {!a.is_public && a.kind === 'cash' && heldXof(a.currency) !== 0 && data.acc.filter((x) => !x.is_public && x.kind === 'cash' && x.currency === a.currency)[0]?.account_id === a.account_id &&
                    <div className="small" style={{ marginTop: 2 }}>实际在手 · 账面 <b>{money(Number(a.balance) + heldXof(a.currency), a.currency)}</b>（其中在个人手里 <b>{money(heldXof(a.currency), a.currency)}</b>）</div>}
                  <div className="small muted">{a.is_public ? `${a.holder || '—'} 欠公司（已核对的）` : a.holder ? `在 ${a.holder} 手上` : '余额'}{a.hold_limit ? <> · <span className="nw">上限 {money(a.hold_limit, a.currency)}</span></> : ''}{a.hold_days ? <> · <span className="nw">最长 {a.hold_days} 天</span></> : ''}</div>
                  <div className="row" style={{ gap: 4, marginTop: 6, flexWrap: 'wrap' }}>
                    {a.pend_n > 0 && <Pill tone="amber">待核对 {a.pend_n} 笔 · {money(a.pend_amount, a.currency)}</Pill>}
                    {a.over_limit && <Pill tone="red">超上限 {money(a.balance - a.hold_limit, a.currency)}，要马上交</Pill>}
                    {a.over_days && <Pill tone="red">最早一笔压了 {held} 天</Pill>}
                    {!a.over_days && Number(a.balance) > 0 && a.oldest_held_on && <Pill tone="gray">最早一笔 {held} 天</Pill>}
                    {Number(a.unclaimed_n) > 0 && <Pill tone="amber">{a.unclaimed_n} 笔待认领 {money(a.unclaimed_amount, a.currency)}</Pill>}
                    {Number(a.handover_pending) > 0 && <Pill tone="blue">交款待确认 {money(a.handover_pending, a.currency)}</Pill>}
                  </div>
                </div>);
            })}
            {!list.length && <div className="small muted" style={{ padding: 8 }}>没有</div>}
          </div>
        </div>))}</div>
      <ControlAlerts ctl={ctl} onGo={setTab} />
      <HolderLedger accounts={data.acc} />
      <RemitCard accounts={data.acc} />
      <FobDirectCard />
      <div className="card">
        <div className="tabs">{TABS.map(([k, l, n]) => <button type="button" key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}{n ? <span className="queue-n"> {n}</span> : null}</button>)}</div>
        {tab === 'open' && <Grid id="cash-open" table="cash_moves" columns={openCols} rows={unclaimed} empty="没有待认领的到账" />}
        {tab === 'pending' && <Grid id="cash-pending" table="cash_moves" columns={pendCols} rows={pending} empty="没有要中方处理的交款 / 支出" />}
        {tab === 'notices' && <Grid id="cash-notices" table="payment_notices" columns={noticeCols} rows={data.notices} empty="没有付款通知" />}
        {tab === 'moves' && onlyKind && <div className="row" style={{ gap: 8, margin: '8px 0' }}><span className="pill">只看支出</span><button type="button" className="btn sm" onClick={() => setOnlyKind('')}>看全部流水 ✕</button></div>}
        {tab === 'moves' && <div className="cash-biz">
          <div className="seg">{[['', '全部'], ...bizList.map((b) => [b, b]), ...(data.moves.some((m) => !m.biz_type) ? [['-', '没分类']] : [])].map(([k, l]) => <button type="button" key={k} className={bizF === k ? 'on' : ''} onClick={() => setBizF(k)}>{l}</button>)}</div>
          <span className="small muted">{movesShown.length} 笔{oneCur ? <> · 进 <b>{money(inSum, oneCur)}</b> · 出 <b>{money(outSum, oneCur)}</b> {oneCur}</> : ' · 多个币种，合计看表格最下面'}</span>
        </div>}
        {tab === 'moves' && <Grid id="cash-moves" table="cash_moves" columns={moveCols} rows={movesShown} maxHeight={560} empty="这段时间没有流水"
          foot={(rows) => (new Set(rows.map((m) => m.currency)).size <= 1 ? { on_date: `${rows.length} 笔`, in: money(rows.reduce((x, m) => x + (m.sign > 0 ? Number(m.amount) : 0), 0), rows[0]?.currency), out: money(rows.reduce((x, m) => x + (m.sign < 0 ? Number(m.amount) : 0), 0), rows[0]?.currency) } : { on_date: `${rows.length} 笔` })} />}
        <ControlPanels tab={tab} ctl={ctl} acc={data.acc} classes={data.classes} />
      </div>
      {modal?.t === 'claim' && <ClaimModal m={modal.m} customers={data.customers} notices={openNotices} onClose={() => setModal(null)} />}
      {modal?.t === 'other' && <NoteModal title="不是客户的钱" label="是什么钱（例：内部转入 / 退款）" sql="select app.mark_other_income($1,$2)" id={modal.m.id} onClose={() => setModal(null)} />}
      {modal?.t === 'reject' && <NoteModal title="不同意" label="原因" sql="select app.decide_move($1,false,$2)" id={modal.m.id} onClose={() => setModal(null)} />}
      {modal?.t === 'hverify' && <VerifyHolderExpense m={modal.m} classes={data.classes} onClose={() => setModal(null)} />}
      {modal?.t === 'explain' && <ExplainModal m={modal.m} onClose={() => setModal(null)} />}
      {['deposit', 'handover'].includes(modal?.t) && <MoveModal t={modal.t} acc={data.acc} onClose={() => setModal(null)} />}
      {modal?.t === 'expense' && <ExpenseModal acc={data.acc} classes={data.classes} staff={data.staff} customers={data.customers} onClose={() => setModal(null)} />}
      {modal?.t === 'withdraw' && <WithdrawModal onClose={() => setModal(null)} />}
      {modal?.t === 'notice' && <NoticeModal customers={data.customers} onClose={() => setModal(null)} />}
      {modal?.t === 'import' && <ImportModal acc={data.acc} onClose={() => setModal(null)} />}
      {modal?.t === 'refund' && <RefundModal acc={data.acc} customers={data.customers} onClose={() => setModal(null)} />}
      {modal?.t === 'account' && <AccountModal acc={data.accAll} onClose={() => setModal(null)} />}
    </>
  );
}

function ClaimModal({ m, customers, notices, onClose }) {
  const { role, toast, refresh } = useApp();
  const first = (m.matches || []).length === 1 ? m.matches[0] : null;
  const [cust, setCust] = useState(first?.customer_id || '');
  const [mode, setMode] = useState('oldest');
  const notice = notices.find((n) => n.customer_id === cust && Number(n.amount) === Number(m.amount));
  const go = async () => {
    try { await call(role, `select app.claim_deposit($1,$2,$3,'[]',$4)`, [m.id, cust, mode, notice?.id || null]); toast('已认领，收款和冲账已生成'); refresh(); onClose(); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <Modal title={`认领到账 · ${money(m.amount, m.currency)} · ${dDate(m.on_date)}`} onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!cust} onClick={go}>认领</button></>}>
      <div className="stack">
        <div className="hint">流水上的付款人：<b>{m.payer || '—'}</b>{m.ref ? ` · ${m.ref}` : ''}{first ? '。已按付款通知自动选好客户，核对一下。' : ''}</div>
        <div className="field req"><label>是哪个客户的钱</label><CustomerSelect customers={customers} value={cust} onChange={setCust} /></div>
        {notice && <div className="small"><Pill tone="green">对上付款通知</Pill> 客户 {dDate(notice.paid_on)} 报的 {money(notice.amount, notice.currency)}，认领后通知一起关掉。</div>}
        <div className="field"><label>冲账</label><div className="seg">{[['oldest', '冲最老的单'], ['none', '先挂预付，不冲']].map(([v, l]) =>
          <button type="button" key={v} className={mode === v ? 'on' : ''} onClick={() => setMode(v)}>{l}</button>)}</div>
          <div className="hint hi">要指定冲某几单：先挂预付，再去「收款与冲账」里分配。</div></div>
      </div>
    </Modal>
  );
}

function NoteModal({ title, label, sql, id, onClose }) {
  const { role, toast, refresh } = useApp();
  const [v, setV] = useState('');
  const go = async () => { try { await call(role, sql, [id, v]); toast('已保存'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title={title} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!v.trim()} onClick={go}>确定</button></>}>
      <div className="field req"><label>{label}</label><input className="in" autoFocus value={v} onChange={(e) => setV(e.target.value)} /></div>
    </Modal>
  );
}

function ExplainModal({ m, onClose }) {
  const { role, toast, refresh } = useApp();
  const [as, setAs] = useState('expense');
  const [cat, setCat] = useState('');
  const [note, setNote] = useState(m.note || '');
  const go = async () => { if (as === 'expense' && cat === '其他' && !note.trim()) return toast('科目选了「其他」，说明里写清楚是什么', 'err'); try { await call(role, `select app.explain_bank_out($1,$2,$3,$4)`, [m.id, as, cat || null, note]); toast('已说明'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title={`流水出账 · ${money(m.amount, m.currency)} · ${dDate(m.on_date)}`} onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={as === 'expense' && !cat} onClick={go}>保存</button></>}>
      <div className="stack">
        <div className="seg">{[['expense', '是支出'], ['handover', '是交给公司的钱']].map(([v, l]) => <button type="button" key={v} className={as === v ? 'on' : ''} onClick={() => setAs(v)}>{l}</button>)}</div>
        {as === 'expense' && <div className="field req"><label>科目</label><OptChoice optKey="expense_cats" title="支出科目" value={cat} onChange={setCat} options={EXPENSE_CATS} /></div>}
        <div className={`field ${as === 'expense' && cat === '其他' ? 'req' : ''}`}><label>说明{as === 'expense' && cat === '其他' ? '（选了「其他」必填）' : ''}</label><input className={`in ${as === 'expense' && cat === '其他' && !note.trim() ? 'invalid' : ''}`} value={note} onChange={(e) => setNote(e.target.value)} /></div>
      </div>
    </Modal>
  );
}

function MoveModal({ t, acc, onClose }) {
  const { role, toast, refresh } = useApp();
  const [f, setF] = useKeep(`cash.${t}2`, 'f', { account: (t === 'handover' ? (acc.find((x) => x.is_public && x.kind === 'cash') || acc.find((x) => x.is_public)) : acc.find((x) => !x.is_public))?.account_id || acc[0]?.account_id || '', date: today(), amount: '', payer: '', ref: '', cat: '', proof: '', note: '' });
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v?.target ? v.target.value : v }));
  const a = acc.find((x) => x.account_id === f.account);
  const title = { deposit: '登记到账', expense: '登记支出', handover: '交款给公司' }[t];
  const ok = f.account && Number(f.amount) > 0 && (t !== 'expense' || f.cat) && f.proof;   // 0037: 凭证一律必传
  const go = async () => {
    if (t === 'expense' && f.cat === '其他' && !f.note.trim()) return toast('科目选了「其他」，说明里写清楚是什么', 'err');
    try {
      if (t === 'deposit') { await call(role, `select app.record_deposit($1,$2,$3,$4,$5,$6,$7)`, [f.account, f.date, Number(f.amount), f.payer, f.ref, f.proof || null, f.note || null]); toast('已登记到账，等中方认领'); }
      if (t === 'expense') { const [{ s }] = await call(role, `select app.record_expense($1,$2,$3,$4,$5,$6) as s`, [f.account, Number(f.amount), f.date, f.cat, f.proof || null, f.note]); toast(s === 'approved' ? '支出已记账' : '支出已提交，等中方批'); }
      if (t === 'handover') { await call(role, `select app.request_handover($1,$2,$3,$4,$5)`, [f.account, Number(f.amount), f.date, f.proof, f.note || null]); toast('交款已提交：中方确认收到后，他欠的钱减掉、公司现金同时进一笔'); }
      clearKeep(`cash.${t}2`); refresh(); onClose();
    } catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <Modal title={title} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!ok} onClick={go}>保存</button></>}>
      <div className="stack">
        <div className="field req"><label>账户</label><OptChoice optKey="cash_accounts" title="资金账户" data value={f.account} onChange={(v) => set('account')(v)} options={acc.map((x) => [x.account_id, x.name])} /></div>
        <div className="grid2">
          <div className="field req"><label>日期</label><DatePicker value={f.date} onChange={set('date')} /></div>
          <div className="field req"><label>金额 {a?.currency}</label><MoneyIn className="in" inputMode="numeric" value={f.amount} onChange={(e) => set('amount')(e.target.value.replace(/[^\d.]/g, ''))} /></div>
          {t === 'deposit' && <><div className="field"><label>付款人（流水上的名字）</label><input className="in" value={f.payer} onChange={set('payer')} /></div>
            <div className="field"><label>流水号</label><input className="in" value={f.ref} onChange={set('ref')} /></div></>}
        </div>
        {t === 'expense' && <div className="field req"><label>科目</label><OptChoice optKey="expense_cats" title="支出科目" value={f.cat} onChange={(v) => set('cat')(v)} options={EXPENSE_CATS} /></div>}
        <div className={`field ${t === 'expense' && f.cat === '其他' ? 'req' : ''}`}><label>说明{t === 'expense' && f.cat === '其他' ? '（选了「其他」必填）' : ''}</label><input className={`in ${t === 'expense' && f.cat === '其他' && !f.note.trim() ? 'invalid' : ''}`} value={f.note} onChange={set('note')} /></div>
        <div className="field req"><label>{t === 'handover' ? '交款凭证（转账截图 / 收条）' : t === 'expense' ? '凭证（发票 / 收条 / 转账截图）' : '凭证（到账截图）'}</label><PhotoInput value={f.proof} onChange={set('proof')} invalid={!f.proof} /></div>
        {t === 'expense' && <div className="hint">{Number(a?.approval_over) > 0 ? `超过 ${money(a.approval_over)} 要中方批，以下直接记账。` : '目前所有支出都要中方批（审批线待中方定）。'}</div>}
      </div>
    </Modal>
  );
}

// 564 (Frank 12-04): 登记支出 —— 先选业务板块（默认备件）→ 收支大类 → 只有「运营费用」才选科目；回收的采购支出多填 数量 / 回收员 / 卖家。
// 三组选项都带 ⚙（Frank 自己加 / 改名 / 删 / 排序）；左右两列排匀；保存前弹确认窗口。
function ExpenseModal({ acc, classes, staff, customers, onClose }) {
  const { role, toast, refresh } = useApp();
  const [f, setF] = useKeep('cash.expense2', 'f', { account: acc.find((x) => !x.is_public)?.account_id || acc[0]?.account_id || '', date: today(), amount: '', biz: '备件', flow: '运营费用', cat: '', qty: '', staff: '', seller: '', proof: '', note: '' });
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v?.target ? v.target.value : v }));
  const [sure, setSure] = useState(false); const [busy, setBusy] = useState(false);
  const a = acc.find((x) => x.account_id === f.account);
  const B = useOpts('cash_biz', classes.biz, f.biz), F = useOpts('cash_flow_out', undefined, f.flow), S = useOpts('cash_subject', classes.subject.filter((x) => x !== '退款'), f.cat);
  const lab = (o, v) => (o.all || []).find(([k]) => String(k) === String(v))?.[1] || (String(v || '').startsWith('x:') ? String(v).slice(2) : v || '');
  const needCat = f.flow === '运营费用'; const recBuy = f.biz === '回收' && f.flow === '采购支出';
  const miss = [!f.account && '账户', !(Number(f.amount) > 0) && '金额', !f.biz && '业务板块', !f.flow && '收支大类', needCat && !f.cat && '科目', recBuy && !(Number(f.qty) > 0) && '数量', recBuy && !f.staff && '回收员', !f.proof && '凭证'].filter(Boolean);
  const staffName = staff.find((e) => e.id === f.staff)?.short_name; const sellerName = customers.find((c) => c.id === f.seller)?.name;
  const go = async () => {
    setBusy(true);
    try {
      const [{ s }] = await call(role, `select app.record_expense2($1,$2) as s`, [f.account, JSON.stringify({ amount: Number(f.amount), on: f.date, biz: lab(B, f.biz), flow: lab(F, f.flow), category: needCat ? lab(S, f.cat) : '',
        proof: f.proof, note: f.note, qty: recBuy ? Number(f.qty) : '', staff_id: recBuy ? f.staff : '', seller_id: recBuy ? f.seller : '' })]);
      toast(s === 'approved' ? '支出已记账' : '支出已提交，等中方批'); clearKeep('cash.expense2'); refresh(); onClose();
      showSaved({ find: { account: f.account, amount: Number(f.amount), kind: 'expense' }, title: s === 'approved' ? '支出已经存上了' : '支出已经存上了，等中方批', to: 'cash' });
    } catch (e) { toast(friendlyError(e), 'err'); setSure(false); } finally { setBusy(false); }
  };
  return (
    <Modal title="登记支出" wide onClose={onClose} footer={<>{miss.length > 0 && <span className="why">还差：{miss.join('、')}</span>}<button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={miss.length > 0} onClick={() => setSure(true)}>保存</button></>}>
      <div className="stack">
        <div className="grid2">
          <div className="field req"><label>从哪个账户支出</label><OptChoice optKey="cash_accounts" title="资金账户" data value={f.account} onChange={(v) => set('account')(v)} options={acc.map((x) => [x.account_id, x.name])} /></div>
          <div className="field req"><label>日期</label><DatePicker value={f.date} onChange={set('date')} /></div>
          <div className="field req"><label>业务板块</label><OptChoice optKey="cash_biz" title="业务板块" value={f.biz} onChange={(v) => set('biz')(v)} options={classes.biz} flat /></div>
          <div className="field req"><label>收支大类</label><OptChoice optKey="cash_flow_out" title="支出的收支大类" value={f.flow} onChange={(v) => setF((x) => ({ ...x, flow: v, cat: v === '运营费用' ? x.cat : '' }))} flat /></div>
          {needCat && <div className="field req"><label>科目</label><OptChoice optKey="cash_subject" title="财务科目" value={f.cat} onChange={(v) => set('cat')(v)} options={classes.subject.filter((x) => x !== '退款')} /></div>}
          {recBuy && <div className="field req"><label>数量（片）· 回收员</label><div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <MoneyIn className="in" inputMode="numeric" style={{ width: 90 }} placeholder="数量" value={f.qty} onChange={(e) => set('qty')(e.target.value.replace(/\D/g, ''))} />
            <OptChoice optKey="emp_list" title="员工名单" data value={f.staff} onChange={(v) => set('staff')(v)} options={staff.map((e) => [e.id, e.short_name])} placeholder="谁收的" /></div></div>}
          {!needCat && !recBuy && <div className="field"><label>科目</label><div className="small muted" style={{ paddingTop: 8 }}>只有「运营费用」才选科目</div></div>}
          <div className="field req"><label>金额 {a?.currency}</label><MoneyIn className="in" inputMode="numeric" value={f.amount} onChange={(e) => set('amount')(e.target.value.replace(/[^\d.]/g, ''))} /></div>
          {recBuy && <div className="field"><label>卖家（回收客户，可不选）</label><CustomerSelect customers={[...customers].sort((x, y) => (['recycle', 'both'].includes(y.kind) ? 1 : 0) - (['recycle', 'both'].includes(x.kind) ? 1 : 0))} value={f.seller} onChange={set('seller')} allowCreate={false} /></div>}
          <div className="field" style={recBuy ? undefined : { gridColumn: '1 / -1' }}><label>说明（用途）</label><input className="in" value={f.note} onChange={set('note')} placeholder={recBuy ? '可不填，备注会自动写成「数量@回收员」' : '例：送货 Yango / 11 月房租'} /></div>
        </div>
        <div className="field req"><label>凭证（发票 / 收条 / 转账截图）</label><PhotoInput value={f.proof} onChange={set('proof')} invalid={!f.proof} /></div>
        <div className="hint">{Number(a?.approval_over) > 0 ? `超过 ${money(a.approval_over)} 要中方批，以下直接记账。` : '目前所有支出都要中方批（审批线待中方定）。'}</div>
      </div>
      {sure && <Modal title="确认这笔支出" risk="yellow" onClose={() => setSure(false)} footer={<><button type="button" className="btn" onClick={() => setSure(false)}>回去改</button><button type="button" className="btn primary" disabled={busy} onClick={go}>{busy ? '记账中…' : '确认，记一笔支出'}</button></>}>
        <dl className="kv-sure">
          <dt>从哪个账户</dt><dd><b>{a?.name}</b></dd>
          <dt>金额</dt><dd><b style={{ fontSize: 18 }}>{money(f.amount, a?.currency)} {a?.currency}</b></dd>
          <dt>日期</dt><dd>{dDate(f.date)}</dd>
          <dt>分类</dt><dd>{[lab(B, f.biz), lab(F, f.flow), needCat && lab(S, f.cat)].filter(Boolean).join(' › ')}</dd>
          {recBuy && <><dt>回收</dt><dd>{f.qty}@{staffName}{sellerName ? ` · 卖家 ${sellerName}` : ''}</dd></>}
          {f.note && <><dt>说明</dt><dd>{f.note}</dd></>}
        </dl>
      </Modal>}
    </Modal>
  );
}

function NoticeModal({ customers, onClose }) {
  const { role, toast, refresh } = useApp();
  const [f, setF] = useKeep('cash.notice', 'f', { cust: '', amount: '', currency: 'XOF', method: 'bank', date: today(), proof: '', note: '' });
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v?.target ? v.target.value : v }));
  const go = async () => {
    try { await call(role, `select app.record_payment_notice($1,$2,$3,$4,$5,$6,$7)`, [f.cust, Number(f.amount), f.currency, f.method, f.date, f.proof, f.note || null]);
      clearKeep('cash.notice'); toast('已挂上，到账来了会自动配对'); refresh(); onClose(); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <Modal title="客户说已经付了" onClose={onClose}
      footer={<><span className="small muted">只是挂个通知，不动欠款；钱到账、中方认领后才冲账</span><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button>
        <button type="button" className="btn primary" disabled={!f.cust || !(Number(f.amount) > 0) || !f.proof} onClick={go}>保存</button></>}>
      <div className="stack">
        <div className="field req"><label>客户</label><CustomerSelect customers={customers} value={f.cust} onChange={set('cust')} /></div>
        <div className="grid2">
          <div className="field req"><label>金额</label><div className="row" style={{ gap: 6 }}><MoneyIn className="in" inputMode="numeric" value={f.amount} onChange={(e) => set('amount')(e.target.value.replace(/[^\d.]/g, ''))} />
            <div className="seg">{['XOF', 'CNY', 'USD'].map((c) => <button type="button" key={c} className={f.currency === c ? 'on' : ''} onClick={() => set('currency')(c)}>{c}</button>)}</div></div></div>
          <div className="field req"><label>客户说哪天付的</label><DatePicker value={f.date} onChange={set('date')} /></div>
        </div>
        <div className="field"><label>方式</label><div className="seg">{Object.entries(PAY_METHODS).map(([k, l]) => <button type="button" key={k} className={f.method === k ? 'on' : ''} onClick={() => set('method')(k)}>{l}</button>)}</div></div>
        <div className="field"><label>说明</label><input className="in" value={f.note} onChange={set('note')} /></div>
        <div className="field req"><label>付款截图</label><PhotoInput value={f.proof} onChange={set('proof')} invalid={!f.proof} /></div>
      </div>
    </Modal>
  );
}

// 从 Excel / 银行网页复制几列粘进来: 日期  金额(进正出负, 或 进 / 出 两列)  流水号  付款人  摘要
export function parseStatement(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const c = line.split('\t').map((x) => x.trim());
    if (c.length < 2) continue;
    const m = c[0].match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/) || c[0].match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    if (!m) continue;
    const date = m[1].length === 4 ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    const n = (s) => { const v = Number(String(s || '').replace(/[\s,  ]/g, '')); return Number.isFinite(v) ? v : 0; };
    rows.push({ date, amount: n(c[1]), ref: c[2] || '', payer: c[3] || '', desc: c[4] || '' });
  }
  return rows;
}

function ImportModal({ acc, onClose }) {
  const { role, toast, refresh } = useApp();
  const [account, setAccount] = useState(acc.find((a) => a.kind === 'bank')?.account_id || acc[0]?.account_id || '');
  const [text, setText] = useState('');
  const rows = parseStatement(text);
  const go = async () => {
    try { const [{ r }] = await call(role, `select app.import_statement($1,$2) as r`, [account, JSON.stringify(rows)]);
      const n = Number((await call(role, `select app.auto_verify_receipts($1) as n`, [account]))[0].n);   // 220: 流水和登记的收款自动配对 → 确认到账
      toast(`导入完成：进账 ${r.in} 笔，其中 ${n} 笔和已登记的收款对上、自动确认到账；出账 ${r.out} 笔（待说明），重复跳过 ${r.dup} 笔`); refresh(); onClose(); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <Modal wide title="导入银行流水" onClose={onClose}
      footer={<><span className="small muted">识别到 {rows.length} 行；同一笔重复导入会自动跳过</span><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button>
        <button type="button" className="btn primary" disabled={!account || !rows.length} onClick={go}>导入</button></>}>
      <div className="stack">
        <div className="field req"><label>账户</label><OptChoice optKey="cash_accounts" title="资金账户" data value={account} onChange={setAccount} options={acc.map((x) => [x.account_id, x.name])} /></div>
        <div className="hint hi">从 Excel 复制这几列粘进来（顺序固定）：日期 ｜ 金额（进账正数，出账负数）｜ 流水号 ｜ 付款人 ｜ 摘要</div>
        <textarea className="in mono" rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder={'2026-10-20\t250000\tFT2610201\tKONE ADAMA\tVIREMENT\n2026-10-21\t-200000\tFT2610215\t\tRETRAIT'} />
        {rows.length > 0 && <div className="small">进账 {rows.filter((r) => r.amount > 0).length} 笔 {money(rows.filter((r) => r.amount > 0).reduce((s, r) => s + r.amount, 0))}；出账 {rows.filter((r) => r.amount < 0).length} 笔 {money(-rows.filter((r) => r.amount < 0).reduce((s, r) => s + r.amount, 0))}</div>}
      </div>
    </Modal>
  );
}

// 415 (Frank 11-18): 账户设置 —— 新增 / 改名 / 停用; 类型、是不是公户、在谁手上、手续费率都是明确的设置 (系统不再按名字猜);
// 改名之前先告诉人会影响什么, 确认了才改, 留改名记录.
function AccountModal({ acc, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const { data: emps } = useData(() => q(Q.employees, [org]), [org]);
  const [sel, setSel] = useState(acc[0]?.account_id || 'new');
  const cur = acc.find((a) => a.account_id === sel);
  const [f, setF] = useState(() => init(cur));
  const [over, setOver] = useState(String(Number(acc[0]?.approval_over || 0)));
  const [ask, setAsk] = useState(null);
  function init(a) { return { name: a?.name || '', kind: a?.kind || 'bank', currency: a?.currency || 'XOF', holder: a?.holder_employee_id || '', limit: a?.hold_limit != null ? String(Number(a.hold_limit)) : '', days: a?.hold_days != null ? String(a.hold_days) : '', is_public: !!a?.is_public, fee: a ? String(Number(a.fee_pct || 0)) : '0', active: a ? a.active !== false : true }; }
  const pick = (id) => { setSel(id); setF(init(acc.find((a) => a.account_id === id))); };
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v?.target ? v.target.value : v }));
  const save = async () => {
    try {
      const [{ id }] = await call(role, `select app.upsert_cash_account($1,$2,$3,$4,$5,$6,$7,$8) as id`, [org, cur ? sel : null, f.name, f.kind, f.currency, f.holder || null, f.limit === '' ? null : Number(f.limit), f.days === '' ? null : Number(f.days)]);
      await call(role, `select app.set_cash_account_opts($1,$2)`, [id || sel, JSON.stringify({ is_public: f.is_public, fee_pct: f.fee === '' ? 0 : Number(f.fee), active: f.active })]);
      await call(role, `select app.set_cash_settings($1,$2,3)`, [org, Number(over || 0)]);
      toast('已保存'); refresh(); onClose();
    } catch (e) { toast(friendlyError(e), 'err'); }
  };
  const go = async () => {
    if (!f.name.trim()) return toast('账户名必填', 'err');
    if (f.is_public && !f.holder) return toast('公户要选「在谁手上」', 'err');
    const renamed = cur && f.name.trim() !== cur.name, stopped = cur && cur.active !== false && !f.active;
    if (renamed || stopped) {
      try { const [{ u }] = await call(role, `select app.cash_account_usage($1) as u`, [sel]); setAsk({ u, renamed, stopped }); } catch (e) { toast(friendlyError(e), 'err'); }
      return;
    }
    save();
  };
  return (
    <Modal title="账户设置（只中方）" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" onClick={go}>保存</button></>}>
      <div className="stack">
        <div className="chips">{acc.map((a) => <button type="button" key={a.account_id} className={`chip ${sel === a.account_id ? 'on' : ''}`} onClick={() => pick(a.account_id)}>{a.name}{a.active === false ? '（停用）' : ''}</button>)}
          <button type="button" className={`chip ${sel === 'new' ? 'on' : ''}`} onClick={() => pick('new')}>＋ 新账户</button></div>
        <div className="grid2">
          <div className="field req"><label>账户名</label><input className={`in ${!f.name.trim() ? 'err-in' : ''}`} value={f.name} onChange={set('name')} placeholder="例如 Orange-XOF" /></div>
          <div className="field"><label>类型 <Info>收款方式、有没有手续费、是不是现金都按这里走，和账户叫什么名字无关。</Info></label><Choice value={f.kind} onChange={(v) => { set('kind')(v); if (!cur) set('fee')(['wave', 'orange'].includes(v) ? '1' : '0'); }} options={Object.entries(ACC_KIND)} flat={false} /></div>
          <div className="field"><label>币种</label><Choice value={f.currency} onChange={(v) => set('currency')(v)} options={['XOF', 'CNY', 'USD']} disabled={!!cur} /></div>
          <div className="field"><label>手续费率 %（没有填 0）</label><MoneyIn className="in" inputMode="decimal" style={{ maxWidth: 110 }} value={f.fee} onChange={(e) => set('fee')(e.target.value)} /></div>
          <div className="field"><label>是不是公户 <Info>公户 = 开在个人名下、替公司收钱的账户（Roland 的 Wave / 银行）。客户付到这里：客户的账照冲，但钱在他手里，交回公司之前算他欠公司。</Info></label><Choice value={f.is_public ? 'y' : 'n'} onChange={(v) => set('is_public')(v === 'y')} options={[['n', '公司自己的'], ['y', '公户（在个人手里）']]} /></div>
          <div className="field"><label>在谁手上 / 谁名下</label><OptChoice optKey="emp_list" title="员工名单" data value={f.holder} onChange={(v) => set('holder')({ target: { value: v } })} options={(emps || []).map((e) => [e.id, e.short_name])} empty="—" flat={false} err={f.is_public && !f.holder} /></div>
          <div className="field"><label>最多压多少（超了要马上交）</label><MoneyIn className="in" inputMode="numeric" value={f.limit} onChange={(e) => set('limit')(e.target.value.replace(/\D/g, ''))} placeholder="不限" /></div>
          <div className="field"><label>最长压几天</label><MoneyIn className="in" inputMode="numeric" value={f.days} onChange={(e) => set('days')(e.target.value.replace(/\D/g, ''))} placeholder="不限" /></div>
          {cur && <div className="field"><label>还用不用</label><Choice value={f.active ? 'y' : 'n'} onChange={(v) => set('active')(v === 'y')} options={[['y', '在用'], ['n', '停用（不再出现在下拉里，流水保留）']]} /></div>}
        </div>
        <div className="field"><label>支出审批线（超过这个数要中方批；0 = 全部要批）</label><MoneyIn className="in" inputMode="numeric" value={over} onChange={(e) => setOver(e.target.value.replace(/\D/g, ''))} style={{ maxWidth: 200 }} /></div>
      </div>
      {ask && <Modal title={ask.renamed ? `把「${cur.name}」改名成「${f.name.trim()}」？` : `停用「${cur.name}」？`} risk="yellow" onClose={() => setAsk(null)} footer={<><button type="button" className="btn" onClick={() => setAsk(null)}>不改了</button><button type="button" className="btn primary" onClick={() => { setAsk(null); save(); }}>{ask.renamed ? '确认改名' : '确认停用'}</button></>}>
        <div className="stack" style={{ gap: 6 }}>
          <div>这个账户现在有 <b>{ask.u.moves}</b> 笔流水、<b>{ask.u.receipts}</b> 笔收款{ask.u.pending ? <>（其中 <b>{ask.u.pending}</b> 笔还没核对到账）</> : null}。</div>
          {ask.renamed && <div className="small">改名以后：收款表单、流水、对账、公户欠款这些地方显示的名字一起变成新名字；<b>金额和历史一笔都不动</b>。{ask.u.freight ? '「运费从哪个账户出」的规则现在指着这个账户，会自动跟着改成新名字。' : ''}改名会留一条记录（旧名 → 新名、谁、什么时候）。</div>}
          {ask.stopped && <div className="small">停用以后：收款 / 支出的下拉里不再出现它；流水和余额保留，随时可以改回「在用」。{ask.u.pending ? '还有没核对的收款，建议先核对完再停。' : ''}</div>}
        </div>
      </Modal>}
    </Modal>
  );
}
// 选项设置页读默认值（11-28）
regBase('expense_cats', () => EXPENSE_CATS);
