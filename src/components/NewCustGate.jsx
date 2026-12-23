// 0161（12-10 Frank 602 / 604 / 605）：新客户两道关
//  ① 询单下推：Repair / Retail 直接成报价；Wholesale / S 要审批（S 员工选不了）
//  ② 新客户第一次出货要批
// 谁来批（中方 / 销售主管 / 国家经理）中方在 ⚙ 里设，两道关各设各的（org_settings new_cust_gate）。
// 提醒一个来源 app.newcust_notes：待办、页面顶上、侧栏红块都用这里的 NewCustTodo。
import React, { useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Pill, Modal, TierPill } from './ui.jsx';
import { DealLink } from './Archives.jsx';
import { dt, friendlyError } from '../lib/format.js';

export const GATE_ROLES = [['country_manager', '国家经理'], ['sales_manager', '销售主管']];
export function useGateCfg() {
  const { org, tick } = useApp();
  const { data } = useData(() => q(`select value from app.org_settings where org_id = $1 and key = 'new_cust_gate'`, [org]).then((r) => r[0]?.value || {}).catch(() => ({})), [org, tick]);
  return data || {};
}
// 「谁来批」写成一句话：中方 / 中方或销售主管 …
export const whoApproves = (cfg, which) => ['中方', ...GATE_ROLES.filter(([k]) => (cfg?.[`${which}_by`] || []).includes(k)).map(([, l]) => l)].join(' 或 ');

// 询单号：点了跳到询单页并打开这张（询单页自己也直接用 onOpen）
export function openInquiry(go, id) { try { sessionStorage.setItem('la9s.inq.open', id); } catch { /* 存不了就只跳页 */ } go('inquiry'); }
export function InqLink({ id, no, onOpen }) {
  const { go } = useApp();
  return <button type="button" className="linkbtn mono" title="打开这张询单" onClick={(e) => { e.stopPropagation(); if (onOpen) onOpen(); else openInquiry(go, id); }}>{no}</button>;
}

// 中方：两道关谁来批 + 首次出货这道关开不开
export function GateGear() {
  const { role } = useApp();
  const [open, setOpen] = useState(false);
  if (role !== 'admin') return null;
  return <><button type="button" className="opt-gear" title="谁来批：询单下推（Wholesale / S）、新客户第一次出货" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>⚙</button>{open && <GateModal onClose={() => setOpen(false)} />}</>;
}
function GateModal({ onClose }) {
  const { org, role, toast, refresh } = useApp();
  const cfg = useGateCfg();
  const [f, setF] = useState(null);
  const v = f || { quote_by: cfg.quote_by || [], ship_by: cfg.ship_by || [], ship: cfg.ship !== false };
  const tog = (k, r) => setF({ ...v, [k]: v[k].includes(r) ? v[k].filter((x) => x !== r) : [...v[k], r] });
  const save = async () => {
    try { await call(role, `select app.set_org_setting($1,'new_cust_gate',$2)`, [org, JSON.stringify(v)]); toast('已保存，马上生效'); refresh(); onClose(); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  const row = (k, title, sub) => (
    <div className="field"><label>{title}</label>
      <div className="chips"><span className="chip on" title="中方永远能批">中方</span>{GATE_ROLES.map(([r, l]) => <button type="button" key={r} className={`chip ${v[k].includes(r) ? 'on' : ''}`} onClick={() => tog(k, r)}>{l}</button>)}</div>
      <span className="hint">{sub}</span></div>);
  return (
    <Modal title="新客户审批 · 谁来批" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" onClick={save}>保存</button></>}>
      <div className="stack">
        {row('quote_by', '① 询单下推成报价：客户要定 Wholesale', '员工建的潜客选 Repair / Retail 直接成报价；选 Wholesale 要这里的人批。S 档只有中方能给。')}
        {row('ship_by', '② 新客户第一次出货', '还没转正式的客户，第一张出库单要这里的人批；以后的单不再拦。')}
        <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={v.ship} onChange={(e) => setF({ ...v, ship: e.target.checked })} />新客户第一次出货要批（关掉 = 不拦）</label>
      </div>
    </Modal>);
}

// 订单页：新客户第一次出货
export function FirstShipBanner({ deal }) {
  const { role, toast, refresh, tick } = useApp();
  const cfg = useGateCfg();
  const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  const { data: s } = useData(async () => {
    if (!deal || deal.kind !== 'normal' || ['shipped', 'cancelled'].includes(deal.status)) return null;
    const [r] = await call(role, `select app.first_ship_state($1) as s`, [deal.id]).catch(() => [{}]);
    return r?.s || null;
  }, [deal?.id, deal?.status, deal?.version, tick]);
  if (!s?.needed) return null;
  const run = async (sql, args, msg) => {
    setBusy(true);
    try { await call(role, sql, args); toast(msg); setNote(''); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  const waiting = s.req_at && !s.rejected_at;
  return (
    <div data-fix="first" className={`banner ${s.rejected_at ? 'warn loss-bar' : 'info'}`} style={{ marginBottom: 12 }}>
      <div><b>{s.rejected_at ? '⛔ 首次出货没批' : '🆕 新客户第一次出货要批准'}</b>{' '}
        {s.rejected_at ? <span>原因：{s.dec_note || '—'}。改好了可以再申请。</span>
          : waiting ? <span>{s.req_by || ''} {dt(s.req_at)} 申请了{s.req_note ? `（${s.req_note}）` : ''}，等 {whoApproves(cfg, 'ship')} 批。找货、打包照常，批了才能出库。</span>
          : <span>这家还没转正式，第一张出库单要 {whoApproves(cfg, 'ship')} 批。找货、打包照常，出库前点「申请首次出货」。</span>}</div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
        <input className="in" style={{ flex: '1 1 240px', minWidth: 0 }} placeholder={s.can ? '说明（不批要写原因）' : '说明（可不填，比如：客户在店里等）'} value={note} onChange={(e) => setNote(e.target.value)} />
        {!waiting && <button type="button" className="btn" disabled={busy} onClick={() => run(`select app.first_ship_request($1,$2)`, [deal.id, note.trim() || null], '已申请，批的人那里有提醒')}>{s.rejected_at ? '再申请' : '申请首次出货'}</button>}
        {s.can && <><button type="button" className="btn" disabled={busy} onClick={() => (note.trim() ? run(`select app.first_ship_decide($1,false,$2)`, [deal.id, note.trim()], '已退回，申请的人那里有提醒') : toast('不批要写原因', 'err'))}>不批</button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => run(`select app.first_ship_decide($1,true,$2)`, [deal.id, note.trim() || null], '已放行：出库时自动发客户编码、转成正式客户')} title="放行后这张单可以出库；出库那一下系统自动给客户编码并转成正式客户，不用另外建档">{busy ? '处理中…' : '放行 · 出库时自动建档'}</button></>}
        <GateGear />
      </div>
    </div>);
}

// 待办 / 询单页顶上 / 订单总览顶上：等我批的、我提交了有结果的
const K = {
  inq_push: ['等你批', 'red'], inq_back: ['没批', 'amber'],
  ship_ask: ['首次出货等你批', 'red'], ship_back: ['首次出货有结果', 'blue'],
};
export function NewCustTodo({ kinds }) {
  const { org, role, go, tick, refresh, toast } = useApp();
  const { data } = useData(() => call(role, `select * from app.newcust_notes($1) order by at`, [org]).catch(() => []), [org, role, tick]);
  const rows = (data || []).filter((r) => !kinds || kinds.includes(r.kind));
  if (!rows.length) return null;
  const seen = async (r) => {
    try { await call(role, r.kind === 'inq_back' ? `select app.inquiry_push_seen($1)` : `select app.first_ship_seen($1)`, [r.id]); refresh(); } catch (e) { toast(friendlyError(e), 'err'); }
  };
  return rows.map((r) => (
    <div key={r.kind + r.id} className="row between todo-row" style={{ cursor: 'default' }}>
      <div className="stack" style={{ gap: 3, minWidth: 0 }}>
        <div><Pill tone={K[r.kind][1]}>{r.kind.startsWith('inq') ? '询单' : '订单'} · {r.kind === 'ship_back' ? (r.tier === 'ok' ? '首次出货批了' : '首次出货没批') : K[r.kind][0]}</Pill>{' '}
          {r.kind.startsWith('inq') ? <InqLink id={r.id} no={r.no} /> : <DealLink id={r.id} no={r.no} />} <b>{r.who}</b>
          {r.kind === 'inq_push' && r.tier && <> · 想定 <TierPill tier={r.tier} /></>}</div>
        <div className="small muted">{r.kind === 'inq_back' || r.kind === 'ship_back' ? (r.note ? `说明：${r.note}` : '') : r.note || ''}{r.at ? ` · ${dt(r.at)}` : ''}</div>
      </div>
      <div className="row" style={{ gap: 6, flexShrink: 0 }}>
        {r.kind === 'inq_push' && <button type="button" className="btn sm primary" onClick={() => openInquiry(go, r.id)}>去批 →</button>}
        {r.kind === 'ship_ask' && <button type="button" className="btn sm primary" onClick={() => go('deal/' + r.id)}>去批 →</button>}
        {(r.kind === 'inq_back' || r.kind === 'ship_back') && <button type="button" className="btn sm" onClick={() => seen(r)}>知道了</button>}
        {r.kind.endsWith('push') || r.kind.endsWith('ask') ? <GateGear /> : null}
      </div>
    </div>));
}
