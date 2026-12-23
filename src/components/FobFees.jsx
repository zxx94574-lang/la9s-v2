// 0171（Frank 12-16，628 / 629 / 632 / 633 / 634）：FOB 分批发货的两本账 —— 货款（单的币种）+ 运费（西法，代客户垫付，不算销售额 / 毛利）
//   FobMoneyCard  FOB 单里：运费项、每片运费、每一批（从哪个入仓号出、这批的价、这批摊的运费）、两个余额、记一笔收款
//   FobLogiCard   FOB 单里：物流公司联系人 + 提货方式 + 提货几步（换谁做都照这几步）
//   FobReceiptModal 记一笔 FOB 客户的钱：系统自动冲最老的，也可以指定一张 / 几张
//   FobStatement  对账单（照 Frank 的表）；CourierBlock 客户档案里的固定送货员 / 备选
import { MoveLink } from './PostRules.jsx';
import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { q, call } from '../db/client.js';
import { useApp, useData, Pill, Modal, PhotoInput, DatePicker, MoneyIn, Info, LazyThumb } from './ui.jsx';
import Grid from './Grid.jsx';
import { OptChoice } from './Opts.jsx';
import { hasAny } from '../lib/domain.js';
import { money, qty, dDate, today, friendlyError } from '../lib/format.js';
import { fmtPhone } from '../lib/phone.js';

const N = (v) => Number(v || 0);
const daysAgo = (d) => (d ? Math.max(0, Math.round((new Date(today()) - new Date(dDate(d))) / 864e5)) : null);
const canMoney = (role) => hasAny(role, ['admin', 'finance']);

export function useFobMoney(projectId) {
  const { org, role } = useApp();
  return useData(async () => {
    if (!canMoney(role)) return null;
    const [m, fees, feePays, ships, holders] = await Promise.all([
      call(role, `select * from app.fob_money($1) where project_id = $2`, [org, projectId]),
      q(`select e.id, e.kind, e.amount, e.on_date, e.payee, (e.proof is not null) as has_proof, e.note, e.move_id, e.status, e.void_note, m.status as move_status, s.short_name as holder
         from app.fob_fees e left join app.cash_moves m on m.id = e.move_id left join app.employees s on s.id = m.staff_id where e.project_id = $1 order by e.on_date, e.created_at`, [projectId]),
      q(`select y.id, y.amount, y.on_date, a.name as account, (y.proof is not null) as has_proof, y.note from app.fob_fee_pays y left join app.cash_accounts a on a.id = y.account_id where y.project_id = $1 and y.status = 'active' order by y.on_date`, [projectId]),
      call(role, `select * from app.fob_statement($1) where project_id = $2`, [org, projectId]),
      q(`select distinct e.id, e.short_name from app.cash_accounts a join app.employees e on e.id = a.holder_employee_id where a.org_id = $1 and a.active and a.is_public order by e.short_name`, [org]),
    ]);
    return { m: m[0] || null, fees, feePays, ships, holders };
  }, [org, role, projectId]);
}

export function FobMoneyCard({ f }) {
  const { role, toast, refresh } = useApp();
  const { data } = useFobMoney(f.id);
  const [open, setOpen] = useState(null);   // fee | pay | stmt
  if (!canMoney(role) || !data || !data.m) return null;
  const { m, fees, feePays, ships, holders } = data; const admin = role === 'admin';
  const goodsOwe = N(m.goods_due) - N(m.goods_paid), feeOwe = N(m.fee_due) - N(m.fee_paid);
  const run = async (msg, sql, p) => { try { await call(role, sql, p); toast(msg); refresh(); return true; } catch (e) { toast(friendlyError(e), 'err'); return false; } };
  const live = fees.filter((x) => x.status === 'active');
  return (
    <div className="card card-b" style={{ marginTop: 12 }}>
      <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h3 style={{ margin: 0 }}>两本账 <Info>货款按这张单的币种（{f.currency}），运费一律西法，两本账分开、永不相加。运费是替客户垫付的（到港物流费、感谢费、货车到仓运费…），不算销售额、不算毛利。每片运费 = 运费合计 ÷ 整单片数；客户欠的运费 = 每片运费 × 已发片数。后来再加运费项会自动重算，前面已发批次的差额直接体现在运费余额里。</Info></h3>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={() => setOpen('stmt')}>对账单</button>
          <button type="button" className="btn" onClick={() => setOpen('fee')}>＋ 运费项</button>
          <button type="button" className="btn primary" onClick={() => setOpen('pay')}>记一笔收款</button>
        </div>
      </div>
      <div className="d2-sub" style={{ marginTop: 10 }}>
        <div className="d2-m"><span className="k">货款 · 已发 {qty(m.qty_shipped)} / {qty(m.qty_total)} 片</span><span className="v"><b>{money(m.goods_due, f.currency)}</b></span><span className="d">已收 {money(m.goods_paid, f.currency)}</span></div>
        <div className="d2-m"><span className="k">货款余额 {f.currency}</span><span className="v"><b className={goodsOwe > 0.5 ? 'num-red' : ''}>{goodsOwe < -0.5 ? `预付 ${money(-goodsOwe, f.currency)}` : money(Math.max(goodsOwe, 0), f.currency)}</b></span><span className="d">{goodsOwe > 0.5 ? '已发的货还没收齐' : '已发的货收齐了'}</span></div>
        <div className="d2-m"><span className="k">运费合计 XOF · 每片 {N(m.fee_pc).toFixed(1)}</span><span className="v"><b>{money(m.fee_total, 'XOF')}</b></span><span className="d">已发部分 {money(m.fee_due, 'XOF')} · 已收 {money(m.fee_paid, 'XOF')}</span></div>
        <div className="d2-m"><span className="k">运费余额 XOF</span><span className="v"><b className={feeOwe > 0.5 ? 'num-red' : ''}>{feeOwe < -0.5 ? `预付 ${money(-feeOwe, 'XOF')}` : money(Math.max(feeOwe, 0), 'XOF')}</b></span><span className="d">{live.length ? `${live.length} 项运费` : '还没登记运费'}</span></div>
      </div>
      {ships.length > 0 && <><h4 style={{ margin: '14px 0 6px' }}>每一批</h4>
        <Grid id="fob-batches" noTools rows={ships} columns={[
          { key: 'shipped_on', label: '发货日期', w: 104, value: (r) => dDate(r.shipped_on) },
          { key: 'days', label: '已过', w: 70, type: 'number', value: (r) => daysAgo(r.shipped_on), render: (r) => <span className={goodsOwe > 0.5 && daysAgo(r.shipped_on) > 30 ? 'red-t2' : ''}>{daysAgo(r.shipped_on)} 天</span> },
          { key: 'model', label: '型号', w: 110 },
          { key: 'qty', label: '片数', w: 80, type: 'number', sum: true, value: (r) => N(r.qty) },
          { key: 'source', label: '入仓号', w: 130, value: (r) => r.source || '', edit: (r) => ({ type: 'text', value: r.source || '', onChange: (v) => ((v || '') === (r.source || '') ? null : run('已记入仓号', `select app.fob_ship_set($1,$2)`, [r.ship_line_id, JSON.stringify({ source: v || '' })])) }) },
          { key: 'unit_price', label: `单价 ${f.currency}`, w: 110, type: 'number', value: (r) => N(r.unit_price),
            render: (r) => <span>{money(r.unit_price, f.currency)}{r.price_changed && <Pill tone="amber">改过</Pill>}</span>,
            ...(admin ? { edit: (r) => ({ type: 'number', value: N(r.unit_price), onChange: (v) => (v === '' || v == null || Number(v) === N(r.unit_price) ? null : run('已改这一批的价', `select app.fob_ship_set($1,$2)`, [r.ship_line_id, JSON.stringify({ unit_price: Number(v) })])) }) } : {}) },
          { key: 'total', label: `货款 ${f.currency}`, w: 120, type: 'number', sum: true, value: (r) => N(r.total), render: (r) => money(r.total, f.currency) },
          { key: 'fee', label: '运费 XOF', w: 110, type: 'number', sum: true, value: (r) => N(r.fee), render: (r) => money(r.fee, 'XOF') },
        ]} /></>}
      {fees.length > 0 && <><h4 style={{ margin: '14px 0 6px' }}>运费项</h4>
        <Grid id="fob-fees" noTools rows={fees} columns={[
          { key: 'on_date', label: '日期', w: 104, value: (r) => dDate(r.on_date) },
          { key: 'kind', label: '哪一种', w: 150, render: (r) => <span style={r.status !== 'active' ? { textDecoration: 'line-through', opacity: .55 } : null}>{r.kind}</span> },
          { key: 'payee', label: '付给谁', w: 130 },
          { key: 'amount', label: '金额 XOF', w: 110, type: 'number', value: (r) => (r.status === 'active' ? N(r.amount) : 0), sum: true, render: (r) => money(r.amount, 'XOF') },
          { key: 'who', label: '谁付的', w: 170, value: (r) => r.holder || '', render: (r) => (r.status !== 'active' ? <Pill tone="gray">已作废 · {r.void_note}</Pill> : r.move_id ? <span>{r.holder} 代付 <Pill tone={['approved', 'confirmed'].includes(r.move_status) ? 'green' : r.move_status === 'rejected' ? 'red' : 'amber'}>{['approved', 'confirmed'].includes(r.move_status) ? '已核对 · 已从他的账里减' : r.move_status === 'rejected' ? '没通过' : '等中方核对'}</Pill> <MoveLink id={r.move_id} /></span> : <Pill tone="amber">没挂流水</Pill>) },
          { key: 'proof', label: '凭证', w: 60, value: (r) => (r.has_proof ? '有' : ''), render: (r) => (r.has_proof ? <LazyThumb has load={async () => (await q(`select proof from app.fob_fees where id = $1`, [r.id]))[0]?.proof} /> : <Pill tone="red">没有</Pill>) },
          { key: 'note', label: '备注', w: 160 },
        ]} rowActions={admin ? [{ label: '作废', danger: true, when: (r) => r.status === 'active', run: (rs) => setOpen({ void: rs }) }] : undefined} /></>}
      {feePays.length > 0 && <div className="small muted" style={{ marginTop: 8 }}>运费收款：{feePays.map((y) => <span key={y.id} className="nw" style={{ marginRight: 14 }}>{dDate(y.on_date)} {money(y.amount, 'XOF')}（{y.account || '—'}）{admin && <button type="button" className="linkbtn small" onClick={() => setOpen({ voidPay: { id: y.id, amount: y.amount, cur: 'XOF', fee: true } })}>作废</button>}</span>)}</div>}
      {open === 'fee' && <FeeModal f={f} holders={holders} onClose={() => setOpen(null)} />}
      {open === 'pay' && <FobReceiptModal customerId={f.customer_id} customerName={f.customer_name} only={f} onClose={() => setOpen(null)} />}
      {open === 'stmt' && <Modal wide title={`${f.customer_name} · FOB 对账单`} onClose={() => setOpen(null)}><FobStatement customerId={f.customer_id} /></Modal>}
      {open?.voidPay && <VoidFobPay y={open.voidPay} onClose={() => setOpen(null)} />}
      {open?.void && <VoidFee rows={open.void} onClose={() => setOpen(null)} />}
    </div>
  );
}

// 0177：FOB 收款 / 收运费记错了 → 作废（流水一起撤）
export function VoidFobPay({ y, onClose }) {
  const { role, toast, refresh } = useApp(); const [why, setWhy] = useState('');
  const go = async () => { try { await call(role, y.fee ? `select app.fob_fee_pay_void($1,$2)` : `select app.fob_payment_void($1,$2)`, [y.id, why]); toast('已作废，流水和已收都撤回了'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return <Modal risk="red" title={`作废这笔收款 · ${money(y.amount, y.cur)} ${y.cur}`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!why.trim()} onClick={go}>作废</button></>}>
    <div className="stack"><div className="small">账户余额减掉这笔，这张 FOB 单的已收也跟着减。记错金额的：先作废，再重新记一笔对的。</div>
      <div className="field req"><label>为什么作废</label><input className="in" autoFocus value={why} onChange={(e) => setWhy(e.target.value)} placeholder="例：记重了 / 金额打错" /></div></div>
  </Modal>;
}

function VoidFee({ rows, onClose }) {
  const { role, toast, refresh } = useApp(); const [why, setWhy] = useState('');
  const go = async () => { try { for (const r of rows) await call(role, `select app.fob_fee_void($1,$2)`, [r.id, why]); toast('已作废，每片运费已重算'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return <Modal risk="yellow" title={`作废 ${rows.length} 项运费`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!why.trim()} onClick={go}>作废</button></>}>
    <div className="field req"><label>为什么作废</label><input className="in" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="例：记重了" /></div>
    <div className="hint hi">作废后每片运费会重算，客户的运费余额跟着变。如果这笔是持有人代付的，那笔代付流水不会自动撤，要到资金账户里另外处理。</div>
  </Modal>;
}

function FeeModal({ f, holders, onClose }) {
  const { role, toast, refresh } = useApp();
  const [v, setV] = useState({ kind: '', amount: '', date: today(), payee: '', holder: '', proof: '', note: '' }); const [tried, setTried] = useState(false); const [busy, setBusy] = useState(false);
  const needProof = !!v.holder;
  const ok = v.kind && Number(v.amount) > 0 && (!needProof || v.proof);
  const save = async () => { setTried(true); if (!ok || busy) return; setBusy(true);
    try { await call(role, `select app.fob_fee_add($1,$2)`, [f.id, JSON.stringify({ kind: v.kind, amount: Number(v.amount), on_date: v.date, payee: v.payee, holder_id: v.holder || null, proof: v.proof || null, note: v.note })]);
      toast(v.holder ? '已记运费；代付流水等中方核对后从他的账里减' : '已记运费，每片运费已重算'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); } };
  return (
    <Modal title={`${f.fob_no} · 加一项运费`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" onClick={save}>{busy ? '保存中…' : '保存'}</button></>}>
      <div className="stack">
        <div className="field req"><label>哪一种</label><OptChoice optKey="fob_fee_kind" title="FOB 运费项" value={v.kind} onChange={(x) => setV({ ...v, kind: x })} err={tried && !v.kind} /></div>
        <div className="grid2"><div className={`field req`}><label>金额 XOF</label><MoneyIn className={`in ${tried && !(Number(v.amount) > 0) ? 'err-in' : ''}`} inputMode="numeric" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value.replace(/[^\d.]/g, '') })} /></div>
          <div className="field"><label>日期</label><DatePicker value={v.date} onChange={(x) => setV({ ...v, date: x })} /></div></div>
        <div className="field"><label>付给谁</label><input className="in" value={v.payee} onChange={(e) => setV({ ...v, payee: e.target.value })} placeholder="物流公司 / 搬货的人 / 货车司机" /></div>
        <div className="field"><label>谁付的 <Info>选了人 = 他用手里公司的钱代付：同时生成一笔他的代付流水（必须有凭证），中方核对通过后，从他欠公司的钱里减掉。例：他代收了 1000 万、付物流 50 万 → 核对后他欠 950 万。不选 = 只登记这项运费，不动任何账户。</Info></label>
          <OptChoice optKey="fob_fee_payer" title="谁付的" data value={v.holder} onChange={(x) => setV({ ...v, holder: x })} options={[['', '只登记（不动账户）'], ...(holders || []).map((h) => [h.id, `${h.short_name} 代付`])]} flat={false} style={{ width: 260 }} /></div>
        <div className={`field ${needProof ? 'req' : ''} ${tried && needProof && !v.proof ? 'err' : ''}`}><label>凭证（付款截图；现金拍物流公司 / 收据）</label><PhotoInput value={v.proof} onChange={(x) => setV({ ...v, proof: x })} /></div>
        <div className="field"><label>备注</label><input className="in" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></div>
      </div>
    </Modal>
  );
}

// 记一笔 FOB 客户的钱：只记一次流水，冲哪张单由系统按「最老的先冲」算；要指定就自己分
export function FobReceiptModal({ customerId, customerName, only, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const { data } = useData(async () => {
    const [accs, ps, m] = await Promise.all([
      q(`select id, name, kind, currency from app.cash_accounts where org_id = $1 and active and not coalesce(is_public, false) order by sort nulls last, name`, [org]),
      q(`select f.id, f.fob_no, f.currency::text as currency, f.status::text as status, f.created_at from app.fob_projects f where f.org_id = $1 and f.customer_id = $2 and f.status <> 'cancelled' order by f.created_at`, [org, customerId]),
      call(role, `select * from app.fob_money($1) where customer_id = $2`, [org, customerId])]);
    const M = new Map(m.map((x) => [x.project_id, x]));
    return { accs, ps: ps.map((p) => ({ ...p, m: M.get(p.id) })) };
  }, [org, customerId]);
  const cur0 = only?.currency || 'CNY';
  const [v, setV] = useState({ what: 'goods', amount: '', date: today(), account: '', proof: '', note: '', mode: 'auto', split: {} }); const [tried, setTried] = useState(false); const [busy, setBusy] = useState(false);
  if (!data) return <Modal title="记一笔 FOB 收款" onClose={onClose}><div className="empty">加载中…</div></Modal>;
  const accs = data.accs.filter((a) => (v.what === 'fee' ? a.currency === 'XOF' : true));
  const acc = data.accs.find((a) => a.id === v.account);
  const cur = v.what === 'fee' ? 'XOF' : (acc?.currency || cur0);
  const ps = data.ps.filter((p) => v.what === 'fee' || p.currency === cur);
  const owe = (p) => (v.what === 'fee' ? Math.max(N(p.m?.fee_due) - N(p.m?.fee_paid), 0) : Math.max(Math.max(N(p.m?.goods_total), N(p.m?.goods_due)) - N(p.m?.goods_paid), 0));
  // 自动冲：最老的先冲，预览给他看
  let left = Number(v.amount) || 0; const plan = ps.map((p) => { const use = Math.min(left, owe(p)); left -= use; return { ...p, use }; });
  const splitSum = Object.values(v.split).reduce((a, x) => a + (Number(x) || 0), 0);
  const ok = Number(v.amount) > 0 && v.account && v.proof && (v.mode === 'auto' || Math.abs(splitSum - Number(v.amount)) < 0.01) && ps.length > 0;
  const save = async () => { setTried(true); if (!ok || busy) return; setBusy(true);
    try {
      const targets = v.mode === 'pick' ? Object.entries(v.split).filter(([, x]) => Number(x) > 0).map(([project_id, x]) => ({ project_id, amount: Number(x) })) : null;
      await call(role, `select app.fob_receipt($1,$2,$3)`, [org, customerId, JSON.stringify({ what: v.what, amount: Number(v.amount), on_date: v.date, account_id: v.account, proof: v.proof, note: v.note || null, targets })]);
      toast('已记收款，已进资金账户、已冲账'); refresh(); onClose();
    } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); } };
  return (
    <Modal wide title={`${customerName || ''} · 记一笔 FOB 收款`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" onClick={save}>{busy ? '保存中…' : '保存并冲账'}</button></>}>
      <div className="grid2">
        <div className="stack">
          <div className="field"><label>这笔钱是 <Info>货款按 FOB 单的币种收（一般是人民币）；运费只收西法。两本账分开，货款不会去冲运费，运费也不会去冲货款。</Info></label><div className="seg">{[['goods', '货款'], ['fee', '运费（西法）']].map(([k, l]) => <button type="button" key={k} className={v.what === k ? 'on' : ''} onClick={() => setV({ ...v, what: k, account: '', split: {} })}>{l}</button>)}</div></div>
          <div className="field req"><label>收到哪个账户</label><OptChoice optKey="cash_accounts" title="资金账户" data value={v.account} onChange={(x) => setV({ ...v, account: x, split: {} })} options={accs.map((a) => [a.id, a.name, a.currency])} placeholder="选账户…" err={tried && !v.account} flat={false} style={{ width: 260 }} /></div>
          <div className="grid2"><div className="field req"><label>金额 {cur}</label><MoneyIn className={`in ${tried && !(Number(v.amount) > 0) ? 'err-in' : ''}`} inputMode="numeric" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value.replace(/[^\d.]/g, '') })} /></div>
            <div className="field"><label>日期</label><DatePicker value={v.date} onChange={(x) => setV({ ...v, date: x })} /></div></div>
          <div className={`field req ${tried && !v.proof ? 'err' : ''}`}><label>付款凭证（现金也要拍照）</label><PhotoInput value={v.proof} onChange={(x) => setV({ ...v, proof: x })} /></div>
          <div className="field"><label>备注</label><input className="in" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></div>
        </div>
        <div className="stack">
          <div className="field"><label>冲哪张单</label><div className="seg">{[['auto', '自动 · 最老的先冲'], ['pick', '我来指定']].map(([k, l]) => <button type="button" key={k} className={v.mode === k ? 'on' : ''} onClick={() => setV({ ...v, mode: k })}>{l}</button>)}</div></div>
          {!ps.length ? <div className="banner warn">这个客户没有{v.what === 'goods' ? ` ${cur} 的` : ''} FOB 单</div> : <table className="t" style={{ width: '100%' }}><thead><tr><th style={{ textAlign: 'left' }}>FOB 单</th><th style={{ textAlign: 'right' }}>还欠 {cur}</th><th style={{ textAlign: 'right' }}>这次冲</th></tr></thead>
            <tbody>{plan.map((p) => <tr key={p.id}><td className="mono">{p.fob_no}</td><td style={{ textAlign: 'right' }}>{money(owe(p), cur)}</td>
              <td style={{ textAlign: 'right' }}>{v.mode === 'auto' ? (p.use > 0 ? <b>{money(p.use, cur)}</b> : <span className="muted">—</span>)
                : <input className="in" style={{ width: 120, textAlign: 'right' }} inputMode="numeric" value={v.split[p.id] || ''} onChange={(e) => setV({ ...v, split: { ...v.split, [p.id]: e.target.value.replace(/[^\d.]/g, '') } })} />}</td></tr>)}</tbody></table>}
          {v.mode === 'auto' && left > 0.01 && ps.length > 0 && <div className="banner warn">多出 {money(left, cur)}：记在最新那张单上，当预付</div>}
          {v.mode === 'pick' && Number(v.amount) > 0 && Math.abs(splitSum - Number(v.amount)) >= 0.01 && <div className="banner warn">分到各单的合计 {money(splitSum, cur)}，要等于这笔收款 {money(v.amount, cur)}</div>}
        </div>
      </div>
    </Modal>
  );
}

// 对账单：照 Frank 12-16 的表（交货日 / 已过天数 / 型号 / 数量 / 单号 / 单价 / 货款 / 运费），底下两个余额
export function FobStatement({ customerId }) {
  const { org, role, toast } = useApp();
  const { data } = useData(async () => {
    const [rows, m, pays, [cu]] = await Promise.all([call(role, `select * from app.fob_statement($1,$2)`, [org, customerId]), call(role, `select * from app.fob_money($1) where customer_id = $2`, [org, customerId]),
      // 已付款逐笔（Frank 12-16）：货款 / 运费分开，按日期
      q(`select 'goods' as what, p.on_date, p.amount, f.currency, f.fob_no from app.fob_payments p join app.fob_projects f on f.id = p.project_id where p.voided_at is null and f.customer_id = $1
         union all select 'fee', x.on_date, x.amount, 'XOF', f.fob_no from app.fob_fee_pays x join app.fob_projects f on f.id = x.project_id where f.customer_id = $1 and x.status = 'active'
         order by 2, 1`, [customerId]).catch(() => []),
      q(`select name, code from app.customers where id = $1`, [customerId])]);
    return { rows, m, pays, cu };
  }, [org, role, customerId]);
  const sheet = useRef();
  const copyImg = async () => {
    try {
      const { toBlob } = await import('html-to-image');
      const blob = await toBlob(sheet.current, { pixelRatio: 2, backgroundColor: '#fff' });
      try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); toast('对账单图片已复制，可直接粘贴到 WhatsApp'); }
      catch { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `FOB-${data?.cu?.code || 'releve'}.png`; a.click(); toast('浏览器不允许直接复制，已下载图片'); }
    } catch (e) { toast('生成图片失败：' + e.message, 'err'); }
  };
  if (!data) return <div className="empty">加载中…</div>;
  const curs = [...new Set(data.rows.map((r) => r.currency))]; const cur = curs[0] || data.m.find((x) => x.currency)?.currency || data.pays.find((p) => p.what === 'goods')?.currency || 'CNY';
  const paidOf = new Map(data.m.map((x) => [x.project_id, x]));
  const goods = data.m.reduce((a, x) => a + N(x.goods_due) - N(x.goods_paid), 0), fee = data.m.reduce((a, x) => a + N(x.fee_due) - N(x.fee_paid), 0);
  return (<>
    {curs.length > 1 && <div className="banner warn">这个客户的 FOB 单有 {curs.join(' / ')} 几种币种，下面的货款合计是混在一起的数，按单看更准。</div>}
    <Grid id="fob-stmt" rows={data.rows} maxHeight={420} columns={[
      { key: 'shipped_on', label: 'Date de livraison', w: 120, value: (r) => dDate(r.shipped_on) },
      { key: 'days', label: 'Jours écoulés', w: 100, type: 'number', value: (r) => daysAgo(r.shipped_on), render: (r) => <span className="red-t2">{daysAgo(r.shipped_on)} jours</span> },
      { key: 'model', label: 'MODÈLE', w: 110 },
      { key: 'qty', label: 'QTÉ (PCS)', w: 90, type: 'number', sum: true, value: (r) => N(r.qty) },
      { key: 'tracking', label: 'Numéro de suivi', w: 140, value: (r) => r.source || r.tracking || '' },
      { key: 'fob_no', label: 'FOB', w: 140 },
      { key: 'unit_price', label: cur, w: 80, type: 'number', value: (r) => N(r.unit_price) },
      { key: 'total', label: `TOTAL (${cur})`, w: 120, type: 'number', sum: true, value: (r) => N(r.total), render: (r) => money(r.total, r.currency) },
      { key: 'fee', label: 'Coûts logistiques (XOF)', w: 150, type: 'number', sum: true, value: (r) => N(r.fee), render: (r) => money(r.fee, 'XOF') },
    ]} empty="还没有发过货" />
    <div className="d2-sub c3" style={{ marginTop: 12 }}>
      <div className="d2-m"><span className="k">已付货款 {cur}</span><span className="v"><b>{money([...paidOf.values()].reduce((a, x) => a + N(x.goods_paid), 0), cur)}</b></span></div>
      <div className="d2-m"><span className="k">Solde des marchandises ({cur})</span><span className="v"><b className={goods > 0.5 ? 'num-red' : ''}>{money(goods, cur)}</b></span></div>
      <div className="d2-m"><span className="k">Solde des frais de transport (XOF)</span><span className="v"><b className={fee > 0.5 ? 'num-red' : ''}>{money(fee, 'XOF')}</b></span></div>
    </div>
    <h4 style={{ margin: '14px 0 6px' }}>已付款（逐笔）</h4>
    {data.pays.length ? <div className="tscroll"><table className="t"><thead><tr><th>Date</th><th>付的什么</th><th>FOB</th><th style={{ textAlign: 'right' }}>金额</th></tr></thead>
      <tbody>{data.pays.map((p, i) => <tr key={i}><td>{dDate(p.on_date)}</td><td>{p.what === 'goods' ? 'Marchandises 货款' : 'Transport 运费'}</td><td className="mono small">{p.fob_no}</td><td style={{ textAlign: 'right' }}>{money(p.amount, p.currency)} {p.currency}</td></tr>)}</tbody></table></div>
      : <div className="small muted">还没有收过款</div>}
    <div className="row" style={{ marginTop: 10, justifyContent: 'flex-end' }}><button type="button" className="btn primary" disabled={!data.rows.length && !data.pays.length} onClick={copyImg}>⧉ 复制成图片（发客户）</button></div>
    {createPortal(<div style={{ position: 'fixed', left: -10000, top: 0 }}><div ref={sheet} className="fobst-sheet">
      <div className="row between" style={{ alignItems: 'flex-start' }}><img src="./la9s-logo.png" alt="LA&9S" style={{ width: 150 }} />
        <div style={{ textAlign: 'right' }}><div style={{ fontSize: 20, fontWeight: 800 }}>{data.cu?.name}</div><div className="small muted">{data.cu?.code} · Relevé FOB · {dDate(today())}</div></div></div>
      {data.rows.length > 0 && <table className="t" style={{ marginTop: 14 }}><thead><tr><th>Date de livraison</th><th>Jours</th><th>MODÈLE</th><th style={{ textAlign: 'right' }}>QTÉ</th><th>N° de suivi</th><th style={{ textAlign: 'right' }}>{cur}</th><th style={{ textAlign: 'right' }}>TOTAL ({cur})</th><th style={{ textAlign: 'right' }}>Transport (XOF)</th></tr></thead>
        <tbody>{data.rows.map((r, i) => <tr key={i}><td>{dDate(r.shipped_on)}</td><td>{daysAgo(r.shipped_on)}</td><td>{r.model}</td><td style={{ textAlign: 'right' }}>{qty(r.qty)}</td><td>{r.source || r.tracking || ''}</td><td style={{ textAlign: 'right' }}>{N(r.unit_price)}</td><td style={{ textAlign: 'right' }}>{money(r.total, r.currency)}</td><td style={{ textAlign: 'right' }}>{money(r.fee, 'XOF')}</td></tr>)}</tbody></table>}
      {data.pays.length > 0 && <><div style={{ fontWeight: 700, margin: '12px 0 4px' }}>Paiements reçus</div>
        <table className="t"><tbody>{data.pays.map((p, i) => <tr key={i}><td>{dDate(p.on_date)}</td><td>{p.what === 'goods' ? 'Marchandises' : 'Transport'}</td><td style={{ textAlign: 'right' }}>{money(p.amount, p.currency)} {p.currency}</td></tr>)}</tbody></table></>}
      <div className="row" style={{ gap: 24, marginTop: 14, justifyContent: 'flex-end' }}>
        <div>Solde marchandises : <b style={{ color: goods > 0.5 ? '#c62828' : undefined }}>{money(goods, cur)} {cur}</b></div>
        <div>Solde transport : <b style={{ color: fee > 0.5 ? '#c62828' : undefined }}>{money(fee, 'XOF')} XOF</b></div></div>
    </div></div>, document.body)}
  </>);
}

// 632：物流联系人 + 提货方式 + 提货几步 —— 到货时谁来做都照这个
const STEPS = [['contacted', '① 联系物流公司的人'], ['docs', '② 手续 / 提货单办好'], ['truck', '③ 叫好货车'], ['loaded', '④ 搬上车（付感谢费）'], ['arrived', '⑤ 货到仓库（付货车费）']];
export function FobLogiCard({ f }) {
  const { org, role, toast, refresh } = useApp();
  const { data } = useData(async () => {
    const [[lg], cs] = await Promise.all([q(`select * from app.fob_logi where project_id = $1`, [f.id]), q(`select id, company, name, phone, role, note from app.logi_contacts where org_id = $1 and active order by company, name`, [org])]);
    return { lg: lg || null, cs };
  }, [org, f.id]);
  const [add, setAdd] = useState(false);
  if (!data) return null;
  const can = hasAny(role, ['admin', 'manager', 'wh_manager', 'finance']);
  const lg = data.lg || { steps: {} }; const c = data.cs.find((x) => x.id === lg.contact_id);
  const save = async (patch) => { try { await call(role, `select app.fob_logi_set($1,$2)`, [f.id, JSON.stringify({ contact_id: lg.contact_id || null, pickup_way: lg.pickup_way || null, steps: lg.steps || {}, note: lg.note || null, ...patch })]); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  const n = STEPS.filter(([k]) => lg.steps?.[k]).length;
  return (
    <div className="card card-b" style={{ marginTop: 12 }}>
      <div className="row between"><h3 style={{ margin: 0 }}>物流与提货 <Info>每张单记清楚物流公司对接的是谁、怎么提货，到货后照下面五步做，换谁去办都一样。付出去的物流费、感谢费、货车费在上面「＋ 运费项」里登记。</Info></h3>{n > 0 && <Pill tone={n === STEPS.length ? 'green' : 'amber'}>{n} / {STEPS.length} 步</Pill>}</div>
      <div className="grid2" style={{ marginTop: 10 }}>
        <div className="stack">
          <div className="field"><label>物流联系人</label><div className="row" style={{ gap: 6 }}>
            <OptChoice optKey="logi_contacts" title="物流联系人" data value={lg.contact_id || ''} onChange={(x) => can && save({ contact_id: x || null })} options={data.cs.map((x) => [x.id, `${x.company}${x.name ? ' · ' + x.name : ''}`])} placeholder="选联系人…" flat={false} style={{ width: 260 }} />
            {can && <button type="button" className="btn sm" onClick={() => setAdd(true)}>＋ 新联系人</button>}</div></div>
          {c && <div className="small">{c.company}{c.name ? ` · ${c.name}` : ''}{c.role ? `（${c.role}）` : ''}　{c.phone && <a className="linkbtn" href={`tel:${String(c.phone).replace(/\s/g, '')}`}>{fmtPhone(c.phone)}</a>}{c.phone && <> · <a className="linkbtn" target="_blank" rel="noreferrer" href={`https://wa.me/${String(c.phone).replace(/\D/g, '').replace(/^0/, '2250')}`}>WhatsApp</a></>}{c.note && <div className="muted">{c.note}</div>}</div>}
          <div className="field"><label>提货方式</label><OptChoice optKey="fob_pickup_way" title="FOB 提货方式" value={lg.pickup_way || ''} onChange={(x) => can && save({ pickup_way: x })} /></div>
        </div>
        <div className="stack">{STEPS.map(([k, l]) => <label key={k} className="row" style={{ gap: 8, cursor: can ? 'pointer' : 'default' }}><input type="checkbox" checked={!!lg.steps?.[k]} disabled={!can} onChange={(e) => save({ steps: { ...(lg.steps || {}), [k]: e.target.checked ? today() : null } })} /><span>{l}</span>{lg.steps?.[k] && <span className="muted small">{lg.steps[k]}</span>}</label>)}</div>
      </div>
      {add && <ContactModal onClose={() => setAdd(false)} onSaved={(id) => { setAdd(false); save({ contact_id: id }); }} />}
    </div>
  );
}
function ContactModal({ onClose, onSaved }) {
  const { org, role, toast } = useApp(); const [v, setV] = useState({ company: '', name: '', phone: '', role: '', note: '' });
  const save = async () => { try { const r = await call(role, `select app.logi_contact_save($1,$2) as id`, [org, JSON.stringify(v)]); toast('已保存'); onSaved(r[0].id); } catch (e) { toast(friendlyError(e), 'err'); } };
  return <Modal title="新物流联系人" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!v.company.trim()} onClick={save}>保存</button></>}>
    <div className="stack">{[['company', '物流公司', true], ['name', '联系人'], ['phone', '电话'], ['role', '他管什么（提货 / 清关 / 司机…）'], ['note', '备注']].map(([k, l, req]) => <div key={k} className={`field ${req ? 'req' : ''}`}><label>{l}</label><input className="in" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></div>)}</div>
  </Modal>;
}

// 633：客户的固定送货员 + 备选，点了直接打电话 / WhatsApp
export function CourierBlock({ customerId }) {
  const { role, toast, refresh } = useApp();
  const { data } = useData(() => q(`select id, name, phone, is_default, note from app.customer_couriers where customer_id = $1 and active order by is_default desc, created_at`, [customerId]).catch(() => []), [customerId]);
  const [v, setV] = useState(null);
  const save = async (p) => { try { await call(role, `select app.courier_save($1,$2)`, [customerId, JSON.stringify(p)]); toast('已保存'); setV(null); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <div className="card card-b" style={{ marginTop: 12 }}>
      <div className="row between"><h3 style={{ margin: 0 }}>送货员 <Info>这个客户固定用哪个送货员，再留一两个备选。出库时照这里联系。</Info></h3><button type="button" className="btn sm" onClick={() => setV({ name: '', phone: '', note: '', is_default: !(data || []).length })}>＋ 加送货员</button></div>
      {!(data || []).length ? <div className="muted small" style={{ marginTop: 6 }}>还没登记</div> : <div className="stack" style={{ marginTop: 8, gap: 6 }}>{data.map((c) => <div key={c.id} className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Pill tone={c.is_default ? 'green' : 'gray'}>{c.is_default ? '固定' : '备选'}</Pill><b>{c.name}</b>
        {c.phone && <a className="linkbtn" href={`tel:${String(c.phone).replace(/\s/g, '')}`}>{fmtPhone(c.phone)}</a>}
        {c.phone && <a className="linkbtn" target="_blank" rel="noreferrer" href={`https://wa.me/${String(c.phone).replace(/\D/g, '').replace(/^0/, '2250')}`}>WhatsApp</a>}
        {c.note && <span className="muted small">{c.note}</span>}<span className="grow" />
        {!c.is_default && <button type="button" className="linkbtn" onClick={() => save({ ...c, is_default: true })}>设为固定</button>}
        <button type="button" className="linkbtn" onClick={() => setV(c)}>改</button>
      </div>)}</div>}
      {v && <Modal title={v.id ? '改送货员' : '加送货员'} onClose={() => setV(null)} footer={<><button type="button" className="btn" onClick={() => setV(null)}>取消</button><button type="button" className="btn primary" disabled={!v.name.trim()} onClick={() => save(v)}>保存</button></>}>
        <div className="stack">{[['name', '名字', true], ['phone', '电话'], ['note', '备注（车型 / 常跑哪里）']].map(([k, l, req]) => <div key={k} className={`field ${req ? 'req' : ''}`}><label>{l}</label><input className="in" value={v[k] || ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></div>)}
          <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={!!v.is_default} onChange={(e) => setV({ ...v, is_default: e.target.checked })} />固定送货员（其余算备选）</label>
          {v.id && <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={v.active === false} onChange={(e) => setV({ ...v, active: !e.target.checked })} />不再用他</label>}</div>
      </Modal>}
    </div>
  );
}

// 629：收款页选了 FOB 客户 → 一条提示 + 「记 FOB 收款」（同一个入口记账，系统按 FOB 的两本账去冲）
export function FobReceiptHint({ customerId, customerName }) {
  const { org, role } = useApp(); const [open, setOpen] = useState(false);
  const { data } = useData(() => (customerId && canMoney(role) ? q(`select count(*)::int as n from app.fob_projects where org_id = $1 and customer_id = $2 and status <> 'cancelled'`, [org, customerId]).catch(() => [{ n: 0 }]) : Promise.resolve([{ n: 0 }])), [org, customerId, role]);
  if (!data?.[0]?.n) return null;
  return (<div className="banner" style={{ margin: '10px 14px', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
    <span><b>{customerName} 有 {data[0].n} 张 FOB 单</b>：FOB 的钱分两本账（货款 / 运费），在这里记。</span><span className="grow" />
    <button type="button" className="btn primary" onClick={() => setOpen(true)}>记 FOB 收款</button>
    {open && <FobReceiptModal customerId={customerId} customerName={customerName} onClose={() => setOpen(false)} />}
  </div>);
}
