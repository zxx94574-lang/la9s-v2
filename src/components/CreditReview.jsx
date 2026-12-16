// 590 (Frank 12-07)：客户账期评估 —— 从客户在系统里的第一张出库单起算，1 / 3 / 6 个月看：提货量 / 付款 / 稳定 → 结论（只是建议，给不给账期中方定）
// useCredit()：一次取齐所有客户出过货的单 + 点过「知道了」的提醒 + 规则参数；CreditCard 放在客户档案的应收块里；CreditSheet = 给客户看的那一张（只有事实，没有我们的结论）；
// CreditTodo = 待办里的提醒（观察满 1 / 3 / 6 个月、有账期的客户连着超期）
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { toBlob } from 'html-to-image';
import { q, call } from '../db/client.js';
import { useApp, useData, Modal, Pill, Choice, Info, Assumed, FRow } from './ui.jsx';
import { DealLink } from './Archives.jsx';
import { hasAny } from '../lib/domain.js';
import { money, today, dDate, friendlyError } from '../lib/format.js';
import { creditReview, crRules, VERDICT, CR_RULES } from '../lib/creditReview.js';

const day = (v) => (!v ? null : typeof v === 'string' ? v.slice(0, 10) : dDate(v));
const CAN = ['admin', 'finance', 'country_manager'];

export function useCredit() {
  const { org, role, tick } = useApp();
  const ok = hasAny(role, CAN);
  const { data } = useData(async () => {
    if (!ok) return null;
    const [deals, marks, rules] = await Promise.all([call(role, `select * from app.credit_deals($1)`, [org]),
      q(`select customer_id, mark from app.credit_marks where org_id = $1`, [org]), q(`select value from app.org_settings where org_id = $1 and key = 'credit_review'`, [org])]);
    return { deals, marks, rules: crRules(rules[0]?.value) };
  }, [org, role, tick, ok]);
  return useMemo(() => {
    if (!data) return null;
    const by = {}; for (const d of data.deals) (by[d.customer_id] ||= []).push({ ...d, shipped_on: day(d.shipped_on), paid_on: day(d.paid_on) });
    const seen = new Set(data.marks.map((m) => `${m.customer_id}|${m.mark}`));
    return { by, seen, rules: data.rules, td: today() };
  }, [data]);
}

const TONE_WORD = { green: '好', amber: '一般', red: '差', gray: '还看不出' };
const pctWord = (p) => (p == null ? '—' : p > 0 ? `涨 ${p}%` : p < 0 ? `跌 ${-p}%` : '持平');

function Bars({ periods, label }) {
  const max = Math.max(1, ...periods.map((p) => p.amount));
  return (<div className="cr-bars">{periods.map((p, i) => <div key={i} className={`cr-bar ${p.partial ? 'part' : ''}`} title={`${p.from} → ${p.to}：${money(p.amount)} XOF · ${p.n} 单`}>
    <span className="cr-bv">{p.amount ? (p.amount >= 1e6 ? `${(p.amount / 1e6).toFixed(1)}M` : `${Math.round(p.amount / 1e3)}K`) : '0'}</span><i style={{ height: `${Math.max(3, (p.amount / max) * 56)}px` }} /><span className="cr-bl">{label(i, p)}</span></div>)}</div>);
}

// 客户档案里的那一块
export function CreditCard({ c }) {
  const { role } = useApp();
  const C = useCredit();
  const [m, setM] = useState(null); const [sheet, setSheet] = useState(false); const [rulesOpen, setRulesOpen] = useState(false);
  if (!C) return null;
  const months = m || C.rules.def;
  const r = creditReview(c, C.by[c.id] || [], C.td, months, C.rules);
  const head = (<div className="cr-h"><b>账期评估</b><Info>从这位客户在系统里的第一张出库单起算，看 1 / 3 / 6 个月里：提货量有没有涨、付款快不快、是不是每个月都来。数都是系统里的出库和收款，实时的。结论只是建议——给不给账期、给多少，还是你在「备案 / 额度」里定。</Info>
    <span className="grow" /><Choice value={String(months)} onChange={(v) => setM(Number(v))} options={C.rules.windows.map((x) => [String(x), `${x} 个月`])} />
    {role === 'admin' && <button type="button" className="gear-btn" title="评估规则：看几个月、涨跌多少算涨、连着几单超期就提醒" onClick={() => setRulesOpen(true)}>⚙</button>}</div>);
  if (r.empty) return <div className="cr-box">{head}<div className="muted small">还没有出库单，从第一张出库单开始算。</div>{rulesOpen && <CreditRulesModal rules={C.rules} onClose={() => setRulesOpen(false)} />}</div>;
  const [vt, vl] = VERDICT[r.verdict];
  return (
    <div className="cr-box">{head}
      <div className="small muted">第一单 {r.first} · {r.full ? `看到 ${r.end}（满 ${months} 个月）` : `已观察 ${r.span} 天，${r.endFull} 满 ${months} 个月`} · {r.cash ? '现金客户：当天结清才算按时' : `账期 ${r.term} 天`}</div>
      <div className="cr-cells">
        <div><span className="k">提货量 <Pill tone={r.vol.tone}>{TONE_WORD[r.vol.tone]}</Pill></span><b>{r.vol.pct == null ? '不满两个整月' : pctWord(r.vol.pct)}</b><span className="small muted">共 {money(r.total)} XOF · {r.deals.length} 单</span></div>
        <div><span className="k">付款 <Pill tone={r.pay.tone}>{TONE_WORD[r.pay.tone]}</Pill></span><b>{r.pay.onTime} / {r.pay.n} 单按时</b><span className="small muted">{r.pay.late ? `${r.pay.late} 单晚了，最久 ${r.pay.maxLate} 天` : '没有晚的'}{r.pay.speed != null && Math.abs(r.pay.speed) >= 1 ? ` · 比前半段${r.pay.speed < 0 ? '快' : '慢'} ${Math.abs(Math.round(r.pay.speed))} 天` : ''}{r.dueNow > 0 ? ` · 现在还欠 ${money(r.dueNow)}` : ''}</span></div>
        <div><span className="k">稳定 <Pill tone={r.stab.tone}>{TONE_WORD[r.stab.tone]}</Pill></span><b>{r.stab.active} / {r.stab.months} 个月有单</b><span className="small muted">最长 {r.stab.gap} 天没来</span></div>
        <div><span className="k">结论</span><b><Pill tone={vt}>{vl}</Pill></b><span className="small muted">{r.why.join('；') || '三项都没问题'}</span></div>
      </div>
      <Bars periods={r.periods} label={(i) => `第 ${i + 1} 月`} />
      {r.pay.lateList.length > 0 && <details className="cr-late"><summary className="small">{r.pay.late} 单晚了（点开看）</summary>{r.pay.lateList.map((d) => <div key={d.deal_id} className="ar-line"><span>{d.shipped_on}</span><DealLink id={d.deal_id} no={d.biz_no} /><span>{money(d.amount)}</span><Pill tone="red">{d.paid_on ? `晚 ${d.lateDays} 天付清` : `还没付清，已晚 ${d.lateDays} 天`}</Pill></div>)}</details>}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 8 }}><button type="button" className="btn sm primary" onClick={() => setSheet(true)}>给客户看的一页</button>
        <Assumed>给客户的那一页只有事实（买了多少、几单按时、晚了几天），没有我们的结论和内部规则，也没有公司地址电话。</Assumed></div>
      {sheet && <CreditSheetModal c={c} r={r} onClose={() => setSheet(false)} />}
      {rulesOpen && <CreditRulesModal rules={C.rules} onClose={() => setRulesOpen(false)} />}
    </div>);
}

// 给客户看的一页：中 / EN / FR，只有事实
const W = {
  zh: { title: '合作回顾', period: '期间', buy: '提货', total: '合计', trend: '后半段比前半段', pay: '付款', ontime: (a, b) => `${b} 单里 ${a} 单按时付清`, late: (n, mx) => `${n} 单晚了，最久 ${mx} 天`, nolate: '没有晚付的', due: '现在未付', reg: '规律', act: (a, b) => `${b} 个月里 ${a} 个月有提货`, gap: (n) => `最长 ${n} 天没有提货`, rule_cash: '约定：提货当天付清', rule_term: (n) => `约定账期：${n} 天`, lt: '晚付的订单', no: '单号', date: '提货日', amt: '金额', paid: '付清日', unpaid: '未付清', delay: '晚（天）', month: (i) => `第 ${i} 月`, asof: '数据截至', up: (p) => `增加 ${p}%`, down: (p) => `减少 ${p}%`, flat: '持平', na: '—' },
  en: { title: 'Cooperation review', period: 'Period', buy: 'Purchases', total: 'Total', trend: '2nd half vs 1st half', pay: 'Payment', ontime: (a, b) => `${a} of ${b} orders paid on time`, late: (n, mx) => `${n} late, longest ${mx} days`, nolate: 'No late payment', due: 'Unpaid now', reg: 'Regularity', act: (a, b) => `Orders in ${a} of ${b} months`, gap: (n) => `Longest break: ${n} days`, rule_cash: 'Agreed: payment on delivery day', rule_term: (n) => `Agreed term: ${n} days`, lt: 'Orders paid late', no: 'Order', date: 'Delivered', amt: 'Amount', paid: 'Paid on', unpaid: 'Not paid', delay: 'Late (days)', month: (i) => `M${i}`, asof: 'Data as of', up: (p) => `+${p}%`, down: (p) => `-${p}%`, flat: 'stable', na: '—' },
  fr: { title: 'Bilan de coopération', period: 'Période', buy: 'Achats', total: 'Total', trend: '2e moitié vs 1re moitié', pay: 'Paiement', ontime: (a, b) => `${a} commandes sur ${b} payées à temps`, late: (n, mx) => `${n} en retard, max ${mx} jours`, nolate: 'Aucun retard', due: 'Impayé actuel', reg: 'Régularité', act: (a, b) => `Commandes sur ${a} mois sur ${b}`, gap: (n) => `Plus longue pause : ${n} jours`, rule_cash: 'Convenu : paiement le jour de la livraison', rule_term: (n) => `Délai convenu : ${n} jours`, lt: 'Commandes payées en retard', no: 'Commande', date: 'Livrée le', amt: 'Montant', paid: 'Payée le', unpaid: 'Non payée', delay: 'Retard (j)', month: (i) => `M${i}`, asof: 'Données au', up: (p) => `+${p} %`, down: (p) => `-${p} %`, flat: 'stable', na: '—' },
};
function CreditSheetModal({ c, r, onClose }) {
  const { toast } = useApp();
  const [lang, setLang] = useState('fr'); const ref = useRef();
  const w = W[lang];
  const copy = async () => {
    try { const blob = await toBlob(ref.current, { pixelRatio: 2, backgroundColor: '#fff' });
      try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); toast('图片已复制，可直接粘贴到 WhatsApp'); }
      catch { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${c.code || 'client'}-bilan.png`; a.click(); toast('浏览器不允许直接复制，已下载图片'); }
    } catch (e) { toast('生成图片失败：' + friendlyError(e), 'err'); }
  };
  const tr = r.vol.pct == null ? w.na : r.vol.pct > 0 ? w.up(r.vol.pct) : r.vol.pct < 0 ? w.down(-r.vol.pct) : w.flat;
  return (
    <Modal wide title="给客户看的一页" onClose={onClose} footer={<><Choice value={lang} onChange={setLang} options={[['fr', 'Français'], ['en', 'English'], ['zh', '中文']]} /><span className="grow" /><button type="button" className="btn" onClick={onClose}>关闭</button><button type="button" className="btn primary" onClick={copy}>⧉ 复制图片</button></>}>
      <div className="cr-sheet" ref={ref}>
        <div className="cr-sh"><b className="cr-logo">LA&amp;9S</b><div><div className="cr-st">{w.title}</div><div className="cr-sc">{c.name}{c.code ? ` · ${c.code}` : ''}</div></div></div>
        <div className="cr-sp">{w.period} : {r.first} → {r.end} · {r.cash ? w.rule_cash : w.rule_term(r.term)}</div>
        <div className="cr-tiles">
          <div><span>{w.buy}</span><b>{money(r.total)} XOF</b><small>{w.trend} : {tr}</small></div>
          <div className={r.pay.late ? 'bad' : 'good'}><span>{w.pay}</span><b>{w.ontime(r.pay.onTime, r.pay.n)}</b><small>{r.pay.late ? w.late(r.pay.late, r.pay.maxLate) : w.nolate}{r.dueNow > 0 ? ` · ${w.due} : ${money(r.dueNow)} XOF` : ''}</small></div>
          <div><span>{w.reg}</span><b>{w.act(r.stab.active, r.stab.months)}</b><small>{w.gap(r.stab.gap)}</small></div>
        </div>
        <Bars periods={r.periods} label={(i) => w.month(i + 1)} />
        {r.pay.lateList.length > 0 && <><div className="cr-lt">{w.lt}</div>
          <table className="cr-t"><thead><tr><th>{w.no}</th><th>{w.date}</th><th className="r">{w.amt}</th><th>{w.paid}</th><th className="r">{w.delay}</th></tr></thead>
            <tbody>{r.pay.lateList.map((d) => <tr key={d.deal_id}><td>{d.biz_no}</td><td>{d.shipped_on}</td><td className="r">{money(d.amount)}</td><td>{d.paid_on || w.unpaid}</td><td className="r">{d.lateDays}</td></tr>)}</tbody></table></>}
        <div className="cr-sf">{w.asof} {today()}</div>
      </div>
    </Modal>);
}

function CreditRulesModal({ rules, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const [v, setV] = useState({ def: rules.def, up: rules.up, streak: rules.streak, stable: rules.stable });
  const save = async () => { try { await call(role, `select app.set_org_setting($1,'credit_review',$2)`, [org, JSON.stringify({ ...rules, ...v })]); toast('评估规则存好了'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  const num = (k, min, max) => <input className="in" inputMode="numeric" style={{ width: 90 }} value={v[k]} onChange={(e) => setV({ ...v, [k]: Math.max(min, Math.min(max, Number(e.target.value.replace(/\D/g, '')) || 0)) })} />;
  return (
    <Modal title="账期评估规则" onClose={onClose} footer={<><button type="button" className="btn ghost" onClick={() => setV({ def: CR_RULES.def, up: CR_RULES.up, streak: CR_RULES.streak, stable: CR_RULES.stable })}>恢复默认</button><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" onClick={save}>保存</button></>}>
      <FRow label="默认看几个月"><Choice value={String(v.def)} onChange={(x) => setV({ ...v, def: Number(x) })} options={rules.windows.map((x) => [String(x), `${x} 个月`])} /></FRow>
      <FRow label="涨 / 跌多少算数">{num('up', 1, 100)} <span className="small muted">%（后半段比前半段）</span></FRow>
      <FRow label="连着几单晚付就提醒">{num('streak', 2, 10)} <span className="small muted">单</span></FRow>
      <FRow label="多少月份有单算稳定">{num('stable', 10, 100)} <span className="small muted">%</span></FRow>
      <div className="hint hi">提醒的时间点固定在第一单之后满 1 / 3 / 6 个月。</div>
    </Modal>);
}

// 所有客户的评估结果（应收页的一列、待办提醒共用）
export function useCreditAll(customers) {
  const C = useCredit();
  return useMemo(() => { if (!C || !customers) return null; const out = {}; for (const c of customers) { const ds = C.by[c.id]; if (ds?.length) out[c.id] = creditReview(c, ds, C.td, C.rules.def, C.rules); } return { by: out, seen: C.seen, rules: C.rules }; }, [C, customers]);
}
export function CreditPill({ r }) { if (!r || r.empty) return null; const [t, l] = VERDICT[r.verdict]; return <Pill tone={t} title={r.why.join('；')}>{l}</Pill>; }

// 待办：① 观察满 1 / 3 / 6 个月（每个点提醒一次，点「知道了」才消）② 有账期的客户连着超期 → 建议调整
export function useCreditTodos() {
  const { org, role, tick } = useApp();
  const ok = role === 'admin';
  const { data: custs } = useData(() => (ok ? q(`select id, code, name, credit_days, credit_limit from app.customers where org_id = $1 and status = 'active'`, [org]) : Promise.resolve(null)), [org, ok, tick]);
  const A = useCreditAll(custs);
  return useMemo(() => {
    if (!A || !custs) return [];
    const out = [];
    for (const c of custs) { const r = A.by[c.id]; if (!r) continue;
      const due = r.marks.filter((mk) => !A.seen.has(`${c.id}|${mk}`));
      if (due.length) { const mk = due[due.length - 1]; out.push({ key: `${c.id}|${mk}`, c, r, mark: mk, also: due.slice(0, -1), kind: 'mile', months: Number(mk.slice(1)) }); }
      if (!r.cash && r.pay.streak && !A.seen.has(`${c.id}|late:${r.lastDeal}`)) out.push({ key: `${c.id}|late`, c, r, mark: `late:${r.lastDeal}`, also: [], kind: 'late' });
    }
    return out.sort((a, b) => (a.kind === 'late' ? -1 : 1) - (b.kind === 'late' ? -1 : 1));
  }, [A, custs]);
}
export function CreditTodo({ go, list }) {
  const { role, toast, refresh } = useApp();
  const mine = useCreditTodos(); const rows = list || mine;
  if (!rows.length) return null;
  // 到点的客户多的时候（比如刚上线几个月后一批客户同时满月）只出一行汇总，免得把待办刷屏；连着超期的每位单独一行
  const miles = rows.filter((x) => x.kind === 'mile'); const lates = rows.filter((x) => x.kind === 'late');
  const seenAll = async () => { try { for (const x of miles) for (const mk of [...x.also, x.mark]) await call(role, `select app.credit_mark_seen($1,$2,null)`, [x.c.id, mk]); toast(`${miles.length} 位都记成看过了`); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  const seen = async (x) => { try { for (const mk of [...x.also, x.mark]) await call(role, `select app.credit_mark_seen($1,$2,null)`, [x.c.id, mk]); toast('知道了'); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  const cnt = (v) => miles.filter((x) => x.r.verdict === v).length;
  const summary = miles.length > 3 ? (
    <div key="credit-sum" className="row between todo-row" onClick={() => go('ar')}>
      <div><span className="pill amber">账期评估 · 到点了</span> <b style={{ fontSize: 15 }}>{miles.length} 位客户</b>
        <span className="small muted"> · 可以考虑给账期 {cnt('can_credit')} · 再观察 {cnt('watch')} · 维持现金 {cnt('keep_cash')}{cnt('tighten') ? ` · 建议收紧 ${cnt('tighten')}` : ''}（在「应收与催账」的「账期评估」列看）</span></div>
      <span className="row" style={{ gap: 6 }}><button type="button" className="btn sm" onClick={(e) => { e.stopPropagation(); seenAll(); }}>都知道了</button><button type="button" className="btn sm primary" onClick={(e) => { e.stopPropagation(); go('ar'); }}>去看</button></span>
    </div>) : null;
  return [summary, ...(summary ? lates : rows).map((x) => { const [t, l] = VERDICT[x.r.verdict]; return (
    <div key={x.key} className="row between todo-row" onClick={() => go('customer/' + x.c.id)}>
      <div><span className={`pill ${x.kind === 'late' ? 'red' : 'amber'}`}>{x.kind === 'late' ? '账期 · 连着超期' : `账期评估 · 满 ${x.months} 个月`}</span> <b style={{ fontSize: 15 }}>{x.c.name}</b> <span className={`pill ${t}`}>{l}</span>
        <span className="small muted"> · {x.kind === 'late' ? `最近 ${x.r.pay.late >= 3 ? '几' : ''}单都超过账期 ${x.r.term} 天才付，看看要不要收紧` : `${x.r.pay.onTime} / ${x.r.pay.n} 单按时 · ${x.r.vol.pct == null ? '提货趋势还看不出' : `提货${pctWord(x.r.vol.pct)}`}`}</span></div>
      <span className="row" style={{ gap: 6 }}><button type="button" className="btn sm" onClick={(e) => { e.stopPropagation(); seen(x); }}>知道了</button><button type="button" className="btn sm primary" onClick={(e) => { e.stopPropagation(); go('customer/' + x.c.id); }}>去看</button></span>
    </div>); })];
}

// 591：侧栏红块 / 🔔 用的数（和待办、应收页顶上那几行是同一个来源，点了「知道了」一起消）
export function CreditCount({ onN }) {
  const rows = useCreditTodos(); const n = rows.length;
  useEffect(() => { onN(n); }, [n, onN]);
  return null;
}
