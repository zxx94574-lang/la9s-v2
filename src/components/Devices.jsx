// 0126（Frank 12-04）设备登录管控：批准过的设备才能用；中方 3 台、主管级 2 台、普通员工 1 台。
// 打开网页 / 每 90 秒报一次「我是哪台设备」；没批准 → 整页挡住；中方顶上一条「N 台新设备等你批准」。
import React, { useCallback, useEffect, useState } from 'react';
import { q, call, SERVER } from '../db/client.js';
import { devKey, devKind, devLabel } from '../db/server.js';
import { useApp, Modal, useData } from './ui.jsx';
import { friendlyError, dt } from '../lib/format.js';

export async function checkDevice() {
  if (!SERVER) return { status: 'approved' };
  try { return (await q(`select app.device_check($1,$2,$3) as s`, [devKey(), devKind(), devLabel()]))[0]?.s || { status: 'approved' }; }
  catch { return { status: 'approved' }; }   // 网络抖一下不挡人；服务器那边每句查询照样会把没批准的设备拦下
}

export function DeviceLock({ st, onRetry, onLogout }) {
  const msg = st.status === 'pending' ? ['这台设备还没批准', '已经报给中方了。中方批准以后，点下面「再试一次」就能用。']
    : st.status === 'revoked' ? ['这个账号已经换到别的设备上了', '这台设备被停用。要在这台上用，请找中方重新批准。']
    : ['这台设备不让登录', '请找中方。'];
  return (
    <div className="devlock">
      <div className="devlock-card">
        <div className="devlock-ico">🔒</div>
        <h2>{msg[0]}</h2>
        <p>{msg[1]}</p>
        <p className="small muted">这台设备：{devLabel()} · {devKind() === 'phone' ? '手机' : '电脑'}</p>
        <div className="row" style={{ gap: 8, justifyContent: 'center' }}><button type="button" className="btn" onClick={onLogout}>退出登录</button><button type="button" className="btn primary" onClick={onRetry}>再试一次</button></div>
      </div>
    </div>);
}

const STATUS = { pending: ['等批准', 'amber'], approved: ['已批准', 'green'], revoked: ['已停用', 'gray'], rejected: ['不让登录', 'red'] };

export function DevicesPanel({ onClose }) {
  const { org, role, toast, refresh } = useApp();
  const [stopFor, setStopFor] = useState(null);   // 批准时超了台数：选哪台停掉
  const [stop, setStop] = useState([]);
  const { data } = useData(() => call(role, `select * from app.device_list($1)`, [org]), [org, role]);
  const rows = data || [];
  const act = async (d, a, stopIds = []) => {
    try { await call(role, `select app.device_decide($1,$2,$3::uuid[],$4)`, [d.id, a, `{${stopIds.join(',')}}`, devKey()]); toast(a === 'approve' ? `已批准：${d.name} 的 ${d.label}` : a === 'reject' ? '已拒绝' : '已停用'); setStopFor(null); setStop([]); refresh(); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  const approve = (d) => { if (Number(d.n_ok) >= Number(d.lim)) { setStopFor(d); setStop([]); } else act(d, 'approve'); };
  const others = stopFor ? rows.filter((x) => x.user_id === stopFor.user_id && x.status === 'approved') : [];
  const byUser = {}; rows.forEach((d) => { (byUser[d.user_id] ||= []).push(d); });
  return (
    <Modal wide title="设备登录管控" onClose={onClose} footer={<><span className="small muted">中方最多 3 台 · 主管级最多 2 台 · 普通员工 1 台。每个账号第一台设备自动通过。</span><span className="grow" /><button type="button" className="btn" onClick={onClose}>关闭</button></>}>
      {!data ? <div className="empty">加载中…</div> : !rows.length ? <div className="empty">还没有设备记录。员工第一次登录后会出现在这里。</div> : (
        <div className="stack">
          {Object.values(byUser).map((ds) => (
            <div key={ds[0].user_id} className="dev-user">
              <div className="dev-user-h"><b>{ds[0].name}</b><span className="muted small">{ds[0].emp_no} · 已批准 {ds[0].n_ok} / 最多 {ds[0].lim} 台</span></div>
              {ds.map((d) => (
                <div key={d.id} className={`dev-row ${d.status}`}>
                  <span className="dev-k">{d.kind === 'phone' ? '📱' : '💻'}</span>
                  <span className="grow"><b>{d.label || '未知设备'}</b><br />
                    <span className="small muted">第一次 {dt(d.first_seen)} · 最近 {dt(d.last_seen)}{d.auto ? ' · 第一台自动通过' : ''}</span></span>
                  <span className={`pill ${STATUS[d.status][1]}`}>{STATUS[d.status][0]}</span>
                  {role === 'admin' && d.status !== 'approved' && <button type="button" className="btn sm primary" onClick={() => approve(d)}>批准</button>}
                  {role === 'admin' && d.status === 'pending' && <button type="button" className="btn sm" onClick={() => act(d, 'reject')}>拒绝</button>}
                  {role === 'admin' && d.status === 'approved' && <button type="button" className="btn sm ghost" onClick={() => act(d, 'revoke')}>停用</button>}
                </div>))}
            </div>))}
        </div>)}
      {stopFor && <Modal risk="yellow" title={`${stopFor.name} 最多 ${stopFor.lim} 台，先停掉一台`} onClose={() => setStopFor(null)}
        footer={<><button type="button" className="btn" onClick={() => setStopFor(null)}>取消</button><button type="button" className="btn primary" disabled={Number(stopFor.n_ok) - stop.length >= Number(stopFor.lim)} onClick={() => act(stopFor, 'approve', stop)}>停掉选中的，批准新设备</button></>}>
        <div className="stack"><div className="small">新设备：<b>{stopFor.label}</b>。勾上要停掉的旧设备，停掉的那台马上就用不了。</div>
          {others.map((o) => <label key={o.id} className="row" style={{ gap: 8 }}><input type="checkbox" checked={stop.includes(o.id)} onChange={() => setStop((s) => (s.includes(o.id) ? s.filter((x) => x !== o.id) : [...s, o.id]))} />{o.kind === 'phone' ? '📱' : '💻'} {o.label}<span className="small muted">最近 {dt(o.last_seen)}</span></label>)}</div>
      </Modal>}
    </Modal>);
}

// 中方顶上那条：有设备等批准
export function PendingDevices() {
  const { org, role, tick } = useApp();
  const [n, setN] = useState(0); const [open, setOpen] = useState(false);
  const load = useCallback(async () => {
    if (!SERVER || role !== 'admin') return;
    try { const rs = await call(role, `select count(*)::int as n from app.device_list($1) d where d.status = 'pending'`, [org]); setN(rs[0]?.n || 0); } catch { /* 不挡页面 */ }
  }, [org, role]);
  useEffect(() => { load(); }, [load, tick]);
  if (!n && !open) return null;
  return (<>
    {n > 0 && <div className="banner warn row devbanner" style={{ gap: 8 }}><span className="grow">🔒 有 {n} 台新设备在等你批准，没批准之前那台设备登不进来</span><button type="button" className="btn sm primary" onClick={() => setOpen(true)}>去看</button></div>}
    {open && <DevicesPanel onClose={() => { setOpen(false); load(); }} />}
  </>);
}

