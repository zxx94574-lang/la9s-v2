// 647（Frank 12-21）：FOB 和本地分开记 —— 订单页只放本地的单，FOB 页只放 FOB 的。
//   · FOB 货还没到、客户急要，拿本地库存先顶 = 一张「调拨」：LA / 9S → FOB 仓，挂在这个 FOB 项目上（不混在本地出库单里）
//   · FOB 的货到了（走「到货」入库）系统先自动还回本地；也能手动还
//   · 金蝶那边每次借 / 还要录一张调拨单，录了点「金蝶录了」
// FobOpeningDeals：金蝶导进来的人民币期初欠款（FOB 的单）放在 FOB 页
import React, { useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Modal, Info, Pill, Choice } from './ui.jsx';
import { DealLink } from './Archives.jsx';
import { hasAny } from '../lib/domain.js';
import { qty, dt, money, friendlyError } from '../lib/format.js';

const N = (v) => Number(v || 0);

export function FobLoansCard({ f }) {
  const { role, toast, refresh, tick } = useApp();
  const { data } = useData(() => q(`select l.id, l.qty, l.returned, l.note, l.kd_done, l.created_at, w.code as wh, coalesce(p.model, '?') as model, p.code,
      (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'qty', r.qty, 'auto', r.auto, 'kd_done', r.kd_done, 'at', r.created_at, 'note', r.note) order by r.created_at), '[]') from app.fob_loan_returns r where r.loan_id = l.id) as rets
    from app.fob_loans l join app.warehouses w on w.id = l.warehouse_id left join app.products p on p.id = l.product_id where l.project_id = $1 order by l.created_at`, [f.id]).catch(() => []), [f.id, tick]);
  const [m, setM] = useState(null);
  const rows = data || [];
  const admin = role === 'admin'; const fin = hasAny(role, ['admin', 'finance']);
  const open = rows.filter((l) => N(l.returned) < N(l.qty));
  const canBorrow = admin && !['shipped', 'closed', 'cancelled'].includes(f.status);
  if (!rows.length && !canBorrow) return null;
  const kd = async (loan, ret) => { try { await call(role, `select app.fob_loan_kd($1,$2)`, [loan, ret || null]); toast('记下了：金蝶调拨单录了'); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <section className="card card-b" style={{ marginTop: 12 }}>
      <div className="row between"><h3 style={{ margin: 0 }}>借本地的货 <Info>FOB 货没到、客户急要，从 LA / 9S 仓先拿 = 一张调拨（本地仓 → FOB 仓），挂在这张 FOB 单上，不混在本地订单里。FOB 货到了（走「到货」入库）系统先自动还回本地。金蝶要录调拨单，录了点「金蝶录了」。</Info>
        {open.length > 0 && <Pill tone="amber">还欠本地 {qty(open.reduce((a, l) => a + N(l.qty) - N(l.returned), 0))} 片</Pill>}</h3>
        {canBorrow && <button type="button" className="btn sm" onClick={() => setM({ t: 'borrow' })}>＋ 从本地先拿</button>}</div>
      {rows.length ? <table className="t" style={{ marginTop: 6 }}><thead><tr><th>型号</th><th>从哪借</th><th style={{ textAlign: 'right' }}>借了</th><th style={{ textAlign: 'right' }}>还了</th><th>金蝶调拨</th><th /></tr></thead>
        <tbody>{rows.map((l) => <tr key={l.id}>
          <td>{l.model}<div className="small muted">{dt(l.created_at)} · {l.note}</div></td><td>{l.wh}</td><td style={{ textAlign: 'right' }}>{qty(l.qty)}</td>
          <td style={{ textAlign: 'right' }}>{qty(l.returned)}{(l.rets || []).map((r) => <div key={r.id} className="small muted">{r.auto ? '到货自动还' : '手动还'} {qty(r.qty)}{fin && !r.kd_done && <button type="button" className="linkbtn small" onClick={() => kd(null, r.id)}> 金蝶录了</button>}</div>)}</td>
          <td>{l.kd_done ? <Pill tone="green">借的录了</Pill> : fin ? <button type="button" className="btn sm" onClick={() => kd(l.id)}>借的金蝶录了</button> : <Pill tone="amber">待录</Pill>}</td>
          <td>{admin && N(l.returned) < N(l.qty) && <button type="button" className="btn sm" onClick={() => setM({ t: 'ret', l })}>还</button>}</td></tr>)}</tbody></table>
        : <div className="small muted" style={{ marginTop: 6 }}>没借过本地的货</div>}
      {m?.t === 'borrow' && <BorrowModal f={f} onClose={() => setM(null)} />}
      {m?.t === 'ret' && <ReturnModal l={m.l} onClose={() => setM(null)} />}
    </section>);
}

function BorrowModal({ f, onClose }) {
  const { role, toast, refresh } = useApp();
  const { data } = useData(() => q(`select l.product_id, coalesce(p.model, l.model) as model, p.code,
      (select jsonb_object_agg(w.code, s.qty_on_hand - s.qty_reserved) from app.stock_items s join app.warehouses w on w.id = s.warehouse_id where s.product_id = l.product_id and w.kind = 'local') as stock
    from app.fob_lines l left join app.products p on p.id = l.product_id where l.project_id = $1 and l.product_id is not null`, [f.id]).catch(() => []), [f.id]);
  const [x, setX] = useState({ product_id: '', warehouse: 'LA', qty: '', note: '' }); const [busy, setBusy] = useState(false);
  const p = (data || []).find((r) => r.product_id === x.product_id);
  const can = N(p?.stock?.[x.warehouse]);
  const go = async () => {
    setBusy(true);
    try { await call(role, `select app.fob_borrow($1,$2)`, [f.id, JSON.stringify({ ...x, qty: N(x.qty) })]); toast(`调拨好了：${x.warehouse} 仓 ${x.qty} 片 → FOB 仓，挂在 ${f.fob_no}`); refresh(); onClose(); }
    catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  return (
    <Modal title={`从本地先拿 · ${f.fob_no}`} risk="yellow" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={busy || !x.product_id || !(N(x.qty) > 0) || N(x.qty) > can || !x.note.trim()} onClick={go}>调拨到 FOB 仓</button></>}>
      <div className="stack">
        <div className="field req"><label>哪个型号（这张 FOB 单上的）</label><Choice value={x.product_id} onChange={(v) => setX({ ...x, product_id: v })} options={(data || []).map((r) => [r.product_id, `${r.model}${r.code ? ` · ${r.code}` : ''}`])} /></div>
        <div className="grid2">
          <div className="field req"><label>从哪个仓</label><Choice flat value={x.warehouse} onChange={(v) => setX({ ...x, warehouse: v })} options={[['LA', `LA 仓${p ? `（能动 ${qty(p.stock?.LA)}）` : ''}`], ['9S', `9S 仓${p ? `（能动 ${qty(p.stock?.['9S'])}）` : ''}`]]} /></div>
          <div className="field req"><label>拿几片</label><input className={`in ${N(x.qty) > can ? 'err' : ''}`} inputMode="numeric" value={x.qty} onChange={(e) => setX({ ...x, qty: e.target.value.replace(/\D/g, '') })} /></div></div>
        <div className="field req"><label>为什么（留痕）</label><input className="in" value={x.note} onChange={(e) => setX({ ...x, note: e.target.value })} placeholder="例：客户急要，FOB 货还在海上" /></div>
        <div className="hint">本地仓少这么多（库位上的先按片数少的扣），FOB 仓多这么多；FOB 的货到了系统自动先还回来。金蝶要录一张调拨单。</div>
      </div>
    </Modal>);
}

function ReturnModal({ l, onClose }) {
  const { role, toast, refresh } = useApp();
  const left = N(l.qty) - N(l.returned);
  const [n, setN] = useState(String(left)); const [note, setNote] = useState('');
  const go = async () => { try { await call(role, `select app.fob_loan_return($1,$2,$3)`, [l.id, N(n), note]); toast(`还了 ${n} 片回 ${l.wh} 仓`); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title={`还回本地 · ${l.model}`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!(N(n) > 0) || N(n) > left} onClick={go}>还回 {l.wh} 仓</button></>}>
      <div className="stack"><div className="field req"><label>还几片（最多 {qty(left)}）</label><input className="in" inputMode="numeric" value={n} onChange={(e) => setN(e.target.value.replace(/\D/g, ''))} /></div>
        <div className="field"><label>说明</label><input className="in" value={note} onChange={(e) => setNote(e.target.value)} /></div></div>
    </Modal>);
}

// 金蝶导进来的人民币期初欠款 = FOB 的单：放 FOB 页（订单页不放）
export function FobOpeningDeals() {
  const { org, role, tick } = useApp();
  const show = hasAny(role, ['admin', 'finance', 'manager']);
  const { data } = useData(() => (show ? q(`select d.id, d.biz_no, d.currency, c.name as customer, t.due from app.deals d join app.customers c on c.id = d.customer_id left join app.v_deal_due t on t.deal_id = d.id
    where d.org_id = $1 and d.biz_line = 'fob' and d.status <> 'cancelled' order by t.due desc nulls last`, [org]).catch(() => []) : Promise.resolve([])), [org, tick, show]);
  const rows = (data || []).filter((d) => N(d.due) > 0);
  const [open, setOpen] = useState(false);
  if (!rows.length) return null;
  return (
    <section className="card card-b" style={{ marginBottom: 12 }}>
      <div className="row between" style={{ cursor: 'pointer' }} onClick={() => setOpen(!open)}><b>金蝶期初 FOB 欠款 <span className="small muted">{rows.length} 张 · {money(rows.reduce((a, d) => a + N(d.due), 0), 'CNY')} CNY</span> <Info>金蝶导进来的人民币订单欠款都是 FOB 的单，放在这里，不放订单页。收款照旧在「收款与冲账」记。</Info></b><span className="muted">{open ? '收起' : '展开'} ›</span></div>
      {open && <table className="t" style={{ marginTop: 6 }}><thead><tr><th>单号</th><th>客户</th><th style={{ textAlign: 'right' }}>还欠</th></tr></thead>
        <tbody>{rows.map((d) => <tr key={d.id}><td><DealLink id={d.id} no={d.biz_no} /></td><td>{d.customer}</td><td style={{ textAlign: 'right' }}>{money(d.due, d.currency)} {d.currency}</td></tr>)}</tbody></table>}
    </section>);
}
