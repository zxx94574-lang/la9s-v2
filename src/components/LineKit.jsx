// 652（12-23 Frank）：一行货怎么显示，全站只有这一套 ——
//   型号最大 → 种类（带颜色的块）→ 通用性 → 编码；数量在左、价格在右；卡片做小，手机一排两张。
//   卡片 / 表格一键切换，全站记同一个选择（手机、电脑各记各的）。
// 找货 / 复检 / 追加也用同一套：最左边专门留给库位，勾在数量旁边，整张卡点一下就是打勾。
import React, { useEffect, useState } from 'react';
import { kindKey } from '../lib/stockSheet.js';
import { TickPic } from './PhotoPick.jsx';
import { useNarrowScreen, useApp, Modal } from './ui.jsx';
import { BinPick, binDone } from '../pages/Bins.jsx';
import { call } from '../db/client.js';
import { qty, friendlyError } from '../lib/format.js';

export const KindTag = ({ cat }) => (cat ? <span className={`kt kt-${kindKey(cat)}`}>{cat}</span> : null);
export const SharedLine = ({ list }) => (list?.length ? <span className="lk-sh" title={list.join(' / ')}>通用 {list.slice(0, 6).join(' / ')}{list.length > 6 ? ` …共 ${list.length} 个` : ''}</span> : null);

const EV = 'la9s:lineview';
export function useLineView() {
  const narrow = useNarrowScreen(); const key = `la9s.lines.v.${narrow ? 'm' : 'd'}`;
  const read = () => { try { const v = localStorage.getItem(key); return v ? v === 'card' : narrow; } catch { return narrow; } };
  const [cards, set] = useState(read);
  useEffect(() => { const f = () => set(read()); f(); window.addEventListener(EV, f); return () => window.removeEventListener(EV, f); }, [key]);   // eslint-disable-line react-hooks/exhaustive-deps
  return [cards, (v) => { try { localStorage.setItem(key, v ? 'card' : 'table'); } catch { /* 记不住就算了 */ } window.dispatchEvent(new Event(EV)); }];
}
export function ViewSwitch({ cards, onChange }) {
  return <span className="al-seg lk-sw" role="group" aria-label="卡片还是表格"><button type="button" className={cards ? 'on' : ''} aria-pressed={cards} onClick={() => onChange(true)}>▦ 卡片</button><button type="button" className={cards ? '' : 'on'} aria-pressed={!cards} onClick={() => onChange(false)}>☰ 表格</button></span>;
}

// 库位：'TXI-A-1 12 · AA-B-2 5' → 一行一个；没登记的直接点着补（记在这一行「从哪拿」）
function BinBox({ l, canSet }) {
  const { role, toast, refresh } = useApp(); const [ask, setAsk] = useState(false); const [v, setV] = useState('');
  const list = l.pick_bin ? [l.pick_bin] : String(l.bins || l.bin || '').split(' · ').filter(Boolean);
  const save = async () => { try { await call(role, `select app.set_pick_bin($1,$2)`, [l.id, v]); toast(`${l.model} 从 ${v} 拿`); setAsk(false); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <span className={`lk-bin ${list.length ? '' : 'none'}`}>
      <small>{l.warehouse || '库位'}</small>
      {list.length ? list.slice(0, 3).map((b) => <b key={b} className={b.length > 9 ? 'sm' : ''}>{b}</b>) : canSet ? <button type="button" onClick={(e) => { e.stopPropagation(); setAsk(true); }}>没登记<i>＋ 补</i></button> : <i>没登记</i>}
      {ask && <span onClick={(e) => e.stopPropagation()}><Modal title={`${l.model} 在哪个库位拿的`} onClose={() => setAsk(false)} footer={<><button type="button" className="btn" onClick={() => setAsk(false)}>取消</button><span className="grow" /><button type="button" className="btn primary" disabled={!binDone(v)} title="选到第几层" onClick={save}>记下</button></>}>
        <div className="stack"><BinPick value={v} onChange={setV} /><div className="small muted">只记「这张单从哪拿的」，不改库存片数。</div></div></Modal></span>}
    </span>);
}

// 打勾的一行。qtyNow / of = 找到 / 要；onStep(±1)、onNum（点数字直接输）；onTap = 打勾 / 取消
export function TickCard({ l, on, short, must, busy, disabled, onTap, qtyNow, of, max, onStep, onNum, note, why, canBin, mark = '✓' }) {
  return (
    <div data-tick={l.id} className={`tk ${on ? 'done' : ''} ${short ? 'short' : ''} ${must && !on ? 'must' : ''} ${busy ? 'busy' : ''} ${onTap && !disabled ? '' : 'ro'}`} onClick={(e) => { if (disabled || !onTap || e.target.closest('button,a,input,select,textarea,.pk-pic,.overlay,.tk-why')) return; onTap(l); }}>
      <BinBox l={l} canSet={canBin} />
      <TickPic l={l} />
      <span className="tk-x"><b>{l.model}</b><span className="tk-k"><KindTag cat={l.category} />{l.variant && <span className="small muted">{l.variant}</span>}</span><SharedLine list={l.shared_models} /><small className="mono">{l.code}{note ? <> · {note}</> : ''}</small></span>
      <span className="tk-q">
        {onStep && <button type="button" className="step" disabled={disabled || Number(qtyNow) <= 0} onClick={() => onStep(-1)} aria-label="少一片">−</button>}
        <button type="button" className="num" disabled={disabled || !onNum} onClick={onNum} title="点这里直接输入数量">{qty(qtyNow)}<small>/ {qty(of)}</small></button>
        {onStep && <button type="button" className="step" disabled={disabled || (max != null && Number(qtyNow) >= max)} onClick={() => onStep(1)} aria-label="多一片">＋</button>}
        <button type="button" className="tk-ok" disabled={disabled || !onTap} aria-pressed={!!on} aria-label={on ? `取消 ${l.model}` : `${l.model} 找到了`} onClick={() => onTap?.(l)}>{on ? mark : ''}</button>
      </span>
      {why && <div className="tk-why">{why}</div>}
    </div>);
}

// 表格的卡片样子（Grid 的 lineCards 用）：认得的列放固定位置，其余的列跟在下面
const HEAD = ['model', 'category', 'shared', 'code', 'warehouse', 'bin']; const PRICE = /price|amount|total/;
export function LineCardView({ rows, cols, cell, editor, rowKey, rowClass, selectable, foot, empty, acts = [] }) {
  if (!rows.length) return <div className="empty">{empty}</div>;
  const rest = cols.filter((c) => !HEAD.includes(c.key) && c.label); const has = (k) => cols.some((c) => c.key === k);
  const main = ['ship_now', 'rqty', 'qty_supply', 'qty_req'].find(has); const facts = [...rest.filter((c) => c.key === main), ...rest.filter((c) => c.key !== main && !PRICE.test(c.key)), ...rest.filter((c) => PRICE.test(c.key))];   // 这一步最要紧的数量排最前、最大
  const Fact = ({ row, i, c }) => { const ed = editor(c, row, i); const v = ed || cell(c, row, i); return v === '' || v == null || v === false ? null : <span className={`lk-f ${PRICE.test(c.key) ? 'r' : ''} ${c.key === main ? 'main' : ''} ${ed ? 'ed' : ''}`}><small>{c.label}</small><b>{v}</b></span>; };
  return (
    <>
      <div className="lk-grid">{rows.map((row, i) => (
        <div key={rowKey(row)} className={`lk ${rowClass?.(row) || ''}`}>
          <div className="lk-h">{selectable && <input type="checkbox" aria-label={`选 ${row.model}`} checked={selectable.selected.has(rowKey(row))} onChange={() => { const s = new Set(selectable.selected); const k = rowKey(row); s.has(k) ? s.delete(k) : s.add(k); selectable.onChange(s); }} />}
            <TickPic l={row} /><span className="lk-x"><b>{cell(cols.find((c) => c.key === 'model') || { key: 'model' }, row, i)}</b><KindTag cat={row.category || row.req_category} />{!row.product_id && <span className="pill amber">未建档</span>}</span></div>
          <SharedLine list={row.shared_models} />
          <small className="mono muted">{row.code}</small>
          {has('bin') && <span className="lk-b2">{row.warehouse} <b>{row.pick_bin || row.bins || row.bin || '库位没登记'}</b></span>}
          <div className="lk-fs">{facts.map((c) => <Fact key={c.key} row={row} i={i} c={c} />)}</div>
          {acts.filter((a) => !a.danger && (!a.when || a.when(row))).map((a) => <button type="button" key={a.label} className="btn sm lk-act" onClick={() => a.run(row)}>{a.label}</button>)}
        </div>))}</div>
      {foot && <div className="lk-foot">{cols.filter((c) => foot[c.key] != null && foot[c.key] !== '').map((c) => <span key={c.key}>{foot[c.key]}</span>)}</div>}
    </>);
}

// 清单页（订单 / 询单 / 热线 / 拜访 / 客户）在手机上的卡片：一条说清 谁 · 怎么样了 · 要做什么，拇指点得到
// card = { title, right, tags: [], foot: [], pic, open(row) }，都是列的 key，直接用那一列自己的显示方式
export function ListCardView({ card, rows, cols, cell, rowKey, acts = [], onRowClick, lim, foot, empty }) {
  if (!rows.length) return <div className="empty">{empty}</div>;
  const by = Object.fromEntries(cols.map((c) => [c.key, c])); const get = (k, r, i) => { if (!k || !by[k]) return null; const v = cell(by[k], r, i); return v === '' || v === false ? null : v; };
  const open = card.open || onRowClick;
  return (<div className="lcv">{rows.slice(0, lim).map((r, i) => { const A = acts.filter((a) => !a.danger && (!a.when || a.when(r))); const tags = (card.tags || []).map((t) => { const [k, l] = Array.isArray(t) ? t : [t]; const v = get(k, r, i); return [k, v && l ? (Number(r[k]) ? <><small className="muted">{l}</small> {v}</> : null) : v]; }).filter((x) => x[1] != null); const ft = (card.foot || []).map((k) => [k, get(k, r, i)]).filter((x) => x[1] != null); return (
    <div key={rowKey(r)} className={`lcv-c ${open ? 'go' : ''}`} onClick={(e) => { if (!open || e.target.closest('a,button,input,label,.linkbtn,.info-i,img,.overlay')) return; open(r); }}>
      <div className="lcv-h">{card.pic && get(card.pic, r, i)}<span className="lcv-t">{get(card.title, r, i)}</span><span className="lcv-r">{(Array.isArray(card.right) ? card.right : [card.right]).map((k) => <React.Fragment key={k}>{get(k, r, i)}</React.Fragment>)}</span></div>
      {tags.length > 0 && <div className="lcv-g">{tags.map(([k, v]) => <span key={k}>{v}</span>)}</div>}
      {ft.length > 0 && <div className="lcv-f">{ft.map(([k, v]) => <span key={k}>{v}</span>)}</div>}
      {A.length > 0 && <div className="lcv-a">{A.slice(0, 2).map((a, n) => <button type="button" key={a.label} className={`btn ${n ? '' : 'primary'}`} onClick={() => a.run(r)}>{a.label}</button>)}</div>}
    </div>); })}{foot && <div className="lk-foot">{cols.filter((c) => foot[c.key] != null && foot[c.key] !== '').map((c) => <span key={c.key}>{foot[c.key]}</span>)}</div>}</div>);
}
