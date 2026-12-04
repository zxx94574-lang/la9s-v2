// 0123（Frank 12-04）员工密码列：默认全是星号，点小眼睛 → 输二级密码 → 整列显示；关掉网页就要重新输。
// 只有名单里的人（Frank、波哥）有这一列；二级密码各自设，忘了用自己的登录密码重设，或请名单里另一个人清掉再设。
import React, { useCallback, useEffect, useState } from 'react';
import { call } from '../db/client.js';
import { useApp, Modal } from './ui.jsx';
import PwInput, { Eye } from './PwInput.jsx';
import { friendlyError } from '../lib/format.js';

const TK = 'la9s.pwtok';
const getTok = () => { try { return sessionStorage.getItem(TK) || ''; } catch { return ''; } };

export function usePwReveal() {
  const { org, role, tick } = useApp();
  const [st, setSt] = useState(null);           // { can, has_pin }
  const [pw, setPw] = useState(null);           // { [employee_id]: { login, has_password, password } }
  const [ask, setAsk] = useState(false);
  const load = useCallback(async () => {
    const [r] = await call(role, `select app.pw_reveal_state($1) s`, [org]).catch(() => [{ s: { can: false } }]);
    setSt(r?.s || { can: false });
    const t = getTok();
    if (r?.s?.can && t) {
      try { const rows = await call(role, `select * from app.staff_passwords($1,$2)`, [org, t]); setPw(Object.fromEntries(rows.map((x) => [x.employee_id, x]))); }
      catch { try { sessionStorage.removeItem(TK); } catch { /* ignore */ } setPw(null); }
    }
  }, [org, role]);
  useEffect(() => { load(); }, [load, tick]);
  const hide = () => { try { sessionStorage.removeItem(TK); } catch { /* ignore */ } setPw(null); };
  return { can: !!st?.can, hasPin: !!st?.has_pin, pw, open: () => setAsk(true), hide, reload: load,
    modal: ask && st?.can ? <PinModal hasPin={st.has_pin} onClose={() => setAsk(false)} onOk={() => { setAsk(false); load(); }} /> : null };
}

function PinModal({ hasPin, onClose, onOk }) {
  const { org, role, toast } = useApp();
  const [mode, setMode] = useState(hasPin ? 'pin' : 'setup');
  const six = (f) => (v) => f(String(v).replace(/\D/g, '').slice(0, 6));   // 12-04 Frank：二级密码 = 6 位数字
  const [pin, setPin0] = useState(''); const [login, setLogin] = useState(''); const [p1, setP10] = useState(''); const [p2, setP20] = useState('');
  const setPin = six(setPin0), setP1 = six(setP10), setP2 = six(setP20);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const unlock = async (code) => {
    setBusy(true); setErr('');
    try {
      const [r] = await call(role, `select app.pw_unlock($1,$2) as tok`, [org, code]);   // 别起名叫 t：服务器上 exec_sql 外面包的那层也叫 t，会撞
      if (!r?.tok) { setErr('二级密码不对'); setPin(''); return; }
      try { sessionStorage.setItem(TK, r.tok); } catch { /* ignore */ }
      onOk();
    } catch (e) { setErr(friendlyError(e)); } finally { setBusy(false); }
  };
  const setup = async () => {
    if (p1 !== p2) return setErr('两次输的二级密码不一样');
    setBusy(true); setErr('');
    try { await call(role, `select app.pw_set_pin($1,$2,$3)`, [org, login, p1]); toast('二级密码设好了'); await unlock(p1); }
    catch (e) { setErr(friendlyError(e)); setBusy(false); }
  };
  return (
    <Modal title={mode === 'pin' ? '输二级密码' : hasPin ? '重设二级密码' : '先设一个二级密码'} onClose={onClose}
      footer={<>{mode === 'pin' ? <button type="button" className="btn ghost sm" onClick={() => { setMode('setup'); setErr(''); }}>忘了二级密码</button> : hasPin ? <button type="button" className="btn ghost sm" onClick={() => { setMode('pin'); setErr(''); }}>← 记得，回去输</button> : null}
        <span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button>
        {mode === 'pin' ? <button type="button" className="btn primary" disabled={busy || pin.length !== 6} onClick={() => unlock(pin)}>看密码</button>
          : <button type="button" className="btn primary" disabled={busy || !login || p1.length !== 6 || p2.length !== 6} onClick={setup}>设好并查看</button>}</>}>
      <div className="stack">
        {mode === 'pin' ? <>
          <div className="small muted">输对后这一列全部显示；关掉网页再打开要重新输。</div>
          <PwInput value={pin} onChange={setPin} autoFocus autoComplete="off" name="pw-pin" onKeyDown={(e) => e.key === 'Enter' && pin.length === 6 && unlock(pin)} inputMode="numeric" placeholder="6 位数字" />
        </> : <>
          <div className="small muted">{hasPin ? '用你自己的登录密码确认身份，再设一个新的二级密码。' : '二级密码只有你自己知道，看员工密码时用。6 位数字。'}</div>
          <div className="field req"><label>你的登录密码</label><PwInput value={login} onChange={setLogin} autoFocus autoComplete="current-password" name="pw-login" /></div>
          <div className="field req"><label>新的二级密码</label><PwInput value={p1} onChange={setP1} autoComplete="new-password" name="pw-new" inputMode="numeric" placeholder="6 位数字" /></div>
          <div className="field req"><label>再输一次</label><PwInput value={p2} onChange={setP2} autoComplete="new-password" name="pw-new2" inputMode="numeric" placeholder="6 位数字" onKeyDown={(e) => e.key === 'Enter' && setup()} /></div>
        </>}
        {err && <div className="banner warn">{err}</div>}
      </div>
    </Modal>);
}

// 表格里那一格
export function PwCell({ R, emp }) {
  if (!R.pw) return <span className="pwcell">••••••<button type="button" className="pwcell-eye" aria-label="看密码" onClick={(e) => { e.stopPropagation(); R.open(); }}><Eye size={16} /></button></span>;
  const x = R.pw[emp.id];
  if (!x) return <span className="muted small">先填工号</span>;
  if (!x.has_password) return <span className="muted small">还没设</span>;
  if (!x.password) return <span className="muted small">以前设的看不到，重设一次</span>;
  return <span className="mono">{x.password}</span>;
}

// 名单（谁能看密码）
export function PwViewers({ onClose }) {
  const { org, role, toast } = useApp();
  const [rows, setRows] = useState(null);
  const load = useCallback(() => call(role, `select * from app.pw_viewer_list($1)`, [org]).then(setRows).catch(() => setRows([])), [org, role]);
  useEffect(() => { load(); }, [load]);
  const set = async (u, on) => { try { await call(role, `select app.pw_viewer_set($1,$2,$3)`, [org, u, on]); load(); toast('已改'); } catch (e) { toast(friendlyError(e), 'err'); } };
  const clear = async (u) => { try { await call(role, `select app.pw_clear_pin($1,$2)`, [org, u]); load(); toast('已清掉，他下次看密码时重新设'); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title="谁能看员工密码" onClose={onClose} footer={<><span className="grow" /><button type="button" className="btn" onClick={onClose}>关闭</button></>}>
      <div className="stack">
        <div className="small muted">只列中方岗位、有工号账号的人。勾上的人才有「密码」这一列，各自设自己的二级密码。</div>
        {(rows || []).map((r) => <div key={r.user_id} className="row" style={{ gap: 10, alignItems: 'center' }}>
          <label className="row" style={{ gap: 6, flex: 1 }}><input type="checkbox" checked={r.on_list} onChange={() => set(r.user_id, !r.on_list)} /><b>{r.name}</b></label>
          <span className="small muted">{r.on_list ? (r.has_pin ? '已设二级密码' : '还没设二级密码') : ''}</span>
          {r.on_list && r.has_pin && <button type="button" className="btn sm ghost" onClick={() => clear(r.user_id)}>帮他清掉二级密码</button>}
        </div>)}
        {rows && !rows.length && <div className="small muted">没有别的中方账号。波哥有了工号账号后会出现在这里。</div>}
      </div>
    </Modal>);
}
