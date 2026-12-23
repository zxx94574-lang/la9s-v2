// 0177（Frank 12-22「支出、收款一定要做一个流水」）：钱动了却没有流水的，全列在资金账户最上面，当场补。正常是空的，不占地方。
// + 工资从哪几个账户发的（确认发放时必填）；+ 国内直收（不进本地账户，但在流水里看得到）。
import React, { useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Modal, Pill, Info, Choice, MoneyIn } from './ui.jsx';
import { hasAny } from '../lib/domain.js';
import { money, dDate, friendlyError } from '../lib/format.js';

const N = (v) => Number(v || 0);
const K = { payroll: '工资', receipt: '收款', fob: 'FOB 收款' };
const accSql = `select id, name, currency, is_public from app.cash_accounts where org_id = $1 and active order by is_public, sort nulls last, name`;

export function CashGapsCard() {
  const { org, role, tick, toast, refresh, go } = useApp(); const ok = hasAny(role, ['admin', 'finance']);
  const [m, setM] = useState(null); const [acc, setAcc] = useState('');
  const { data } = useData(async () => { if (!ok) return null; const rows = await call(role, `select * from app.cash_gaps($1)`, [org]).catch(() => []); return { rows, acc: rows.length ? await q(accSql, [org]) : [] }; }, [org, role, tick, ok]);
  if (!data?.rows.length) return null;
  const save = async () => { try { await call(role, m.kind === 'fob' ? `select app.fob_payment_set_account($1,$2)` : `select app.receipt_set_account($1,$2)`, [m.ref_id, acc]); toast('已补上流水'); setM(null); setAcc(''); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <div className="card gaps-card">
      <div className="card-h"><h2>钱动了，但没有流水 <Info>工资、收款这些已经记了，却没写进出哪个账户，所以账户余额里没算到。选个账户就补上；补完这一块自动消失。</Info></h2><Pill tone="red">{data.rows.length} 笔</Pill></div>
      {data.rows.map((r) => <div key={r.kind + (r.ref_id || r.no)} className="gap-row">
        <span className="pill gray">{K[r.kind]}</span><span className="gr-m"><b>{r.no}</b>{r.kind !== 'payroll' && <> {r.who}</>}<span className="small muted"> · {dDate(r.on_date)}</span></span>
        <b className="gr-a">{money(r.amount, r.currency)} {r.currency}</b>
        {r.kind === 'payroll' ? (role === 'admin' && <button type="button" className="btn sm primary" onClick={() => setM(r)}>补流水</button>) : <button type="button" className="btn sm primary" onClick={() => { setM(r); setAcc(''); }}>选账户</button>}
        {r.kind === 'fob' && <button type="button" className="btn sm" onClick={() => go('fob/' + r.project_id)}>看单</button>}
      </div>)}
      {m && m.kind !== 'payroll' && <Modal title={`${m.no} · ${money(m.amount, m.currency)} ${m.currency} 收进哪个账户`} onClose={() => setM(null)} footer={<><button type="button" className="btn" onClick={() => setM(null)}>取消</button><button type="button" className="btn primary" disabled={!acc} onClick={save}>补上流水</button></>}>
        <div className="field req"><label>账户（只列 {m.currency} 的）</label><Choice value={acc} onChange={setAcc} options={data.acc.filter((a) => a.currency === m.currency).map((a) => [a.id, a.name])} /></div></Modal>}
      {m?.kind === 'payroll' && <PayrollPostModal month={m.no} onClose={() => setM(null)} />}
    </div>);
}

// 工资从哪几个账户发：[{account_id, amount}] 或勾上已经记过的流水
export function usePayFrom(month) {
  const { org, tick } = useApp();
  const { data } = useData(async () => {
    const [acc, [n], old] = await Promise.all([q(accSql, [org]), q(`select round(coalesce(sum(net), 0)) as net from app.payroll where org_id = $1 and month = $2`, [org, month + '-01']),
      q(`select m.id, m.on_date, m.amount, m.category, m.note, a.name as account from app.cash_moves m join app.cash_accounts a on a.id = m.account_id where m.org_id = $1 and m.kind = 'expense' and m.status = 'approved' and a.currency = 'XOF'
         and (coalesce(m.category, '') ~ '工资|人工|薪' or coalesce(m.note, '') ~ '工资|薪|salaire') and coalesce(m.ref, '') not like '%payroll:%' and m.on_date between ($2::date + 15) and ($2::date + 75) order by m.on_date`, [org, month + '-01'])]);
    return { acc: acc.filter((a) => a.currency === 'XOF'), net: N(n?.net), old };
  }, [org, month, tick]);
  const [rows, setRows] = useState([{ account_id: '', amount: '' }]); const [tick2, setTick2] = useState([]);
  const net = data?.net || 0; const oldSum = (data?.old || []).filter((x) => tick2.includes(x.id)).reduce((a, x) => a + N(x.amount), 0);
  const fixed = rows.slice(0, -1).reduce((a, r) => a + N(r.amount), 0);
  const val = (r, i) => (r.amount !== '' ? r.amount : i === rows.length - 1 ? String(Math.max(0, net - oldSum - fixed)) : '');   // 最后一行自动填剩下的
  const list = rows.map((r, i) => ({ account_id: r.account_id, amount: N(val(r, i)) })).filter((r) => r.amount > 0);
  const sum = list.reduce((a, r) => a + r.amount, 0) + oldSum;
  const miss = !data ? '加载中' : list.some((r) => !r.account_id) ? '选从哪个账户发' : Math.abs(sum - net) >= 1 ? `加起来 ${money(sum)}，和实发 ${money(net)} 差 ${money(net - sum)}` : '';
  return { data, rows, setRows, tick2, setTick2, val, miss, net, pays: [...tick2.map((id) => ({ move_id: id })), ...list] };
}
export function PayFrom({ p }) {
  if (!p.data) return <div className="small muted">加载中…</div>;
  const set = (i, x) => p.setRows(p.rows.map((r, j) => (j === i ? { ...r, ...x } : r)));
  return (
    <div className="stack" style={{ gap: 8 }}>
      <b>钱从哪个账户发 <Info>确认后每个账户各出一笔「工资」流水，余额马上减。有人发现金、有人发 Wave 就分两行。社保不在这里，交的时候另外登记支出。</Info></b>
      {p.rows.map((r, i) => <div key={i} className="row pay-from" style={{ gap: 8, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 180px' }}><Choice flat={false} value={r.account_id} onChange={(v) => set(i, { account_id: v })} options={p.data.acc.map((a) => [a.id, a.name])} placeholder="选账户…" /></div>
        <MoneyIn className="in" inputMode="numeric" style={{ width: 150 }} value={p.val(r, i)} onChange={(e) => set(i, { amount: e.target.value.replace(/\D/g, '') })} />
        {p.rows.length > 1 && <button type="button" className="btn sm" aria-label="去掉这行" onClick={() => p.setRows(p.rows.filter((_, j) => j !== i))}>✕</button>}
      </div>)}
      <div><button type="button" className="btn sm" onClick={() => p.setRows([...p.rows, { account_id: '', amount: '' }])}>＋ 再加一个账户</button></div>
      {p.data.old.length > 0 && <div className="stack" style={{ gap: 4 }}><span className="small">这些像是已经记过的工资支出，是这个月的就勾上（不再重复记）：</span>
        {p.data.old.map((x) => <label key={x.id} className="row small" style={{ gap: 8 }}><input type="checkbox" checked={p.tick2.includes(x.id)} onChange={(e) => p.setTick2(e.target.checked ? [...p.tick2, x.id] : p.tick2.filter((y) => y !== x.id))} />{dDate(x.on_date)} · {x.account} · <b>{money(x.amount)}</b> · {x.category} {x.note}</label>)}</div>}
      {p.miss && <span className="why">{p.miss}</span>}
    </div>);
}
export function PayrollPostModal({ month, onClose }) {
  const { org, role, toast, refresh } = useApp(); const p = usePayFrom(month); const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); try { await call(role, `select app.payroll_post($1,$2,$3)`, [org, month + '-01', JSON.stringify(p.pays)]); toast(`${month} 工资流水已补上`); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); } };
  return <Modal title={`${month} 工资 · 补流水`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={busy || !!p.miss} title={p.miss} onClick={go}>补上流水</button></>}>
    <div className="stack"><div>实发合计 <b style={{ fontSize: 18 }}>{money(p.net)}</b> XOF</div><PayFrom p={p} /></div></Modal>;
}

// 国内直收：钱在国内收的，不进本地任何账户，但流水里要看得到
export async function cnReceipts(org, a, b) {
  const [x, y] = await Promise.all([
    q(`select c.id, c.arrived_on as on_date, c.arrived_cny as amount, cu.code, cu.name as customer, r.rcv_no from app.cn_collects c join app.customers cu on cu.id = c.customer_id left join app.receipts r on r.id = c.receipt_id
       where c.org_id = $1 and c.status = 'arrived' and c.arrived_on between $2::date and $3::date`, [org, a, b]).catch(() => []),
    q(`select d.id, d.on_date, d.amount_cny as amount, cu.code, cu.name as customer, f.fob_no as rcv_no from app.fob_direct_pays d join app.fob_projects f on f.id = d.project_id join app.customers cu on cu.id = f.customer_id
       where d.org_id = $1 and d.status = 'arrived' and d.on_date between $2::date and $3::date`, [org, a, b]).catch(() => [])]);
  return [...x, ...y].map((r) => ({ ...r, cn: true, account: '国内直收（不进本地账户）', currency: 'CNY', kind: 'deposit', sign: 0, status: 'claimed', biz_type: '备件', flow_class: '收客户货款', note: '国内收的人民币' }));
}
