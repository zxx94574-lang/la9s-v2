// 647（Frank 12-21）：标准箱单 —— 以后一律在系统里录（不再传 Excel 附件），防录错：
//   · 型号只能从这张采购单的行里挑（不手打）；箱号 + 型号不能重复；每个型号合计不能超过采购单还没到的数（超了直接拦）
//   · 可以「从第几箱到第几箱都是 X 型号每箱 N 片」一次加一串；也能从 Excel 复制几列粘进来（箱号 / 编码或型号 / 片数 / 重量）
// ArrivalSheetModal：到货单的箱单 —— 每批每箱装了什么、属于谁（本地备货能卖 / FOB 哪个客户不能卖）、放哪；一键复制发给仓管、打印
import React, { useMemo, useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Modal, Info, Pill, Choice } from './ui.jsx';
import { friendlyError, qty, dDate } from '../lib/format.js';

const N = (v) => Number(v || 0);
const up = (s) => String(s || '').trim().toUpperCase().replace(/\s+/g, '');

export function BoxEntryModal({ po, onClose, onDone }) {
  const { role, toast } = useApp();
  const { data } = useData(async () => {
    const [lines, boxes] = await Promise.all([
      q(`select l.id, coalesce(p.model, l.descr, l.model) as model, p.code, l.qty, l.qty_received, l.closed_qty from app.po_lines l left join app.products p on p.id = l.product_id where l.po_id = $1 order by l.qty desc`, [po.id]),
      q(`select box_no, po_line_id as line_id, qty, weight_kg as weight, status from app.po_boxes where po_id = $1 order by box_no`, [po.id])]);
    return { lines, boxes };
  }, [po.id]);
  const [rows, setRows] = useState(null);
  const [bulk, setBulk] = useState({ a: '', b: '', line: '', qty: '', weight: '' });
  const [paste, setPaste] = useState(''); const [busy, setBusy] = useState(false);
  const lines = useMemo(() => data?.lines || [], [data]);
  const done = useMemo(() => (data?.boxes || []).filter((b) => b.status !== 'transit'), [data]);
  const cur = rows ?? (data ? data.boxes.filter((b) => b.status === 'transit').map((b) => ({ box_no: String(b.box_no), line_id: b.line_id, qty: String(b.qty), weight: b.weight == null ? '' : String(+b.weight) })) : []);
  const set = (i, k, v) => setRows(cur.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const left = (l) => N(l.qty) - N(l.qty_received) - N(l.closed_qty);
  const sum = Object.fromEntries(lines.map((l) => [l.id, cur.filter((r) => r.line_id === l.id).reduce((a, r) => a + N(r.qty), 0)]));
  const dupKey = (r) => `${N(r.box_no)}|${r.line_id}`;
  const dups = new Set(cur.map(dupKey).filter((k, i, a) => a.indexOf(k) !== i));
  const usedNos = new Set(done.map((b) => b.box_no));
  const rowBad = (r) => !(N(r.box_no) > 0) || !r.line_id || !(N(r.qty) > 0) || dups.has(dupKey(r)) || usedNos.has(N(r.box_no));
  const over = lines.filter((l) => sum[l.id] > left(l));
  const nBox = new Set(cur.map((r) => N(r.box_no)).filter(Boolean)).size;
  const addBulk = () => {
    const a = N(bulk.a), b = N(bulk.b || bulk.a);
    if (!(a > 0) || b < a || !bulk.line || !(N(bulk.qty) > 0)) { toast('写清楚：从第几箱到第几箱、哪个型号、每箱几片', 'err'); return; }
    if (b - a > 500) { toast('一次最多加 500 箱', 'err'); return; }
    setRows([...cur, ...Array.from({ length: b - a + 1 }, (_, i) => ({ box_no: String(a + i), line_id: bulk.line, qty: String(N(bulk.qty)), weight: bulk.weight }))]);
    setBulk({ a: String(b + 1), b: '', line: bulk.line, qty: bulk.qty, weight: bulk.weight });
  };
  const doPaste = () => {
    const out = []; const miss = [];
    for (const ln of paste.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
      const c = ln.split(/\t|\s{2,}|,|;/).map((x) => x.trim()).filter(Boolean);
      if (c.length < 3) { miss.push(ln); continue; }
      const key = up(c[1]); const l = lines.find((x) => up(x.code) === key) || lines.find((x) => up(x.model) === key);
      if (!l || !(N(c[0]) > 0) || !(N(c[2]) > 0)) { miss.push(ln); continue; }
      out.push({ box_no: String(N(c[0])), line_id: l.id, qty: String(N(c[2])), weight: c[3] ? String(N(c[3])) : '' });
    }
    setRows([...cur, ...out]); setPaste('');
    toast(miss.length ? `加了 ${out.length} 行；${miss.length} 行认不出来（型号 / 编码不在这张采购单上，或者数字不对）：${miss.slice(0, 3).join(' | ')}` : `加了 ${out.length} 行`, miss.length ? 'err' : undefined);
  };
  const save = async () => {
    setBusy(true);
    try {
      const r = (await call(role, `select app.po_boxes_save($1,$2) as r`, [po.id, JSON.stringify({ rows: cur.map((x) => ({ box_no: N(x.box_no), line_id: x.line_id, qty: N(x.qty), weight: x.weight })) })]))[0].r;
      toast(`箱单存好了：${r.boxes} 箱`); onDone?.(); onClose();
    } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  const opts = lines.map((l) => [l.id, `${l.model}${l.code ? ` · ${l.code}` : ''}（还没到 ${qty(left(l))}）`]);
  const bad = cur.some(rowBad) || over.length > 0 || !cur.length;
  return (
    <Modal wide title={`录箱单 · ${po.po_no}`} onClose={onClose}
      footer={<><span className="small muted">{nBox} 箱 · {qty(cur.reduce((a, r) => a + N(r.qty), 0))} 片</span><span className="grow" />
        <button type="button" className="btn" onClick={onClose}>取消</button>
        <button type="button" className="btn primary" disabled={busy || bad} title={!cur.length ? '还没有一箱' : over.length ? `${over[0].model} 箱单比采购单多` : bad ? '有标红的行' : ''} onClick={save}>存箱单</button></>}>
      {!data ? <div className="muted small">读取中…</div> : <div className="stack">
        <div className="hint hi">每箱一行：箱号 · 型号 · 片数（重量可不填）。型号只能挑这张采购单上的。<Info>同一箱装了两种货 = 同一个箱号写两行。存的时候：箱号 + 型号重复、片数加起来比采购单还没到的多，都会拦下来，免得录错。已经收过的箱不在这里，改不了。</Info></div>
        <div className="card card-b" style={{ background: 'var(--bg2, #f7f8fa)' }}>
          <div className="small" style={{ marginBottom: 6 }}><b>一次加一串</b>：从第几箱到第几箱，都是这个型号、每箱这么多片</div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            第 <input className="in" style={{ width: 64 }} inputMode="numeric" value={bulk.a} onChange={(e) => setBulk({ ...bulk, a: e.target.value.replace(/\D/g, '') })} />
            到 <input className="in" style={{ width: 64 }} inputMode="numeric" value={bulk.b} placeholder={bulk.a} onChange={(e) => setBulk({ ...bulk, b: e.target.value.replace(/\D/g, '') })} /> 箱
            <span style={{ minWidth: 220 }}><Choice value={bulk.line} onChange={(v) => setBulk({ ...bulk, line: v })} options={opts} placeholder="型号" /></span>
            每箱 <input className="in" style={{ width: 70 }} inputMode="numeric" value={bulk.qty} onChange={(e) => setBulk({ ...bulk, qty: e.target.value.replace(/\D/g, '') })} /> 片
            <input className="in" style={{ width: 80 }} inputMode="decimal" value={bulk.weight} placeholder="kg/箱" onChange={(e) => setBulk({ ...bulk, weight: e.target.value.replace(/[^\d.]/g, '') })} />
            <button type="button" className="btn sm" onClick={addBulk}>＋ 加</button>
          </div>
          <details style={{ marginTop: 8 }}><summary className="small muted">从 Excel 粘贴（箱号 · 编码或型号 · 片数 · 重量）</summary>
            <textarea className="in" rows={4} style={{ width: '100%', marginTop: 6 }} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={'1\tBG6M\t500\t12.5\n2\tBG6M\t500\t12.5'} />
            <button type="button" className="btn sm" disabled={!paste.trim()} onClick={doPaste}>认出来加进去</button></details>
        </div>
        <div className="tscroll" style={{ maxHeight: 380 }}><table className="t">
          <thead><tr><th style={{ width: 80 }}>箱号</th><th>型号</th><th style={{ width: 100, textAlign: 'right' }}>片数</th><th style={{ width: 90, textAlign: 'right' }}>重量 kg</th><th style={{ width: 40 }} /></tr></thead>
          <tbody>{cur.map((r, i) => <tr key={i} className={rowBad(r) ? 'row-bad' : ''}>
            <td><input className={`in ${!(N(r.box_no) > 0) || usedNos.has(N(r.box_no)) || dups.has(dupKey(r)) ? 'err' : ''}`} inputMode="numeric" value={r.box_no} onChange={(e) => set(i, 'box_no', e.target.value.replace(/\D/g, ''))} /></td>
            <td><Choice value={r.line_id} onChange={(v) => set(i, 'line_id', v)} options={opts} placeholder="挑型号" err={!r.line_id} /></td>
            <td><input className={`in ${!(N(r.qty) > 0) ? 'err' : ''}`} style={{ textAlign: 'right' }} inputMode="numeric" value={r.qty} onChange={(e) => set(i, 'qty', e.target.value.replace(/\D/g, ''))} /></td>
            <td><input className="in" style={{ textAlign: 'right' }} inputMode="decimal" value={r.weight} onChange={(e) => set(i, 'weight', e.target.value.replace(/[^\d.]/g, ''))} /></td>
            <td><button type="button" className="close-x" aria-label="删这一行" onClick={() => setRows(cur.filter((_, j) => j !== i))}>×</button></td></tr>)}
            {!cur.length && <tr><td colSpan={5} className="empty">还没有一箱，用上面「一次加一串」或粘贴</td></tr>}</tbody></table></div>
        <table className="t">
          <thead><tr><th>型号</th><th style={{ textAlign: 'right' }}>采购单还没到</th><th style={{ textAlign: 'right' }}>箱单合计</th><th>对不对</th></tr></thead>
          <tbody>{lines.map((l) => { const s = sum[l.id]; const L = left(l); return <tr key={l.id}><td>{l.model}</td><td style={{ textAlign: 'right' }}>{qty(L)}</td><td style={{ textAlign: 'right' }}><b>{qty(s)}</b></td>
            <td>{s > L ? <Pill tone="red">多了 {qty(s - L)}，查一下</Pill> : s === L ? <Pill tone="green">对上了</Pill> : s === 0 ? <Pill tone="gray">这次没有</Pill> : <Pill tone="amber">少 {qty(L - s)}（分批到？）</Pill>}</td></tr>; })}</tbody></table>
        {done.length > 0 && <div className="small muted">已经收过的 {new Set(done.map((b) => b.box_no)).size} 箱不在上面（箱号 {[...new Set(done.map((b) => b.box_no))].slice(0, 12).join('、')}{done.length > 12 ? '…' : ''} 不能再用）。</div>}
      </div>}
    </Modal>);
}

// ───────── 到货箱单：发给仓管 / 打印 ─────────
const PURPOSE_TXT = { local: '本地备货', fob: 'FOB', mixed: '混装', supplies: '物资', unknown: '待定' };
export function ArrivalSheetModal({ arrival, onClose }) {
  const { toast } = useApp();
  const { data } = useData(async () => {
    const lots = await q(`select l.id, l.boxes_got, l.bin_hint, l.receipt_id, po.id as po_id, po.po_no, po.purpose,
        (select c.name from app.fob_projects f join app.customers c on c.id = f.customer_id where f.id = po.fob_project_id) as fob_customer,
        (select f.fob_no from app.fob_projects f where f.id = po.fob_project_id) as fob_no,
        (select coalesce(jsonb_agg(jsonb_build_object('box_no', b.box_no, 'model', coalesce(p.model, pl.descr, pl.model), 'code', p.code, 'qty', b.qty, 'weight', b.weight_kg, 'fob', pl.fob_qty > 0) order by b.box_no, p.model), '[]')
           from app.po_boxes b join app.po_lines pl on pl.id = b.po_line_id left join app.products p on p.id = pl.product_id
           where b.po_id = po.id and (b.receipt_id = l.receipt_id or (l.receipt_id is null and b.status = 'transit'))) as boxes
      from app.arrival_lots l join app.purchase_orders po on po.id = l.po_id where l.arrival_id = $1 order by l.sort`, [arrival.id]);
    return lots;
  }, [arrival.id]);
  const lots = data || [];
  const whose = (l) => (l.purpose === 'fob' ? `FOB · ${l.fob_customer || '客户没挂'}${l.fob_no ? `（${l.fob_no}）` : ''} — 客户的货，不能卖` : l.purpose === 'mixed' ? '混装：标 FOB 的箱是客户的，其余本地能卖' : `${PURPOSE_TXT[l.purpose] || '本地备货'} — 能卖`);
  const text = () => [`到货箱单 ${arrival.no}${arrival.received_at ? ` · ${dDate(arrival.received_at)}` : ''}`, ...lots.flatMap((l) => {
    const b = l.boxes || []; const n = new Set(b.map((x) => x.box_no)).size;
    return ['', `【${l.po_no}】${whose(l)}`, `放在：${l.bin_hint || '—'} · ${n} 箱 · ${qty(b.reduce((a, x) => a + N(x.qty), 0))} 片`,
      ...b.map((x) => `箱 ${x.box_no}：${x.model}${x.code ? ` (${x.code})` : ''} × ${qty(x.qty)}${x.fob && l.purpose === 'mixed' ? '  [FOB]' : ''}`)];
  })].join('\n');
  const copy = async () => { try { await navigator.clipboard.writeText(text()); toast('箱单复制好了，粘到 WhatsApp 发给仓管'); } catch { toast('复制不了，手动选中复制', 'err'); } };
  const print = () => {
    const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(arrival.no)}</title><style>body{font:13px/1.45 -apple-system,"PingFang SC",sans-serif;margin:24px}h1{font-size:18px;margin:0 0 4px}h2{font-size:15px;margin:18px 0 4px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #333;padding:4px 6px;text-align:left}th{background:#eee}.r{text-align:right}.tag{display:inline-block;padding:1px 6px;border:1px solid #333;border-radius:4px;margin-left:6px}</style></head><body>
      <h1>LA&amp;9S · 到货箱单 ${esc(arrival.no)}</h1><div>${esc(arrival.received_at ? dDate(arrival.received_at) : '')}</div>
      ${lots.map((l) => `<h2>${esc(l.po_no)}<span class="tag">${esc(whose(l))}</span></h2><div>放在：<b>${esc(l.bin_hint || '—')}</b></div>
        <table><tr><th>箱号</th><th>型号</th><th>编码</th><th class="r">片数</th><th class="r">重量 kg</th><th>点过 ✓</th></tr>
        ${(l.boxes || []).map((x) => `<tr><td>${x.box_no}</td><td>${esc(x.model)}${x.fob && l.purpose === 'mixed' ? ' [FOB]' : ''}</td><td>${esc(x.code || '')}</td><td class="r">${N(x.qty).toLocaleString('en-US')}</td><td class="r">${x.weight ?? ''}</td><td></td></tr>`).join('')}</table>`).join('')}
      </body></html>`;
    const w = window.open('', '_blank'); if (!w) { toast('浏览器挡住了新窗口，允许弹出窗口再点一次', 'err'); return; }
    w.document.write(html); w.document.close(); setTimeout(() => w.print(), 300);
  };
  return (
    <Modal wide title={`到货箱单 · ${arrival.no}`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>关闭</button><span className="grow" />
      <button type="button" className="btn" disabled={!lots.length} onClick={print}>打印</button><button type="button" className="btn primary" disabled={!lots.length} onClick={copy}>复制发给仓管</button></>}>
      {!data ? <div className="muted small">读取中…</div> : <div className="stack">
        {lots.map((l) => <div key={l.id} className="card card-b">
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><b className="mono">{l.po_no}</b>{l.purpose === 'fob' ? <Pill tone="amber">FOB · {l.fob_customer || '没挂客户'} · 不能卖</Pill> : <Pill tone="green">{PURPOSE_TXT[l.purpose] || '本地备货'} · 能卖</Pill>}
            <span className="small muted">放在 <b>{l.bin_hint || '—'}</b></span></div>
          {(l.boxes || []).length ? <table className="t" style={{ marginTop: 6 }}><thead><tr><th>箱号</th><th>型号</th><th>编码</th><th style={{ textAlign: 'right' }}>片数</th><th style={{ textAlign: 'right' }}>重量</th></tr></thead>
            <tbody>{l.boxes.map((x, i) => <tr key={i}><td>{x.box_no}</td><td>{x.model}{x.fob && l.purpose === 'mixed' && <Pill tone="amber">FOB</Pill>}</td><td className="mono muted">{x.code || ''}</td><td style={{ textAlign: 'right' }}>{qty(x.qty)}</td><td style={{ textAlign: 'right' }}>{x.weight ?? ''}</td></tr>)}</tbody></table>
            : <div className="small muted" style={{ marginTop: 6 }}>这一批还没有箱单</div>}
        </div>)}
      </div>}
    </Modal>);
}
