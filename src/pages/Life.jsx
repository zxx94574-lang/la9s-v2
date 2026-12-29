// 653（12-29 Frank）：中方生活费，单独一个板块，不和公司运营的账混。只有中方看得到。
//  每人：月初结余 + 这个月发的（月额美金 × 当月汇率 × 在的天数 ÷ 当月天数）− 这个月花的（自己那一份）＋ 自己掏钱垫的 = 现在结余
//  记一笔：金额 → 谁付的 → 从公司哪个账户付的（会自动出一笔流水、账户余额同步减；选「自己的钱」就不动公司账户）→ 算在谁头上（均分 / 各填各的）
import React, { useEffect, useState } from 'react';
import { call } from '../db/client.js';
import { useApp, useData, Modal, FRow, Choice, DatePicker, PhotoInput, MoneyIn, LazyThumb, ConfirmBtn, useKeep, clearKeep } from '../components/ui.jsx';
import { money, today, dDate, friendlyError } from '../lib/format.js';
import { readIntent, useIntent } from '../components/MobileSheet.jsx';
import { showSaved } from '../components/Fin653.jsx';

const N = (v) => Number(String(v ?? '').replace(/,/g, '') || 0);
const addM = (ym, n) => { const d = new Date(`${ym}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };

export default function Life() {
  const { org, role, toast, refresh, tick } = useApp(); const [ym, setYm] = useState(today().slice(0, 7)); const [modal, setModal] = useState(null);
  const { data: B, error } = useData(() => call(role, `select app.life_board($1,$2::date) as r`, [org, `${ym}-01`]).then((r) => r[0].r), [org, ym, tick]);
  useEffect(() => { if (readIntent('life_add')) setModal({ t: 'add' }); }, []); useIntent(['life_add'], () => setModal({ t: 'add' }));
  if (role !== 'admin') return <div className="card"><div className="empty">生活费只有中方看得到。</div></div>;
  if (error) return <div className="banner warn">读不到生活费：{friendlyError(error)}</div>;
  if (!B) return <div className="card"><div className="empty">加载中…</div></div>;
  const M = B.members.filter((m) => m.active || N(m.spent) || N(m.before)); const nm = (id) => B.members.find((m) => m.id === id)?.name || '—';
  const bal = (m) => N(m.before) + N(m.grant?.amount_xof) - N(m.spent) + N(m.own); const settled = !!B.settled; const live = B.expenses.filter((e) => !e.voided);
  const settle = async () => { try { await call(role, `select app.life_settle($1,$2::date)`, [org, `${ym}-01`]); toast(`${ym} 已清算，这个月不能再改`); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  const voidIt = async (e, why) => { try { await call(role, `select app.life_expense_void($1,$2)`, [e.id, why]); toast('已作废' + (e.account_id ? '，账户里的钱也加回去了' : '')); setModal(null); refresh(); } catch (er) { toast(friendlyError(er), 'err'); } };
  return (
    <>
      <div className="pagehead"><div><div className="eyebrow">Frais de vie</div><h1>生活费</h1></div>
        <div className="row period-bar p1">
          {!settled && M.length > 0 && <button type="button" className="btn primary" onClick={() => setModal({ t: 'add' })}>＋ 记一笔</button>}
          <span className="al-seg"><button type="button" aria-label="上个月" onClick={() => setYm(addM(ym, -1))}>‹</button><button type="button" className="on">{ym}</button><button type="button" aria-label="下个月" disabled={ym >= today().slice(0, 7)} onClick={() => setYm(addM(ym, 1))}>›</button></span></div></div>
      {!B.members.length ? <div className="card"><div className="empty">还没有人。先加人：名字、每月多少美金、现在手里还剩多少。<div style={{ marginTop: 10 }}><button type="button" className="btn primary" onClick={() => setModal({ t: 'member' })}>＋ 加第一个人</button></div></div></div> : <>
        <div className="lf-people">{M.map((m) => <div key={m.id} className="card lf-p">
          <div className="lf-ph"><b>{m.name}</b><button type="button" className="linkbtn small" onClick={() => setModal({ t: 'member', m })}>改</button></div>
          <div className={`lf-bal ${bal(m) < 0 ? 'red-t2' : ''}`}>{money(bal(m))}<small> XOF 结余</small></div>
          <div className="lf-kv"><span>月初结余</span><b>{money(m.before)}</b><span>这个月发{m.grant ? `（${N(m.grant.usd)} USD × ${N(m.grant.rate)}${m.grant.days_off ? `，不在 ${m.grant.days_off} 天` : ''}）` : ''}</span><b>{m.grant ? `＋ ${money(m.grant.amount_xof)}` : <i className="amber-t">还没发</i>}</b>
            <span>这个月花的（自己那份）</span><b>− {money(m.spent)}</b>{N(m.own) > 0 && <><span>自己掏钱垫的</span><b>＋ {money(m.own)}</b></>}</div></div>)}
          <div className="card lf-p lf-ops"><b>{ym}</b>
            <span className="small muted">{B.rate ? `汇率 1 USD = ${N(B.rate)} XOF` : '这个月还没发'}</span><span className="small muted">一共花了 {money(live.reduce((a, e) => a + N(e.amount), 0))} XOF · {live.length} 笔</span>
            {!settled && <button type="button" className="btn sm" onClick={() => setModal({ t: 'grant' })}>{B.rate ? '改这个月发多少' : '发这个月的生活费'}</button>}
            {!settled && <button type="button" className="btn sm" onClick={() => setModal({ t: 'member' })}>＋ 加人</button>}
            {settled ? <span className="pill green">已清算 {String(B.settled.settled_at).slice(0, 10)}</span> : ym < today().slice(0, 7) || Number(today().slice(8)) >= 25 ? <ConfirmBtn className="btn sm primary" title={`清算 ${ym}`} body="清算以后这个月的生活费不能再记、不能再改，每个人的结余带到下个月。" okText="清算" onOk={settle}>月底清算</ConfirmBtn> : null}</div></div>
        <div className="card"><div className="card-h"><h2>{ym} 明细</h2></div>
          {!B.expenses.length ? <div className="empty">这个月还没记。</div> : <div className="lf-list">{B.expenses.map((e) => <button type="button" key={e.id} className={`lf-e ${e.voided ? 'void' : ''}`} onClick={() => setModal({ t: 'view', e })}>
            <span className="lf-d">{dDate(e.on).slice(5)}</span><span className="lf-w"><b>{e.what || '生活费'}</b><small>{nm(e.payer_id)} 付 · {e.account || '自己的钱'}{e.voided ? ` · 已作废：${e.void_reason}` : ''}</small>
              <small>{(e.shares || []).map((s) => `${nm(s.member_id)} ${money(s.amount)}`).join(' · ')}</small></span><b className="lf-a">{money(e.amount)}</b></button>)}</div>}</div></>}
      {modal?.t === 'add' && <AddModal B={B} onClose={() => setModal(null)} />}
      {modal?.t === 'member' && <MemberModal m={modal.m} onClose={() => setModal(null)} />}
      {modal?.t === 'grant' && <GrantModal B={B} ym={ym} onClose={() => setModal(null)} />}
      {modal?.t === 'view' && <ViewModal e={modal.e} nm={nm} locked={settled} onVoid={voidIt} onClose={() => setModal(null)} />}
    </>);
}

function AddModal({ B, onClose }) {
  const { org, role, toast, refresh } = useApp(); const K = 'life.add'; const act = B.members.filter((m) => m.active);
  const { data: acc } = useData(() => call(role, `select a.id, a.name, app.account_balance(a.id) as bal from app.cash_accounts a where a.org_id = $1 and a.active and a.currency = 'XOF' order by a.sort nulls last, a.name`, [org]), [org]);
  const [amount, setAmount] = useKeep(K, 'amount', ''); const [what, setWhat] = useKeep(K, 'what', ''); const [payer, setPayer] = useKeep(K, 'payer', ''); const [account, setAccount] = useKeep(K, 'account', '');
  const [on, setOn] = useState(today()); const [proof, setProof] = useKeep(K, 'proof', ''); const [who, setWho] = useKeep(K, 'who', []); const [mode, setMode] = useKeep(K, 'mode', 'even'); const [each, setEach] = useKeep(K, 'each', {}); const [busy, setBusy] = useState(false);
  const A = N(amount); const tg = (id) => setWho(who.includes(id) ? who.filter((x) => x !== id) : [...who, id]);
  // 均分：除不尽的零头算在第一个人头上，加起来一定等于总数
  const even = (() => { if (!who.length) return {}; const b = Math.floor(A / who.length); return Object.fromEntries(who.map((id, i) => [id, i === 0 ? A - b * (who.length - 1) : b])); })();
  const shares = who.map((id) => ({ member_id: id, amount: mode === 'even' ? even[id] : N(each[id]) })); const sum = shares.reduce((a, s) => a + s.amount, 0); const left = A - sum;
  const miss = [!(A > 0) && '金额', !payer && '谁付的', account === '' && '从哪付的', !who.length && '算在谁头上', mode === 'each' && Math.abs(left) > 1 && `每个人的数（还差 ${money(left)}）`, !proof && '小票 / 截图'].filter(Boolean);
  const save = async () => {
    if (miss.length) return toast('还差：' + miss.join('、'), 'err'); setBusy(true);
    try {
      const [{ r }] = await call(role, `select app.life_expense_add($1,$2) as r`, [org, JSON.stringify({ on, amount: A, what, payer_id: payer, account_id: account === 'own' ? null : account, proof, shares })]);
      clearKeep(K); refresh(); onClose();
      if (r.move) showSaved({ ids: [r.move], title: '生活费已经存上了', to: 'life', toLabel: '回生活费' }); else toast('已记下（自己的钱垫的，不动公司账户）');
    } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  return (
    <Modal title="生活费 · 记一笔" onClose={onClose} footer={<><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={busy} onClick={save}>{busy ? '记账中…' : '记下'}</button></>}>
      <div className="stack">
        <div className="wd-2"><FRow label="花了多少 XOF" req><MoneyIn className="in" inputMode="numeric" autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="例 10,000" /></FRow><FRow label="买什么"><input className="in" value={what} onChange={(e) => setWhat(e.target.value)} placeholder="超市 / 买菜 / 吃饭…" /></FRow></div>
        <FRow label="谁付的" req><div className="lf-chips">{act.map((m) => <button type="button" key={m.id} className={`chip ${payer === m.id ? 'on' : ''}`} onClick={() => setPayer(m.id)}>{m.name}</button>)}</div></FRow>
        <FRow label="从哪付的" req><Choice value={account} onChange={setAccount} options={[['own', '他自己的钱（不动公司账户）'], ...(acc || []).map((a) => [a.id, `${a.name} · ${money(a.bal)}`])]} placeholder="公司的哪个账户，或自己的钱" /></FRow>
        {account && account !== 'own' && A > 0 && N((acc || []).find((x) => x.id === account)?.bal) < A && <div className="banner warn small">这个账户账面只有 {money((acc || []).find((x) => x.id === account)?.bal)}，不够付这一笔。照样能记（记完账面是负的）——先看看是不是有收款还没登记。</div>}
        <FRow label="算在谁头上" req><div className="lf-chips">{act.map((m) => <button type="button" key={m.id} aria-pressed={who.includes(m.id)} className={`chip ${who.includes(m.id) ? 'on' : ''}`} onClick={() => tg(m.id)}>{who.includes(m.id) ? '✓ ' : ''}{m.name}</button>)}
          <button type="button" className="linkbtn small" onClick={() => setWho(act.map((m) => m.id))}>全选</button></div></FRow>
        {who.length > 0 && <><span className="al-seg"><button type="button" className={mode === 'even' ? 'on' : ''} onClick={() => setMode('even')}>均分（÷ {who.length}）</button><button type="button" className={mode === 'each' ? 'on' : ''} onClick={() => { setMode('each'); setEach(Object.fromEntries(who.map((id) => [id, String(each[id] ?? even[id] ?? '')]))); }}>各填各的</button></span>
          <div className="lf-split">{who.map((id) => <label key={id}><span>{act.find((m) => m.id === id)?.name}</span>{mode === 'even' ? <b>{money(even[id])}</b> : <MoneyIn className="in" inputMode="numeric" value={each[id] ?? ''} onChange={(e) => setEach({ ...each, [id]: e.target.value })} />}</label>)}
            {mode === 'each' && <div className={`small ${Math.abs(left) > 1 ? 'red-t2' : 'green-t2'}`}>{Math.abs(left) > 1 ? <>还有 {money(left)} 没分{who.length > 0 && <button type="button" className="linkbtn small" onClick={() => { const last = who[who.length - 1]; setEach({ ...each, [last]: String(N(each[last]) + left) }); }}> 算给 {act.find((m) => m.id === who[who.length - 1])?.name} ›</button>}</> : '✓ 分完了，加起来等于总数'}</div>}</div></>}
        <div className="wd-2"><FRow label="哪天"><DatePicker value={on} onChange={setOn} /></FRow><FRow label="小票 / 截图" req><PhotoInput value={proof} onChange={setProof} label="小票 / 截图" /></FRow></div>
      </div>
    </Modal>);
}
function MemberModal({ m, onClose }) {
  const { org, role, toast, refresh } = useApp(); const [f, setF] = useState({ name: m?.name || '', monthly_usd: m ? String(N(m.monthly_usd)) : '', opening_xof: m ? String(N(m.opening_xof)) : '', active: m ? m.active : true });
  const save = async () => { try { await call(role, `select app.life_member_save($1,$2)`, [org, JSON.stringify({ id: m?.id, name: f.name, monthly_usd: N(f.monthly_usd), opening_xof: N(f.opening_xof), active: f.active })]); toast('已存'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (<Modal title={m ? `改 ${m.name}` : '加人'} onClose={onClose} footer={<><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" onClick={save}>存下</button></>}>
    <div className="stack"><FRow label="名字" req><input className="in" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></FRow>
      <div className="wd-2"><FRow label="每月生活费 USD"><MoneyIn className="in" inputMode="decimal" value={f.monthly_usd} onChange={(e) => setF({ ...f, monthly_usd: e.target.value })} /></FRow><FRow label="开始用系统时的结余 XOF"><MoneyIn className="in" inputMode="numeric" value={f.opening_xof} onChange={(e) => setF({ ...f, opening_xof: e.target.value })} placeholder="没有填 0，超支填负数" /></FRow></div>
      {m && <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={!f.active} onChange={(e) => setF({ ...f, active: !e.target.checked })} />已经不在这边了（不再出现在选人里，历史照样留着）</label>}</div></Modal>);
}
function GrantModal({ B, ym, onClose }) {
  const { org, role, toast, refresh } = useApp(); const act = B.members.filter((m) => m.active); const [rate, setRate] = useState(B.rate ? String(N(B.rate)) : '');
  const [off, setOff] = useState(Object.fromEntries(act.map((m) => [m.id, String(m.grant?.days_off || '')]))); const days = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
  const amt = (m) => Math.round(N(m.monthly_usd) * N(rate) * (days - Math.min(days, N(off[m.id]))) / days);
  const save = async () => { try { await call(role, `select app.life_grant_month($1,$2::date,$3,$4)`, [org, `${ym}-01`, N(rate), JSON.stringify(act.map((m) => ({ member_id: m.id, days_off: N(off[m.id]) })))]); toast(`${ym} 的生活费已发`); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (<Modal title={`发 ${ym} 的生活费`} onClose={onClose} footer={<><span className="small muted">回国 / 不在的天数不算</span><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" onClick={save}>发</button></>}>
    <div className="stack"><FRow label="这个月的汇率：1 USD = ? XOF" req><MoneyIn className="in" inputMode="decimal" style={{ maxWidth: 160 }} value={rate} onChange={(e) => setRate(e.target.value)} placeholder="例 600" /></FRow>
      <div className="tg-grid lf-g"><b>谁</b><b>不在几天（共 {days} 天）</b><b>发多少 XOF</b>{act.map((m) => <React.Fragment key={m.id}><span>{m.name}<small className="muted"> {N(m.monthly_usd)} USD</small></span><MoneyIn className="in" inputMode="numeric" aria-label={`${m.name} 不在几天`} value={off[m.id]} onChange={(e) => setOff({ ...off, [m.id]: e.target.value })} placeholder="0" /><b>{N(rate) ? money(amt(m)) : '—'}</b></React.Fragment>)}</div></div></Modal>);
}
function ViewModal({ e, nm, locked, onVoid, onClose }) {
  const { role } = useApp(); const [why, setWhy] = useState(''); const [ask, setAsk] = useState(false);
  return (<Modal title={`${e.what || '生活费'} · ${money(e.amount)} XOF`} onClose={onClose} footer={<>{!e.voided && !locked && !ask && <button type="button" className="btn" onClick={() => setAsk(true)}>作废这一笔</button>}<span className="grow" /><button type="button" className="btn primary" onClick={onClose}>关</button></>}>
    <div className="stack"><div className="small">{dDate(e.on)} · {nm(e.payer_id)} 付 · {e.account || '自己的钱'}</div>
      <div className="lf-split">{(e.shares || []).map((s) => <label key={s.member_id}><span>{nm(s.member_id)}</span><b>{money(s.amount)}</b></label>)}</div>
      {e.has_proof && <LazyThumb has size={56} label="小票" load={async () => (await call(role, `select app.life_proof($1) as proof`, [e.id]))[0]?.proof} />}
      {ask && <div className="stack"><input className="in" autoFocus value={why} onChange={(ev) => setWhy(ev.target.value)} placeholder="为什么作废（例：记重了）" /><button type="button" className="btn primary" onClick={() => onVoid(e, why)}>确认作废{e.account_id ? '（账户里的钱加回去）' : ''}</button></div>}</div></Modal>);
}
