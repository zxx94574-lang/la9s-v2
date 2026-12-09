// 594（12-09 Frank）：入库单「确认成本」—— 货收进来以后，中方填这次的汇率和运费，系统按片数平摊到每一片；
// 可以逐行改、也可以统一填一个固定的每片运费。确认以后这张入库单每个型号各记一批成本（物料档案「采购批次」里看得到）。
import React, { useEffect, useMemo, useState } from 'react';
import { call, q } from '../db/client.js';
import { useApp, useData, Modal, Info, Pill, Choice } from './ui.jsx';
import { money, friendlyError } from '../lib/format.js';

const N = (v) => Number(v || 0);
const n0 = (v) => Math.round(N(v)).toLocaleString('en-US');
const digits = (s) => String(s ?? '').replace(/[^\d.]/g, '');

export function GrnCostModal({ grn, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const { data } = useData(async () => {
    const [lines, [c], [r]] = await Promise.all([
      call(role, `select * from app.grn_cost_lines($1)`, [grn.id]),
      q(`select detail from app.po_receipt_costs where receipt_id = $1`, [grn.id]).catch(() => [undefined]),
      call(role, `select app.usd_xof_at($1, current_date) as r`, [org])]);
    const old = await q(`select product_id, unit_price, freight_xof, pay_rate from app.product_batches where receipt_id = $1`, [grn.id]).catch(() => []);
    return { lines: lines.filter((l) => N(l.qty) > 0), cost: c?.detail || null, rate: r?.r, old };
  }, [grn.id]);
  const [rate, setRate] = useState(''); const [mode, setMode] = useState('total'); const [tot, setTot] = useState(''); const [cur, setCur] = useState('USD'); const [per, setPer] = useState('');
  const [ov, setOv] = useState({}); const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!data) return;
    setRate(String(data.cost?.rate ?? data.old[0]?.pay_rate ?? data.rate ?? ''));
    if (data.cost?.freight_total != null) { setTot(String(data.cost.freight_total)); setCur(data.cost.freight_cur || 'USD'); }
    if (data.old.length) setOv(Object.fromEntries(data.lines.map((l) => { const b = data.old.find((x) => x.product_id === l.product_id); return [l.line_id, b ? { price: String(+N(b.unit_price)), fr: String(+N(b.freight_xof)) } : {}]; })));
  }, [data]);
  const lines = useMemo(() => data?.lines || [], [data]);
  const pcs = lines.reduce((a, l) => a + N(l.qty), 0);
  const totXof = mode === 'total' ? (cur === 'USD' ? N(tot) * N(rate) : N(tot)) : N(per) * pcs;
  const auto = mode === 'total' ? (pcs ? Math.round(totXof / pcs) : 0) : Math.round(N(per));
  const rows = useMemo(() => lines.map((l) => {
    const o = ov[l.line_id] || {}; const price = o.price != null && o.price !== '' ? N(o.price) : l.unit_price == null ? null : N(l.unit_price);
    const fr = o.fr != null && o.fr !== '' ? N(o.fr) : auto;
    const base = price == null ? null : l.currency === 'XOF' ? price : price * N(rate);
    return { ...l, price, fr, frManual: o.fr != null && o.fr !== '' && N(o.fr) !== auto, landed: base == null ? null : base + fr };
  }), [lines, ov, auto, rate]);
  const sumFr = rows.reduce((a, r) => a + r.fr * N(r.qty), 0); const sumCost = rows.reduce((a, r) => a + N(r.landed) * N(r.qty), 0);
  const noPrice = rows.filter((r) => r.price == null).length; const noProd = rows.filter((r) => !r.product_id).length;
  const set = (id, k, v) => setOv((s) => ({ ...s, [id]: { ...s[id], [k]: digits(v) } }));
  const go = async () => {
    setBusy(true);
    try {
      const p = { rate: N(rate), freight_total: mode === 'total' ? N(tot) : Math.round(N(per) * pcs), freight_cur: mode === 'total' ? cur : 'XOF',
        lines: rows.map((r) => ({ line_id: r.line_id, unit_price: r.price, freight_xof: r.fr })) };
      const [{ r }] = await call(role, `select app.grn_set_cost($1,$2) as r`, [grn.id, JSON.stringify(p)]);
      toast(`成本记好了：${n0(r.pcs)} 片，运费 ${money(r.freight_xof)}，采购成本合计 ${money(r.cost_xof)}`); refresh(); onClose();
    } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  return (
    <Modal wide title={`确认成本 · ${grn.grn_no}`} onClose={onClose} footer={<>
      <span className="small muted">{n0(pcs)} 片 · 运费 {money(Math.round(sumFr))} · 采购成本合计 <b>{money(Math.round(sumCost))}</b></span><span className="grow" />
      <button type="button" className="btn" onClick={onClose}>取消</button>
      <button type="button" className="btn primary" disabled={busy || !(N(rate) > 0) || noPrice > 0 || !rows.length} title={noPrice ? '有的行没有进价，先填上' : ''} onClick={go}>{data?.cost ? '改成这个成本' : '确认，这就是这批的成本'}</button></>}>
      {!data ? <div className="muted small">读取中…</div> : <div className="stack">
        <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="field req" style={{ width: 150 }}><label>汇率（1 美元 = ? 西法）<Info>收这批货这个月的汇率。确认以后就锁在这批上，以后汇率变了也不重算。</Info></label><input inputMode="decimal" value={rate} onChange={(e) => setRate(digits(e.target.value))} /></div>
          <div className="field" style={{ width: 200 }}><label>运费怎么算</label><Choice flat value={mode} onChange={setMode} options={[['total', '填总运费，平摊'], ['per', '每片固定']]} /></div>
          {mode === 'total' ? <>
            <div className="field" style={{ width: 150 }}><label>这次总运费</label><input inputMode="decimal" value={tot} onChange={(e) => setTot(digits(e.target.value))} placeholder="0" /></div>
            <div className="field" style={{ width: 130 }}><label>币种</label><Choice flat value={cur} onChange={setCur} options={[['USD', '美元'], ['XOF', '西法']]} /></div>
            <span className="small muted" style={{ paddingBottom: 8 }}>÷ {n0(pcs)} 片 = 每片 <b>{money(auto)}</b></span></>
            : <div className="field" style={{ width: 170 }}><label>每片运费（西法）</label><input inputMode="decimal" value={per} onChange={(e) => setPer(digits(e.target.value))} placeholder="0" /></div>}
        </div>
        {noProd > 0 && <div className="banner warn">{noProd} 行还没对上系统编码，这些行不记成本。</div>}
        <div className="tscroll" style={{ maxHeight: 420 }}><table className="t">
          <thead><tr><th>型号</th><th>编码</th><th style={{ textAlign: 'right' }}>片数</th><th style={{ textAlign: 'right' }}>进价</th><th style={{ textAlign: 'right' }}>每片运费（西法）</th><th style={{ textAlign: 'right' }}>到岸 / 片</th><th style={{ textAlign: 'right' }}>小计</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.line_id}>
            <td>{r.model}</td><td className="mono muted">{r.code || '—'}</td><td style={{ textAlign: 'right' }}>{n0(r.qty)}</td>
            <td style={{ textAlign: 'right' }}><span className="muted small">{r.currency === 'USD' ? '$' : r.currency === 'CNY' ? '¥' : ''}</span>
              <input inputMode="decimal" style={{ width: 90, textAlign: 'right' }} className={r.price == null ? 'err' : ''} value={ov[r.line_id]?.price ?? (r.unit_price == null ? '' : String(+N(r.unit_price)))} onChange={(e) => set(r.line_id, 'price', e.target.value)} />
              {r.price > 1000 && r.currency === 'USD' && <Pill tone="red">太高？</Pill>}</td>
            <td style={{ textAlign: 'right' }}><input inputMode="decimal" style={{ width: 90, textAlign: 'right' }} value={ov[r.line_id]?.fr ?? ''} placeholder={String(auto)} onChange={(e) => set(r.line_id, 'fr', e.target.value)} />{r.frManual && <Pill tone="amber">手改</Pill>}</td>
            <td style={{ textAlign: 'right' }}><b>{r.landed == null ? '—' : money(Math.round(r.landed))}</b></td>
            <td style={{ textAlign: 'right' }}>{r.landed == null ? '—' : money(Math.round(r.landed * N(r.qty)))}</td></tr>)}</tbody></table></div>
        <div className="small muted">每片运费空着 = 用上面平摊出来的数；填了就按你填的（标「手改」）。进价默认是采购单上的单价。</div>
      </div>}
    </Modal>);
}
