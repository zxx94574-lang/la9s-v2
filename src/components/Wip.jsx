// 12-03 Frank：填一项存一项，不要草稿箱。每人每种单子（报价 / 拜访 / 询单 / 回访）只有一张「没填完的」：
// 走开、断网、手机没电 → 下次点进来还是那个界面接着填；没填完不能开新的，要么填完提交，要么作废（写原因）。
// 存两份：这台手机 / 电脑上马上存（断网也不丢），服务器上停手 0.8 秒存一次（换手机也能接着填）。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { q, call, myUid } from '../db/client.js';
import { useApp, Modal } from './ui.jsx';
import { OptNote } from './Opts.jsx';
import { regBase } from '../lib/optRegistry.js';
import { friendlyError } from '../lib/format.js';

const LK = (kind, uid) => `la9s.wip.${kind}.${uid || 'me'}`;
const VOID = ['客户不要了', '填错了，重新开一张', '先做别的急单', '客户改主意了'];
regBase('wip_void', () => VOID);
export const WIP_NAME = { quote: '订单', visit: '拜访', inquiry: '询单', call: '回访' };

// blank(v) = true 时不存（打开了什么都没填）
export function useWip(kind, init, blank) {
  const { org, role } = useApp();
  const uid = myUid(role);
  const [st, setSt] = useState({ v: init, at: null, loaded: false, resumed: false, offline: false });
  const timer = useRef(null); const last = useRef(null); const pushRef = useRef(null); const blankRef = useRef(blank); blankRef.current = blank;
  // 打开：服务器的和本机的取新的那份
  useEffect(() => {
    let alive = true;
    let local = null; try { local = JSON.parse(localStorage.getItem(LK(kind, uid)) || 'null'); } catch { /* ignore */ }
    q(`select data, updated_at from app.form_wip where org_id = $1 and user_id = $2 and kind = $3`, [org, uid, kind]).catch(() => []).then(([r]) => {
      if (!alive) return;
      // 本机留着的 = 还没传上服务器的（传上去就删），比服务器那份新 → 用它，并马上补传
      const pick = local || (r?.data ? { v: r.data, t: new Date(r.updated_at).getTime() } : null);
      setSt(pick ? { v: { ...init, ...pick.v }, at: pick.t, loaded: true, resumed: true, offline: pick === local } : { v: init, at: null, loaded: true, resumed: false, offline: false });
      if (local) { last.current = local.v; pushRef.current?.(local.v); }
    });
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org, uid, kind]);
  const push = useCallback((v) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      call(role, `select app.wip_save($1,$2,$3) as at`, [org, kind, JSON.stringify(v)])
        .then(() => { if (last.current === v) { try { localStorage.removeItem(LK(kind, uid)); } catch { /* ignore */ } setSt((s) => ({ ...s, at: Date.now(), offline: false })); } })
        .catch(() => setSt((s) => ({ ...s, offline: true })));
    }, 800);
  }, [org, role, kind, uid]);
  pushRef.current = push;
  // 网回来了把本机那份补上去
  useEffect(() => { const f = () => { if (last.current) push(last.current); }; window.addEventListener('online', f); return () => window.removeEventListener('online', f); }, [push]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const set = useCallback((patch) => setSt((s) => {
    const v = typeof patch === 'function' ? patch(s.v) : { ...s.v, ...patch };
    if (blankRef.current?.(v)) return { ...s, v };
    last.current = v;
    try { localStorage.setItem(LK(kind, uid), JSON.stringify({ t: Date.now(), v })); } catch { /* 存不下（照片太大）就只靠服务器 */ }
    push(v);
    return { ...s, v };
  }), [kind, uid, push]);
  // 提交成功 / 作废：两份都清掉
  const clear = useCallback(async (reason) => {
    clearTimeout(timer.current); last.current = null;
    try { localStorage.removeItem(LK(kind, uid)); } catch { /* ignore */ }
    await call(role, `select app.wip_clear($1,$2,$3)`, [org, kind, reason || null]).catch((e) => { if (reason) throw e; });
    setSt({ v: init, at: null, loaded: true, resumed: false, offline: false });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org, role, kind, uid]);
  return { ...st, set, clear };
}

const hm = (t) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
// 表单顶上一条：自动保存状态 + 作废
export function WipBar({ w, kind, what, onVoid }) {
  const { toast } = useApp();
  const [open, setOpen] = useState(false); const [reason, setReason] = useState('');
  if (!w.loaded || (!w.at && !w.resumed)) return null;
  const go = async () => {
    if (!reason.trim()) return toast('写一下为什么作废', 'err');
    try { await w.clear(reason.trim()); onVoid?.(); toast(`这张${WIP_NAME[kind]}已作废，可以开新的了`); setOpen(false); setReason(''); } catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <div className={`wipbar${w.offline ? ' off' : ''}`}>
      <span>{w.resumed ? `接着上次没填完的${WIP_NAME[kind]}${what ? `（${what}）` : ''}` : '填一项存一项'}</span>
      <span className="muted small">{w.offline ? '没网：先存在这台手机上，有网自动补上' : w.at ? `${hm(w.at)} 已自动保存` : ''}</span>
      <span className="grow" />
      <button type="button" className="btn sm ghost" onClick={() => setOpen(true)}>作废这张</button>
      {open && <Modal risk="yellow" title={`作废这张没填完的${WIP_NAME[kind]}`} onClose={() => setOpen(false)}
        footer={<><button type="button" className="btn" onClick={() => setOpen(false)}>先不动</button><button type="button" className="btn primary" onClick={go}>作废</button></>}>
        <div className="stack"><div className="small">作废后这张填的东西清掉，才能开新的。原因会记在操作记录里。</div>
          <OptNote optKey="wip_void" title="作废没填完的单子的原因" options={VOID} value={reason} onChange={setReason} /></div>
      </Modal>}
    </div>);
}
