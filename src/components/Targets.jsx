// 653（12-29 Frank）：年初定全年每个月的销售目标（本地 = 西法，FOB = 人民币，总目标 = 两个加起来折成西法）；
// 经营总览看当月达成；每个月月初写上个月的复盘（好在哪、差在哪、出了什么问题、下月怎么改），复盘进月报。
import React, { useEffect, useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Modal, MoneyIn } from './ui.jsx';
import { money, friendlyError } from '../lib/format.js';
import { useMV, rateNow } from './MoneyView.jsx';

const N = (v) => Number(String(v ?? '').replace(/,/g, '') || 0); const MM = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
export function useTargets() {
  const { org, tick } = useApp();
  const { data } = useData(() => q(`select value from app.org_settings where org_id = $1 and key = 'sales_targets'`, [org]), [org, tick]);
  const all = data?.[0]?.value || {};
  return { all, of: (ym) => { const t = all?.[ym.slice(0, 4)]?.[ym.slice(5, 7)]; return t && (N(t.local) > 0 || N(t.fob) > 0) ? { local: N(t.local), fob: N(t.fob) } : null; } };
}
// 达成：loc = 本地销售额（西法），fob = FOB 销售额（人民币）。总 = 都折成西法再比
export function attain(t, loc, fob, cnyXof) {
  if (!t) return null; const k = cnyXof || 0;
  const tot = t.local + t.fob * k; const done = N(loc) + N(fob) * k;
  return { local: t.local ? loc / t.local * 100 : null, fob: t.fob ? fob / t.fob * 100 : null, all: tot ? done / tot * 100 : null, tot, done };
}
const tone = (p) => (p == null ? '' : p < 60 ? 'red' : p < 100 ? 'amber' : 'green');
export const Pc = ({ p }) => (p == null ? <span className="muted">没定</span> : <span className={`pill ${tone(p)}`}>{Math.round(p)}%</span>);

// 经营总览销售卡片下面那一条：总 / 本地 / FOB 三个达成，点了改目标
export function GoalChip({ ym, loc, fob }) {
  const { role } = useApp(); const T = useTargets(); const s = useMV(); const [open, setOpen] = useState(false);
  const t = T.of(ym); const a = attain(t, loc, fob, rateNow(s).cny); const admin = role === 'admin';
  if (!t) return admin ? <><button type="button" className="linkbtn small" onClick={() => setOpen(true)}>定 {ym.slice(0, 4)} 年每月目标 ›</button>{open && <TargetsModal year={ym.slice(0, 4)} onClose={() => setOpen(false)} />}</> : null;
  return (<>
    <button type="button" className={`goal ${tone(a.all)}`} onClick={() => admin && setOpen(true)} data-tip={`${ym} 目标：本地 ${money(t.local)} XOF，FOB ${money(t.fob, 'CNY')} CNY。不到 60% 标红。${admin ? '点一下改目标。' : ''}`}>
      <i><em style={{ width: `${Math.min(100, a.all || 0)}%` }} /></i><b>目标 {a.all == null ? '—' : `${Math.round(a.all)}%`}</b><span>本地 <Pc p={a.local} /></span><span>FOB <Pc p={a.fob} /></span></button>
    {open && <TargetsModal year={ym.slice(0, 4)} onClose={() => setOpen(false)} />}</>);
}

export function TargetsModal({ year, onClose }) {
  const { org, role, toast, refresh } = useApp(); const T = useTargets(); const [y, setY] = useState(Number(year)); const [f, setF] = useState(null);
  const src = JSON.stringify(T.all?.[y] || {});
  useEffect(() => { const v = JSON.parse(src); setF(Object.fromEntries(MM.map((m) => [m, { local: v[m]?.local ? String(v[m].local) : '', fob: v[m]?.fob ? String(v[m].fob) : '' }]))); }, [src, y]);
  if (!f) return null;
  const sum = (k) => MM.reduce((a, m) => a + N(f[m][k]), 0);
  const fill = (k) => { const first = MM.map((m) => f[m][k]).find((v) => N(v) > 0); if (!first) return toast('先在任意一个月填一个数，再点「全年一样」', 'err'); setF(Object.fromEntries(MM.map((m) => [m, { ...f[m], [k]: N(f[m][k]) > 0 ? f[m][k] : first }]))); return null; };
  const save = async () => { try { await call(role, `select app.sales_targets_set($1,$2,$3)`, [org, y, JSON.stringify(Object.fromEntries(MM.map((m) => [m, { local: N(f[m].local), fob: N(f[m].fob) }])))]); toast(`${y} 年的目标已存`); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title="每月销售目标" onClose={onClose} footer={<><span className="small muted">本地按西法、FOB 按人民币；按出库金额算达成</span><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" onClick={save}>存下</button></>}>
      <div className="stack">
        <div className="row" style={{ gap: 8 }}><span className="al-seg">{[y - 1, y, y + 1].map((v) => <button type="button" key={v} className={v === y ? 'on' : ''} onClick={() => setY(v)}>{v}</button>)}</span><span className="grow" />
          <button type="button" className="btn sm" onClick={() => fill('local')}>本地：空的月照第一个填</button><button type="button" className="btn sm" onClick={() => fill('fob')}>FOB：空的月照第一个填</button></div>
        <div className="tg-grid"><b>月份</b><b>本地 XOF</b><b>FOB CNY</b>
          {MM.map((m) => <React.Fragment key={m}><span>{y}-{m}</span><MoneyIn className="in" inputMode="numeric" aria-label={`${m} 月本地目标`} value={f[m].local} onChange={(e) => setF({ ...f, [m]: { ...f[m], local: e.target.value } })} /><MoneyIn className="in" inputMode="numeric" aria-label={`${m} 月 FOB 目标`} value={f[m].fob} onChange={(e) => setF({ ...f, [m]: { ...f[m], fob: e.target.value } })} /></React.Fragment>)}
          <b>全年</b><b>{money(sum('local'))}</b><b>{money(sum('fob'), 'CNY')}</b></div>
      </div>
    </Modal>);
}

// 月报里的复盘：过完的月才能写；不管达没达标都要写
export function ReviewCard({ month, facts }) {
  const { org, role, toast, refresh, tick } = useApp(); const admin = role === 'admin'; const T = useTargets(); const s = useMV();
  const { data } = useData(() => Promise.all([q(`select good, bad, issues, actions, facts, updated_at, (select e.short_name from app.members mb join app.employees e on e.id = mb.employee_id where mb.user_id = r.written_by limit 1) as who from app.month_reviews r where org_id = $1 and month = $2::date`, [org, `${month}-01`]),
    q(`select 1 as locked from app.period_locks where org_id = $1 and month = $2::date`, [org, `${month}-01`])]), [org, month, tick]);
  const row = data?.[0]?.[0]; const locked = !!data?.[1]?.length; const [f, setF] = useState(null); const [edit, setEdit] = useState(false);
  useEffect(() => { if (data) { setF({ good: row?.good || '', bad: row?.bad || '', issues: row?.issues || '', actions: row?.actions || '' }); setEdit(!row); } }, [data]);   // eslint-disable-line react-hooks/exhaustive-deps
  const past = month < new Date().toISOString().slice(0, 7); const t = T.of(month); const a = attain(t, facts?.loc, facts?.fob, rateNow(s).cny);
  if (!f) return null;
  const save = async () => { try { await call(role, `select app.month_review_save($1,$2::date,$3)`, [org, `${month}-01`, JSON.stringify({ ...f, facts: { ...facts, target: t, attain: a && { all: a.all, local: a.local, fob: a.fob } } })]); toast(`${month} 的复盘已存`); setEdit(false); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  const Q = [['good', '做得好的 · 为什么', '例：屏幕卖得好，因为 12 月到了一批热门型号'], ['bad', '没做好的 · 为什么', '例：FOB 只完成 40%，客户资金没到位推到下月'], ['issues', '出了什么问题', '例：两次发错货；月中断货 5 天'], ['actions', '下个月怎么改', '例：热门型号提前 30 天下单']];
  return (
    <section className="card rp-sec2 rv"><div className="card-h"><h2>{month} 复盘</h2>{row ? <span className="small muted">{row.who || ''} {String(row.updated_at).slice(0, 10)} 写的</span> : past && <span className="pill red">还没写</span>}
      <span className={`pill ${locked ? 'green' : 'amber'}`}>{locked ? '已结账' : '还没结账'}</span>
      {admin && row && !edit && <button type="button" className="btn sm rp-noprint" onClick={() => setEdit(true)}>改</button>}</div>
      <div className="card-b stack">
        <div className="rv-t">{t ? <><span>总目标 <Pc p={a.all} /></span><span>本地 {money(facts?.loc)} / {money(t.local)} XOF <Pc p={a.local} /></span><span>FOB {money(facts?.fob, 'CNY')} / {money(t.fob, 'CNY')} CNY <Pc p={a.fob} /></span></> : <span className="muted">这个月没定目标（经营总览「销售」卡片下面可以定）</span>}</div>
        {!past ? <div className="muted small">这个月过完以后在这里写复盘：好在哪、差在哪、出了什么问题、下月怎么改。</div>
          : edit && admin ? <>{Q.map(([k, l, ph]) => <label key={k} className="rv-q"><b>{l}</b><textarea className="in" rows={3} value={f[k]} placeholder={ph} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>)}
            <div className="row rp-noprint" style={{ justifyContent: 'flex-end', gap: 8 }}>{row && <button type="button" className="btn" onClick={() => setEdit(false)}>取消</button>}<button type="button" className="btn primary" onClick={save}>存下复盘</button></div></>
            : row ? Q.filter(([k]) => row[k]).map(([k, l]) => <div key={k} className="rv-a"><b>{l.split(' · ')[0]}</b><p>{row[k]}</p></div>) : <div className="muted small">还没写，等中方写。</div>}
      </div>
    </section>);
}
