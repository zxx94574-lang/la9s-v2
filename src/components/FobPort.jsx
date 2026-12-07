// FOB 到港 → 提货（要附件）→ 系统入库 → 金蝶入库 → 互检（0142，Frank 12-07）。
// 过了预计日期还没到：待办里问「到了吗」→ 到了点到港；没到改最新的预计日期（写原因），到了新日期再问。
import React, { useState } from 'react';
import { call } from '../db/client.js';
import { useApp, useData, Pill, Modal, DatePicker, PhotoInput, FRow, Info, LazyThumb } from './ui.jsx';
import { today, friendlyError, dDate } from '../lib/format.js';

export const FOB_TODO = {
  eta_due: ['red', '到了吗', '过了预计到货日期还在途：到港了就点「到港了」；没到就改最新的预计日期'],
  pickup: ['red', '去提货', '货到港了还没提：提回来后登记提货，要传提货信息 / 提货单'],
  receive: ['amber', '点数入库', '已经提回来了：点数进 FOB 仓'],
  kd_in: ['amber', '金蝶入库', '系统里入库了，金蝶里也要做一张入库'],
  kd_check: ['amber', '互检', '两边都入库了：对一下系统和金蝶的入库数'],
  kd_diff: ['red', '互检不一致', '系统和金蝶的入库数对不上，查清后再互检一次'],
};

export function useFobPort(id) {
  const { org, role } = useApp();
  const { data } = useData(() => call(role, `select * from app.fob_port_list($1)`, [org]).catch(() => []), [org, role]);
  return (data || []).find((r) => r.project_id === id) || null;
}

function EtaModal({ f, onClose }) {
  const { role, toast, refresh } = useApp();
  const [eta, setEta] = useState(''); const [why, setWhy] = useState('');
  const go = async () => { try { await call(role, `select app.fob_set_eta($1,$2,$3)`, [f.id, eta, why]); toast(`预计到货改到 ${eta}，到那天再提醒`); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title={`${f.fob_no} · 还没到，改预计到货日期`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!eta || !why.trim()} title={!eta || !why.trim() ? '填新日期和原因' : ''} onClick={go}>保存</button></>}>
      <div className="stack">
        <div className="hint">原来预计 {f.eta ? dDate(f.eta) : '没填'} 到。改了以后这条待办先消掉，到了新日期还没到港会再出来。</div>
        <FRow label="最新预计到货" req><DatePicker value={eta || null} onChange={setEta} label={eta ? '' : '选日期'} /></FRow>
        <FRow label="为什么晚了" req><input className="in" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="比如：船期推迟 / 清关排队" /></FRow>
      </div>
    </Modal>);
}
function PickupModal({ f, onClose }) {
  const { role, toast, refresh } = useApp();
  const [doc, setDoc] = useState(null); const [on, setOn] = useState(today());
  const go = async () => { try { await call(role, `select app.fob_pickup($1,$2,$3)`, [f.id, doc, on]); toast('已登记提货，下一步点数入库'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title={`${f.fob_no} · 登记提货`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!doc} title={!doc ? '要传附件' : ''} onClick={go}>已提回来</button></>}>
      <div className="stack">
        <FRow label="哪天提的" req><DatePicker value={on} onChange={setOn} /></FRow>
        <FRow label="附件（提货信息 / 提货单）" req><PhotoInput value={doc} onChange={setDoc} label="传附件" /></FRow>
      </div>
    </Modal>);
}
function KdCheckModal({ f, onClose }) {
  const { role, toast, refresh } = useApp();
  const [note, setNote] = useState('');
  const go = async (ok) => { try { await call(role, `select app.fob_kd_check($1,$2,$3)`, [f.id, ok, note]); toast(ok ? '互检一致' : '已记下不一致，查清后再互检一次'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title={`${f.fob_no} · 系统和金蝶互检`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn" disabled={!note.trim()} title={!note.trim() ? '不一致要写清差在哪' : ''} onClick={() => go(false)}>不一致</button><button type="button" className="btn primary" onClick={() => go(true)}>一致</button></>}>
      <div className="stack">
        <div className="hint">系统入库 <b>{Number(f.qty_received || 0).toLocaleString('en-US')}</b> 片。打开金蝶那张入库单，逐个编码对数量：全对上点「一致」；有差的写清差在哪、点「不一致」，这条会留在待办里。</div>
        <FRow label="说明"><input className="in" value={note} onChange={(e) => setNote(e.target.value)} placeholder="不一致时必填，比如：金蝶少录 2 片 12704498" /></FRow>
      </div>
    </Modal>);
}

// FOB 单里「在途 → 到货」之间和到货以后的几步。仓库控货才有提货；onReceive = 打开原来的点数入库窗口
export function FobPortSteps({ f, canAct, onReceive }) {
  const { role, toast, refresh } = useApp();
  const port = useFobPort(f.id);
  const [m, setM] = useState(null);
  const act = async (sql, args, msg) => { try { await call(role, sql, args); toast(msg); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  const wh = f.control === 'warehouse';
  const late = f.eta && dDate(f.eta) <= today();
  const recv = Number(f.qty_received || 0) > 0;
  return (
    <>
      {f.status === 'in_transit' && wh && canAct && !port?.arrived_on && <>
        <button type="button" className="btn primary" onClick={() => act(`select app.fob_port_arrive($1,$2)`, [f.id, today()], '已登记到港，下一步去提货')}>到港了 →</button>
        <button type="button" className={`btn ${late ? '' : 'ghost'}`} onClick={() => setM('eta')}>没到 · 改预计日期</button></>}
      {f.status === 'in_transit' && !wh && canAct && <button type="button" className={`btn ${late ? '' : 'ghost'}`} onClick={() => setM('eta')}>没到 · 改预计日期</button>}
      {f.status === 'in_transit' && wh && canAct && port?.arrived_on && !port?.picked_on && <button type="button" className="btn primary" onClick={() => setM('pickup')}>登记提货（传提货单）→</button>}
      {f.status === 'in_transit' && wh && canAct && port?.picked_on && <button type="button" className="btn primary" onClick={onReceive}>点数入 FOB 仓 →</button>}
      {wh && recv && port?.picked_on && !port?.kd_in_at && canAct && <button type="button" className="btn" onClick={() => act(`select app.fob_kd_in($1,$2)`, [f.id, null], '已记：金蝶入库了，下一步互检')}>金蝶也入库了</button>}
      {wh && port?.kd_in_at && port?.kd_check !== 'ok' && canAct && <button type="button" className="btn" onClick={() => setM('check')}>{port.kd_check === 'diff' ? '再互检一次' : '互检'}</button>}
      {(port || (f.status === 'in_transit' && late)) && <div className="row" style={{ gap: 6, flexWrap: 'wrap', flexBasis: '100%', alignItems: 'center' }}>
        {f.status === 'in_transit' && late && !port?.arrived_on && <Pill tone="red">过了预计日期 {dDate(f.eta)} 还没到</Pill>}
        {port?.eta_changes > 0 && <Pill tone="amber" title={`最早预计 ${port.eta_first ? dDate(port.eta_first) : '没填'}`}>预计日期改过 {port.eta_changes} 次</Pill>}
        {port?.arrived_on && <Pill tone={port.picked_on ? 'green' : 'red'}>{dDate(port.arrived_on)} 到港{port.picked_on ? '' : ' · 还没提'}</Pill>}
        {port?.picked_on && <Pill tone="green">{dDate(port.picked_on)} 提货</Pill>}
        {port?.has_doc && <LazyThumb has label="提货单" load={async () => (await call(role, `select pickup_doc from app.fob_port where project_id = $1`, [f.id]))[0]?.pickup_doc} />}
        {wh && recv && port?.picked_on && <Pill tone={port.kd_in_at ? 'green' : 'amber'}>{port.kd_in_at ? '金蝶已入库' : '金蝶还没入库'}</Pill>}
        {port?.kd_in_at && <Pill tone={port.kd_check === 'ok' ? 'green' : port.kd_check === 'diff' ? 'red' : 'amber'} title={port.kd_check_note || ''}>{port.kd_check === 'ok' ? '互检一致' : port.kd_check === 'diff' ? `互检不一致${port.kd_check_note ? `：${port.kd_check_note}` : ''}` : '还没互检'}</Pill>}
        <Info>仓库控货的 FOB：到了预计日期 → 到港 → 提货（传提货单）→ 点数入 FOB 仓 → 金蝶也做入库 → 两边互检。没按预计日期到，就改最新的预计日期，到了新日期再提醒。</Info>
      </div>}
      {m === 'eta' && <EtaModal f={f} onClose={() => setM(null)} />}
      {m === 'pickup' && <PickupModal f={f} onClose={() => setM(null)} />}
      {m === 'check' && <KdCheckModal f={f} onClose={() => setM(null)} />}
    </>);
}

// 待办里的 FOB 行：点了去那张 FOB 单处理
export function FobTodo({ go }) {
  const { org, role } = useApp();
  const { data } = useData(() => call(role, `select * from app.fob_todo($1)`, [org]).catch(() => []), [org, role]);
  if (!data?.length) return null;
  return data.map((r) => { const [tone, label, tip] = FOB_TODO[r.step] || ['amber', r.step, '']; return (
    <div key={r.project_id + r.step} className="row between todo-row" onClick={() => go('fob/' + r.project_id)}>
      <div><span className={`pill ${tone}`}>FOB · {label}</span> <b style={{ fontSize: 15 }} className="mono">{r.fob_no}</b> <span>{r.customer_name}</span>
        <span className="small muted"> · {r.step === 'eta_due' ? `预计 ${dDate(r.eta)} 到，已经过了 ${r.late_days} 天` : tip}</span></div>
      <button type="button" className="btn sm primary" onClick={(e) => { e.stopPropagation(); go('fob/' + r.project_id); }}>去处理</button>
    </div>); });
}
