// 线上版登录 (工号 + 密码). 演示账号: admin / manager / picker / hotline / finance / sales / sales_manager / cn_support
import React, { useState } from 'react';
import { login, logout, changePassword } from '../db/server.js';

export async function doLogout() { await logout(); location.reload(); }

export function StaffLogin({ noMember }) {
  const [id, setId] = useState(''); const [pw, setPw] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [show, setShow] = useState(false);
  const go = async (e) => {
    e.preventDefault(); setBusy(true); setErr('');
    try { await login(id, pw); location.reload(); } catch (x) { setErr(x.message); setBusy(false); }
  };
  return (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: '100vh', padding: 16 }}>
      <form onSubmit={go} className="card card-b stack" style={{ width: '100%', maxWidth: 380 }}>
        <img src="./la9s-logo.png" alt="LA&9S" style={{ width: 180, margin: '8px auto' }} />
        <div className="muted small" style={{ textAlign: 'center' }}>科特迪瓦业务系统</div>
        {noMember && <div className="banner warn">这个账号还没开通或已经停用，请联系中方。<button type="button" className="btn sm" onClick={doLogout}>换个账号</button></div>}
        <div className="field"><label>工号</label><input className="in" autoFocus autoComplete="username" autoCapitalize="characters" placeholder="S001" value={id} onChange={(e) => setId(e.target.value)} /></div>
        <div className="field"><label>密码</label>
          <div className="row" style={{ gap: 6 }}>
            <input className="in grow" style={{ minWidth: 0 }} type={show ? 'text' : 'password'} autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} />
            <button type="button" className="btn sm" onClick={() => setShow((v) => !v)}>{show ? '隐藏' : '显示'}</button>
          </div></div>
        {err && <div className="banner warn">{err}</div>}
        <button type="submit" className="btn primary" disabled={busy || !id || !pw}>{busy ? '登录中…' : '登录'}</button>
        <div className="small muted">忘记密码请找中方重置。</div>
      </form>
    </div>
  );
}

// 0116：改密码。中方设 / 重设密码后第一次登录必须改（forced）；平时在「我的」里也能改
export function ChangePassword({ forced, who, onDone, onCancel }) {
  const [old, setOld] = useState(''); const [a, setA] = useState(''); const [b, setB] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const why = !old ? '还差：原密码' : a.length < 8 ? '新密码至少 8 位' : a !== b ? '两次输入的新密码不一样' : a === old ? '新密码不能和原来的一样' : '';
  const go = async (e) => {
    e.preventDefault(); if (why) { setErr(why); return; } setBusy(true); setErr('');
    try { await changePassword(old, a); onDone?.(); } catch (x) { setErr(String(x.message || x).replace(/^[A-Z_]+:\s*/, '')); setBusy(false); }
  };
  return (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: forced ? '100vh' : 'auto', padding: 16 }}>
      <form onSubmit={go} className="card card-b stack" style={{ width: '100%', maxWidth: 400 }}>
        {forced && <img src="./la9s-logo.png" alt="LA&9S" style={{ width: 160, margin: '8px auto' }} />}
        <h3 style={{ margin: 0 }}>{forced ? '第一次登录，先换成你自己的密码' : '改密码'}</h3>
        {forced && <div className="small muted">{who ? `${who}，` : ''}现在的密码是中方帮你设的。换成只有你自己知道的，以后系统里记的「谁做的」就只认你。</div>}
        <div className="field req"><label>原密码{forced ? '（中方给你的那个）' : ''}</label><input className="in" type="password" autoFocus autoComplete="current-password" value={old} onChange={(e) => setOld(e.target.value)} /></div>
        <div className="field req"><label>新密码（至少 8 位）</label><input className="in" type="password" autoComplete="new-password" value={a} onChange={(e) => setA(e.target.value)} /></div>
        <div className="field req"><label>再输一次新密码</label><input className="in" type="password" autoComplete="new-password" value={b} onChange={(e) => setB(e.target.value)} /></div>
        {err && <div className="banner warn">{err}</div>}
        <div className="row" style={{ gap: 8 }}>
          {forced ? <button type="button" className="btn" onClick={doLogout}>换个账号</button> : <button type="button" className="btn" onClick={onCancel}>取消</button>}
          <span className="grow" />
          <button type="submit" className="btn primary" disabled={busy}>{busy ? '保存中…' : '保存新密码'}</button>
        </div>
        <div className="small muted">忘了原密码：找中方重设。</div>
      </form>
    </div>
  );
}
