// 手机推送（Frank 12-10）：这台设备开了以后，关着网页也能收到 指令 / 等批 / 新报价 这些提醒。
// 只在服务器版（la9s.com）上有；本机演示版没有发送端。
// iPhone：要先用 Safari「分享 → 添加到主屏幕」，从主屏幕图标打开以后才能开（苹果的规定，iOS 16.4 以上）。
import React, { useEffect, useState } from 'react';
import { call, SERVER } from '../db/client.js';
import { useApp } from './ui.jsx';
import { getLang } from '../lib/i18n.js';
import { friendlyError } from '../lib/format.js';

export const VAPID_PUBLIC = 'BKr4L1Tbpp0cEcIBqCstsW8ee512i85GO5xkOOfeKb3AfKsm99TyejjwJp-aWCBD6hRuGShCBhQubuBJzSFnrtw';
const supported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent || '');
const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
const b64 = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...r].map((c) => c.charCodeAt(0))); };

export async function swReady() {
  if (!SERVER || !supported()) return null;
  try { return await navigator.serviceWorker.register('/sw.js'); } catch { return null; }
}
// 开着网页时点了提醒：跳到对应页面
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener?.('message', (e) => { const u = e.data?.la9sGo; if (u) { try { const x = new URL(u); location.hash = x.hash || '#/todo'; } catch { /* */ } } });
}

// 状态：off = 没开 / on = 开了 / denied = 浏览器里被拒了 / ios = 要先加到主屏幕 / no = 这个浏览器不支持 / demo = 本机演示版
export function usePush() {
  const { org, role, toast } = useApp();
  const [st, setSt] = useState('…'); const [busy, setBusy] = useState(false);
  const check = async () => {
    if (!SERVER) return setSt('demo');
    if (!supported()) return setSt(isIos() && !standalone() ? 'ios' : 'no');
    if (Notification.permission === 'denied') return setSt('denied');
    const reg = await swReady(); const sub = reg && (await reg.pushManager.getSubscription());
    setSt(sub ? 'on' : 'off');
  };
  useEffect(() => { check(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const on = async () => {
    setBusy(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { setSt(perm === 'denied' ? 'denied' : 'off'); return; }
      const reg = await swReady(); if (!reg) throw new Error('这个浏览器开不了');
      await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(VAPID_PUBLIC) }));
      await call(role, `select app.push_subscribe($1,$2,$3,$4)`, [org, JSON.stringify(sub.toJSON()), getLang(), navigator.userAgent.slice(0, 200)]);
      setSt('on'); toast('提醒开好了：这台设备关着网页也能收到');
    } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  const off = async () => {
    setBusy(true);
    try {
      const reg = await swReady(); const sub = reg && (await reg.pushManager.getSubscription());
      if (sub) { await call(role, `select app.push_unsubscribe($1)`, [sub.endpoint]).catch(() => {}); await sub.unsubscribe(); }
      setSt('off'); toast('这台设备不再收提醒');
    } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  const test = async () => { try { await call(role, `select app.push_test($1)`, [org]); toast('发了一条试试，几秒内会弹出来'); } catch (e) { toast(friendlyError(e), 'err'); } };
  return { st, busy, on, off, test };
}

const HINT = {
  ios: 'iPhone 要先把系统加到主屏幕：用 Safari 打开 la9s.com → 下面的「分享」按钮 → 「添加到主屏幕」，然后从主屏幕的 LA&9S 图标打开，再回这里开。',
  denied: '这个浏览器拒绝过通知。要在浏览器设置里把 la9s.com 的「通知」改成允许，再回来点开启。',
  no: '这个浏览器收不了提醒。手机用 Chrome（安卓）或从主屏幕打开（iPhone），电脑用 Chrome / Edge。',
  demo: '本机演示版没有推送，只有 la9s.com 上能开。',
};
// 「我的」里的一行
export function PushLine() {
  const p = usePush();
  return <div className="me-line" style={{ alignItems: 'flex-start' }}><span>手机提醒</span>
    <div style={{ textAlign: 'right', minWidth: 0 }}>
      {p.st === 'on' ? <div className="row" style={{ gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}><span className="pill green">这台设备已开</span><button type="button" className="btn sm ghost" onClick={p.test}>试一下</button><button type="button" className="btn sm ghost" disabled={p.busy} onClick={p.off}>关掉</button></div>
        : p.st === 'off' ? <button type="button" className="btn sm primary" disabled={p.busy} onClick={p.on}>{p.busy ? '处理中…' : '开启'}</button>
          : HINT[p.st] ? <div className="small muted" style={{ maxWidth: 260 }}>{HINT[p.st]}</div> : <span className="muted small">…</span>}
    </div></div>;
}
// 待办顶上：还没开的提醒一次（点「以后再说」7 天内不再出现）
export function PushNudge() {
  const p = usePush();
  const [hide, setHide] = useState(() => { try { return Number(localStorage.getItem('la9s.push.later') || 0) > Date.now(); } catch { return false; } });
  if (hide || !['off', 'ios'].includes(p.st)) return null;
  const later = () => { try { localStorage.setItem('la9s.push.later', String(Date.now() + 7 * 864e5)); } catch { /* */ } setHide(true); };
  return <div className="push-nudge"><b>开启手机提醒</b><span className="small">{p.st === 'ios' ? HINT.ios : '有指令、要你批的事、新报价时，手机会弹提醒，不用一直开着网页。'}</span>
    <span className="grow" />{p.st === 'off' && <button type="button" className="btn sm primary" disabled={p.busy} onClick={p.on}>{p.busy ? '处理中…' : '开启'}</button>}
    <button type="button" className="btn sm ghost" onClick={later}>以后再说</button></div>;
}
