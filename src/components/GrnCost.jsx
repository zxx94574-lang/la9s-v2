// 594（12-09）→ 647（12-21 Frank）：入库单「确认成本」
//   · 上面先看这批付了多少：国际物流费 / 本地物流费（车 + 搬运），总共多少、每片均摊多少（系统算，只当参考）
//   · 「每片总物流成本」中方手填、必填（例：算出来 100 + 20，定 150 或 200 都行）；和实付对不上的写一句为什么（留痕）
//   · FOB 的片不摊运费（是替客户垫的，记在 FOB 项目的运费账上）
//   · 确认以后这张入库单每个型号各记一批成本（物料档案「采购批次」里看得到），汇率锁在这批上
import React, { useEffect, useMemo, useState } from 'react';
import { call, q } from '../db/client.js';
import { useApp, useData, Modal, Info, Pill } from './ui.jsx';
import { MoveLink } from './PostRules.jsx';
import { money, friendlyError } from '../lib/format.js';

const N = (v) => Number(v || 0);
const n0 = (v) => Math.round(N(v)).toLocaleString('en-US');
const digits = (s) => String(s ?? '').replace(/[^\d.]/g, '');
const KIND = { intl: '国际物流费', local: '本地物流费（车）', handling: '搬运 / 帮忙费' };

export function GrnCostModal({ grn, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const { data } = useData(async () => {
    const [lines, [c], [r], [ac], [g]] = await Promise.all([
      call(role, `select * from app.grn_cost_lines($1)`, [grn.id]),
      q(`select detail from app.po_receipt_costs where receipt_id = $1`, [grn.id]).catch(() => [undefined]),
      call(role, `select app.usd_xof_at($1, current_date) as r`, [org]),
      call(role, `select app.arrival_cost($1) as a`, [grn.id]).catch(() => [{}]),
      q(`select lines from app.po_receipts where id = $1`, [grn.id]).catch(() => [{}])]);
    const old = await q(`select product_id, unit_price, freight_xof, pay_rate from app.product_batches where receipt_id = $1`, [grn.id]).catch(() => []);
    const split = Object.fromEntries((g?.lines || []).map((x) => [x.line_id, { loc: N(x.local_qty), fob: N(x.fob_qty) }]));
    return { lines: lines.filter((l) => N(l.qty) > 0), cost: c?.detail || null, rate: r?.r, old, arr: ac?.a || null, split };
  }, [grn.id]);
  const [rate, setRate] = useState(''); const [per, setPer] = useState(''); const [why, setWhy] = useState('');
  const [ov, setOv] = useState({}); const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!data) return;
    setRate(String(data.cost?.rate ?? data.old[0]?.pay_rate ?? data.rate ?? ''));
    if (data.cost?.per_piece != null) setPer(String(+N(data.cost.per_piece)));
    if (data.cost?.why) setWhy(data.cost.why);
    if (data.old.length) setOv(Object.fromEntries(data.lines.map((l) => { const b = data.old.find((x) => x.product_id === l.product_id); return [l.line_id, b ? { price: String(+N(b.unit_price)) } : {}]; })));
  }, [data]);
  const lines = useMemo(() => data?.lines || [], [data]);
  const a = data?.arr;
  const ref = a ? N(a.per_intl) + N(a.per_local) : null;
  const rows = useMemo(() => lines.map((l) => {
    const o = ov[l.line_id] || {}; const price = o.price != null && o.price !== '' ? N(o.price) : l.unit_price == null ? null : N(l.unit_price);
    const sp = data?.split?.[l.line_id] || { loc: N(l.qty), fob: 0 }; const share = N(l.qty) ? sp.loc / N(l.qty) : 1;
    const fr = per === '' ? null : N(per) * share;
    const base = price == null ? null : l.currency === 'XOF' ? price : price * N(rate);
    return { ...l, price, fr, fob: sp.fob, landed: base == null || fr == null ? null : base + fr };
  }), [lines, ov, per, rate, data]);
  const pcs = lines.reduce((x, l) => x + N(l.qty), 0);
  const sumCost = rows.reduce((x, r) => x + N(r.landed) * N(r.qty), 0);
  const noPrice = rows.filter((r) => r.price == null).length; const noProd = rows.filter((r) => !r.product_id).length;
  const gap = ref != null && per !== '' ? N(per) - ref : 0;
  const needWhy = ref != null && per !== '' && Math.abs(gap) >= Math.max(5, ref * 0.05);
  const set = (id, v) => setOv((s) => ({ ...s, [id]: { price: digits(v) } }));
  const go = async () => {
    setBusy(true);
    try {
      const p = { rate: N(rate), per_piece: N(per), why: why.trim(), lines: rows.map((r) => ({ line_id: r.line_id, unit_price: r.price })) };
      const [{ r }] = await call(role, `select app.grn_set_cost2($1,$2) as r`, [grn.id, JSON.stringify(p)]);
      toast(`成本记好了：${n0(r.pcs)} 片，每片物流 ${money(per)}，采购成本合计 ${money(r.cost_xof)}`); refresh(); onClose();
    } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  const miss = [!(N(rate) > 0) && '汇率', per === '' && '每片总物流成本', noPrice > 0 && '进价', needWhy && !why.trim() && '为什么和实付不一样'].filter(Boolean);
  return (
    <Modal wide title={`确认成本 · ${grn.grn_no}`} onClose={onClose} footer={<>{miss.length > 0 && <span className="why">还差：{miss.join('、')}</span>}
      <span className="small muted">{n0(pcs)} 片 · 采购成本合计 <b>{money(Math.round(sumCost))}</b></span><span className="grow" />
      <button type="button" className="btn" onClick={onClose}>取消</button>
      <button type="button" className="btn primary" disabled={busy || miss.length > 0 || !rows.length} onClick={go}>{data?.cost ? '改成这个成本' : '确认，这就是这批的成本'}</button></>}>
      {!data ? <div className="muted small">读取中…</div> : <div className="stack">
        {a ? <div className="card card-b">
          <div className="row between"><b>这批付的运费 <span className="small muted">（到货单 {a.arrival_no}{N(a.lots) > 1 ? `，一车 ${a.lots} 批，整车的按片数分` : ''}）</span></b>
            {N(a.fob_pcs) > 0 && <Pill tone="amber">其中 FOB {n0(a.fob_pcs)} 片的运费记到客户账上，不进成本</Pill>}</div>
          <table className="t" style={{ marginTop: 6 }}><thead><tr><th /><th style={{ textAlign: 'right' }}>总共付了</th><th style={{ textAlign: 'right' }}>每片均摊</th></tr></thead>
            <tbody>
              <tr><td>国际物流费</td><td style={{ textAlign: 'right' }}>{money(a.intl)}</td><td style={{ textAlign: 'right' }}>{N(a.per_intl).toLocaleString('en-US')}</td></tr>
              <tr><td>本地物流费（车 + 搬运）</td><td style={{ textAlign: 'right' }}>{money(N(a.local) + N(a.handling))}</td><td style={{ textAlign: 'right' }}>{N(a.per_local).toLocaleString('en-US')}</td></tr>
              <tr><td><b>合计（参考）</b></td><td style={{ textAlign: 'right' }}><b>{money(N(a.intl) + N(a.local) + N(a.handling))}</b></td><td style={{ textAlign: 'right' }}><b>{Math.round(ref * 10) / 10}</b> / 片 · {n0(a.pcs)} 片</td></tr>
            </tbody></table>
          {(a.fees || []).length > 0 && <details style={{ marginTop: 4 }}><summary className="small muted">每一笔（{a.fees.length}）</summary>
            {a.fees.map((f, i) => <div key={i} className="row small" style={{ gap: 8 }}><span>{KIND[f.kind]}{f.whole ? '（整车）' : ''}</span><span>{money(f.amount, f.currency)} {f.currency}</span><span className="muted">{f.payee || ''}</span><MoveLink id={f.move_id} /></div>)}</details>}
        </div> : <div className="hint">这张入库单不是从「到货」走的（老单），系统没有运费明细 —— 每片物流成本照你知道的填。</div>}
        <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="field req" style={{ width: 160 }}><label>汇率（1 美元 = ? 西法）<Info>收这批货这个月的汇率。确认以后就锁在这批上，以后汇率变了也不重算。</Info></label><input inputMode="decimal" className="in" value={rate} onChange={(e) => setRate(digits(e.target.value))} /></div>
          <div className="field req" style={{ width: 220 }}><label>每片总物流成本（西法）<Info>你自己定（必填）。系统算的均摊只当参考 —— 例：算出来国际 100 + 本地 20，你可以定 150 或 200，多留的给以后的损耗、汇率留余地。FOB 的片不算。</Info></label>
            <input inputMode="decimal" className={`in ${per === '' ? 'err' : ''}`} value={per} onChange={(e) => setPer(digits(e.target.value))} placeholder={ref != null ? `参考 ${Math.round(ref)}` : '例 150'} /></div>
          {ref != null && per !== '' && <span className="small" style={{ paddingBottom: 8 }}>{gap > 0 ? <Pill tone="amber">比实付多留 {n0(gap)} / 片</Pill> : gap < 0 ? <Pill tone="red">比实付少 {n0(-gap)} / 片</Pill> : <Pill tone="green">= 实付</Pill>}</span>}
        </div>
        {needWhy && <div className="field req"><label>为什么和实付不一样（留痕）</label><input className="in" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="例：多留一点给破损和下次涨运费" /></div>}
        {noProd > 0 && <div className="banner warn">{noProd} 行还没对上系统编码，这些行不记成本。</div>}
        <div className="tscroll" style={{ maxHeight: 380 }}><table className="t">
          <thead><tr><th>型号</th><th>编码</th><th style={{ textAlign: 'right' }}>片数</th><th style={{ textAlign: 'right' }}>进价</th><th style={{ textAlign: 'right' }}>物流 / 片</th><th style={{ textAlign: 'right' }}>到岸 / 片</th><th style={{ textAlign: 'right' }}>小计</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.line_id}>
            <td>{r.model}{r.fob > 0 && <Pill tone="amber">FOB {n0(r.fob)}</Pill>}</td><td className="mono muted">{r.code || '—'}</td><td style={{ textAlign: 'right' }}>{n0(r.qty)}</td>
            <td style={{ textAlign: 'right' }}><span className="muted small">{r.currency === 'USD' ? '$' : r.currency === 'CNY' ? '¥' : ''}</span>
              <input inputMode="decimal" style={{ width: 90, textAlign: 'right' }} className={r.price == null ? 'err' : ''} value={ov[r.line_id]?.price ?? (r.unit_price == null ? '' : String(+N(r.unit_price)))} onChange={(e) => set(r.line_id, e.target.value)} />
              {r.price > 1000 && r.currency === 'USD' && <Pill tone="red">太高？</Pill>}</td>
            <td style={{ textAlign: 'right' }}>{r.fr == null ? '—' : n0(r.fr)}</td>
            <td style={{ textAlign: 'right' }}><b>{r.landed == null ? '—' : money(Math.round(r.landed))}</b></td>
            <td style={{ textAlign: 'right' }}>{r.landed == null ? '—' : money(Math.round(r.landed * N(r.qty)))}</td></tr>)}</tbody></table></div>
        <div className="small muted">进价默认是采购单上的单价，能改。物流 / 片 = 你填的数（FOB 的片是 0）。</div>
      </div>}
    </Modal>);
}
