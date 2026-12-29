// 653（12-29 Frank）：
//  · 记完看结果 SavedHost / showSaved：记账后马上回服务器查这几笔在不在（手机网络不好时最怕「以为记了其实没存上」）
//  · 提现 WithdrawModal：填一次 = 转出 + 转入 + 手续费三笔流水，账户余额同步减
//  · 收款后对余额 BalOkBox / RcBalCard：冲完账要客户确认最新余额，没确认 = 没办完
import React, { useEffect, useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Modal, FRow, Choice, DatePicker, PhotoInput, MoneyIn, useKeep, clearKeep } from './ui.jsx';
import { CustLink } from './Archives.jsx';
import { money, today, dDate, friendlyError } from '../lib/format.js';

const N = (v) => Number(String(v ?? '').replace(/,/g, '') || 0);
const KIND = { expense: '支出', transfer_out: '转出', transfer_in: '转入', deposit: '到账', handover: '交款' };
const ST = { approved: '已记账', confirmed: '已记账', claimed: '已记账', pending: '等中方批', in_transit: '在途', rejected: '已作废' };

let CUR = null;
// ids = 刚记的流水；或 find = { account, amount, kind } 让它自己找刚才那一笔（老函数不回 id 的时候用）
export function showSaved(x) { CUR = { ...x, t: Date.now() }; window.dispatchEvent(new Event('la9s:saved')); }
export function SavedHost() {
  const { org, role, go } = useApp(); const [x, setX] = useState(null); const [res, setRes] = useState(null);
  useEffect(() => { const h = () => { setRes(null); setX(CUR); }; window.addEventListener('la9s:saved', h); return () => window.removeEventListener('la9s:saved', h); }, []);
  const check = async (cur) => {
    setRes(null);
    try {
      let ids = cur.ids?.filter(Boolean) || [];
      if (!ids.length && cur.find) ids = (await q(`select id from app.cash_moves where org_id = $1 and account_id = $2 and kind = $3 and amount = $4 and created_at > now() - interval '3 minutes' order by created_at desc limit 1`, [org, cur.find.account, cur.find.kind, cur.find.amount])).map((r) => r.id);
      const rows = ids.length ? (await call(role, `select app.moves_check($1,$2::uuid[]) as r`, [org, `{${ids.join(',')}}`]))[0].r : [];
      setRes({ rows, want: cur.want || ids.length || 1 });
    } catch (e) { setRes({ err: friendlyError(e) }); }
  };
  useEffect(() => { if (x) check(x); }, [x]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (!x) return null;
  const ok = res && !res.err && res.rows.length >= res.want; const close = () => setX(null);
  return (
    <Modal center title={!res ? '正在跟服务器核对…' : ok ? `✓ ${x.title || '已经存上了'}` : '⚠ 服务器上没查到'} onClose={close} risk={res && !ok ? 'red' : undefined}
      footer={<>{x.to && <button type="button" className="btn" onClick={() => { close(); go(x.to); }}>{x.toLabel || '去流水里看'} →</button>}<span className="grow" />{res && !ok && <button type="button" className="btn" onClick={() => check(x)}>再查一次</button>}<button type="button" className="btn primary" onClick={close}>知道了</button></>}>
      {!res ? <div className="empty">…</div> : res.err ? <div className="banner warn">查不了：{res.err}。网络好了点「再查一次」；还查不到就当没记上，重记一遍。</div>
        : !ok ? <div className="banner warn">应该有 {res.want} 笔，服务器上只查到 {res.rows.length} 笔。<b>先别重记</b>：点「再查一次」；还是没有，再重新记。</div>
          : <div className="sv">{res.rows.map((m) => <div key={m.id} className={`sv-r ${m.kind === 'transfer_in' || m.kind === 'deposit' ? 'in' : 'out'}`}>
            <i>{m.kind === 'transfer_in' || m.kind === 'deposit' ? '＋' : '−'}</i>
            <div><b>{KIND[m.kind] || m.kind} {money(m.amount, m.currency)} {m.currency}</b><small>{m.account} · {dDate(m.on)} · {ST[m.status] || m.status}{m.category ? ` · ${m.category}` : ''}</small><small>{m.note}</small></div>
            <span><small>这个账户现在</small><b>{money(m.balance, m.currency)}</b></span></div>)}
            {x.extra}</div>}
    </Modal>);
}

export function WithdrawModal({ onClose }) {
  const { org, role, toast, refresh } = useApp(); const K = 'cash.withdraw';
  const { data: acc } = useData(() => call(role, `select a.id, a.name, a.kind, a.currency, a.fee_pct, a.hold_limit, app.account_balance(a.id) as bal from app.cash_accounts a where a.org_id = $1 and a.active order by a.sort nulls last, a.name`, [org]), [org]);
  const [from, setFrom] = useKeep(K, 'from', ''); const [to, setTo] = useKeep(K, 'to', ''); const [amount, setAmount] = useKeep(K, 'amount', ''); const [fee, setFee] = useKeep(K, 'fee', '');
  const [feeT, setFeeT] = useState(false); const [on, setOn] = useState(today()); const [note, setNote] = useKeep(K, 'note', ''); const [proof, setProof] = useKeep(K, 'proof', ''); const [busy, setBusy] = useState(false); const [sure, setSure] = useState(false);
  if (!acc) return null;
  const a = acc.find((x) => x.id === from), b = acc.find((x) => x.id === to); const pct = N(a?.fee_pct) || 1;
  const feeV = feeT ? N(fee) : (a && a.kind !== 'cash' && N(amount) > 0 ? Math.round(N(amount) * pct / 100) : 0); const total = N(amount) + feeV;
  const opt = (x) => [x.id, `${x.name} · ${money(x.bal, x.currency)} ${x.currency}${N(x.hold_limit) > 0 && N(x.bal) >= N(x.hold_limit) * 0.9 ? ' · 快满了' : ''}`];
  const miss = [!from && '从哪个账户提', !to && '提到哪个账户', !(N(amount) > 0) && '提多少', !proof && '提现截图 / 小票'].filter(Boolean);
  const go = async () => {
    if (miss.length) return toast('还差：' + miss.join('、'), 'err');
    if (a && total > N(a.bal)) return toast(`${a.name} 里只有 ${money(a.bal, a.currency)}，不够提 ${money(total, a.currency)}（含手续费）`, 'err');
    if (!sure) return setSure(true);
    setBusy(true);
    try {
      const [{ r }] = await call(role, `select app.cash_withdraw($1,$2) as r`, [org, JSON.stringify({ from, to, amount: N(amount), fee: feeV, on, note, proof })]);
      clearKeep(K); refresh(); onClose();
      showSaved({ ids: [r.out, r.in, r.fee], want: feeV > 0 ? 3 : 2, title: `提现已记：${r.from_name} → ${r.to_name}`, to: 'cash' });
    } catch (e) { toast(friendlyError(e), 'err'); setSure(false); } finally { setBusy(false); }
  };
  return (
    <Modal title="提现 / 取钱" onClose={onClose} risk={sure ? 'yellow' : undefined}
      footer={<>{sure && <button type="button" className="btn" onClick={() => setSure(false)}>← 回去改</button>}<span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={busy} onClick={go}>{busy ? '记账中…' : sure ? '没错，记账' : '下一步：核对'}</button></>}>
      {sure ? <div className="stack">
        <div className="wd-sum"><div><small>{a.name}</small><b className="red-t2">− {money(total, a.currency)}</b><small>{money(a.bal, a.currency)} → {money(N(a.bal) - total, a.currency)}</small></div><i>→</i><div><small>{b.name}</small><b className="green-t2">＋ {money(N(amount), b.currency)}</b><small>{money(b.bal, b.currency)} → {money(N(b.bal) + N(amount), b.currency)}</small></div></div>
        <div className="small">会生成 {feeV > 0 ? '三' : '两'}笔流水：{a.name} 转出 {money(N(amount), a.currency)}、{b.name} 转入 {money(N(amount), a.currency)}{feeV > 0 ? `、${a.name} 支出手续费 ${money(feeV, a.currency)}（算进开支）` : ''}。提出来的钱不算开支，只有手续费算。</div></div>
        : <div className="stack">
          <FRow label="从哪个账户提" req><Choice value={from} onChange={(v) => { setFrom(v); setFeeT(false); }} options={acc.filter((x) => x.id !== to).map(opt)} placeholder="选账户（一般是 Wave）" /></FRow>
          <FRow label="提到哪个账户" req><Choice value={to} onChange={setTo} options={acc.filter((x) => x.id !== from && (!a || x.currency === a.currency)).map(opt)} placeholder="选账户（一般是现金）" /></FRow>
          <div className="wd-2"><FRow label="提多少" req><MoneyIn className="in" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="例 3,000,000" /></FRow>
            <FRow label={`手续费${a && a.kind !== 'cash' ? `（按 ${pct}% 带出，可改）` : ''}`}><MoneyIn className="in" inputMode="numeric" value={feeT ? fee : (feeV ? String(feeV) : '')} onChange={(e) => { setFeeT(true); setFee(e.target.value); }} placeholder="没有就空着" /></FRow></div>
          {N(amount) > 0 && a && <div className="small muted">{a.name} 一共减 <b>{money(total, a.currency)}</b>（提 {money(N(amount), a.currency)} + 手续费 {money(feeV, a.currency)}）</div>}
          <div className="wd-2"><FRow label="哪天"><DatePicker value={on} onChange={setOn} /></FRow><FRow label="备注"><input className="in" value={note} onChange={(e) => setNote(e.target.value)} placeholder="可不填" /></FRow></div>
          <FRow label="提现截图 / 小票" req><PhotoInput value={proof} onChange={setProof} label="截图 / 小票" /></FRow>
        </div>}
    </Modal>);
}

// 一笔收款跟客户对没对余额
export function BalOkBox({ id, customerId, done }) {
  const { role, toast, refresh, go } = useApp(); const [proof, setProof] = useState(''); const [busy, setBusy] = useState(false);
  if (done) return <div className="small green-t2">✓ 客户已确认余额</div>;
  const ok = async () => { if (!proof) return toast('还差：客户确认余额的截图', 'err'); setBusy(true); try { await call(role, `select app.receipt_balance_ok($1,$2)`, [id, proof]); toast('已记下：客户确认了余额'); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); } };
  return (<div className="balok">
    {customerId && <button type="button" className="btn sm" onClick={() => go(`customer/${customerId}`)}>① 去客户总账复制最新 Balance 发给客户 →</button>}
    <div className="small">② 客户回复「OK / 对的」以后，把截图放这里：</div>
    <PhotoInput value={proof} onChange={setProof} label="客户确认的截图" />
    <button type="button" className="btn sm primary" disabled={busy} onClick={ok}>{busy ? '存…' : '客户确认了'}</button></div>);
}
// 收款页顶上：还没跟客户对余额的收款
export function RcBalCard() {
  const { org, role, tick } = useApp(); const [open, setOpen] = useState(null);
  const { data } = useData(() => call(role, `select * from app.receipt_bal_todo($1)`, [org]).catch(() => []), [org, tick]);
  if (!data?.length) return null;
  return (<div className="card rcbal"><div className="card-h"><h2>收了钱，还没跟客户对余额</h2><span className="pill amber">{data.length} 笔</span></div>
    <div className="card-b">{data.map((r) => <div key={r.id} className="rcbal-r"><div><b><CustLink id={r.customer_id} name={r.customer_name} /></b><small className="muted"> {r.rcv_no} · {dDate(r.received_on)}</small></div><b>{money(r.amount, r.currency)} {r.currency}</b>
      <button type="button" className="btn sm" onClick={() => setOpen(r)}>去对</button></div>)}</div>
    {open && <Modal title={`${open.customer_name} · 对余额`} onClose={() => setOpen(null)} footer={<><span className="grow" /><button type="button" className="btn" onClick={() => setOpen(null)}>关</button></>}><BalOkBox id={open.id} customerId={open.customer_id} /></Modal>}
  </div>);
}
