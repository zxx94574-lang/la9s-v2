// 653（12-29 Frank：币种 + 全数 / 简写 是全局的，放在日期那一行，一个小按钮，一切换整页一起变，全站一套）
// 存在本机 la9s.mv，所有页面共用。看某一个月的数时（经营总览选了一个月）用那个月的「结账汇率」换币种，没填就用现在的记账汇率。
import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { q, call } from '../db/client.js';
import { money } from '../lib/format.js';
import { useApp, useData } from './ui.jsx';

const KEY = 'la9s.mv'; const CURS = ['XOF', 'CNY', 'USD']; const N = (v) => Number(v || 0);
const load = () => { try { const v = JSON.parse(localStorage.getItem(KEY) || '{}'); return { cur: CURS.includes(v.cur) ? v.cur : 'XOF', short: v.short !== false }; } catch { return { cur: 'XOF', short: true }; } };
let S = { ...load(), ym: null, ps: null, close: {}, hosts: 0 }; const subs = new Set();
const put = (p) => { S = { ...S, ...p }; subs.forEach((f) => f()); };
const sub = (f) => { subs.add(f); return () => subs.delete(f); };
export const useMV = () => useSyncExternalStore(sub, () => S);
export const setMV = (p) => { put(p); try { localStorage.setItem(KEY, JSON.stringify({ cur: S.cur, short: S.short })); } catch { /* 记不住就算了 */ } };
export const setMVMonth = (from, to) => { const ym = from && to && from.slice(0, 7) === to.slice(0, 7) ? from.slice(0, 7) : null; if (ym !== S.ym) put({ ym }); };
// 现在生效的汇率：{ cny: 1 人民币 = ? 西法, usd: 1 美元 = ? 西法, closed: 是不是那个月的结账汇率 }
export const rateNow = (s = S) => { const c = s.ym ? s.close?.[s.ym] : null; return c ? { cny: N(c.cny), usd: N(c.usd), closed: true } : { cny: N(s.ps?.rmb_per_xof) ? 1 / N(s.ps.rmb_per_xof) : 0, usd: N(s.ps?.xof_per_usd), closed: false }; };
export const conv = (xof, cur, s = S) => { if (cur === 'XOF') return N(xof); const r = rateNow(s); const k = cur === 'CNY' ? r.cny : r.usd; return k ? N(xof) / k : 0; };
export function fmtMV(v, cur, short) {
  if (v == null || Number.isNaN(Number(v))) return '—';
  v = Number(v); if (Math.abs(v) < 0.005) v = 0; if (!short) return money(v, cur);
  const a = Math.abs(v);
  if (a >= 1e6) return `${(v / 1e6).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (a >= 1e4) return `${(v / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  return Math.round(v).toLocaleString('en-US');
}
// 页面里现成的西法金额 → 按现在选的币种和写法显示。组件里要先调一次 useMV()，切换时才会跟着重画
export const mvx = (xof) => fmtMV(conv(xof, S.cur), S.cur, S.short);
export const curNow = () => S.cur;

// 汇率取一次放进全局；任何用到换币种的地方调一下
export function useMVRates() {
  const { org, tick } = useApp();
  const { data } = useData(() => Promise.all([q(`select rmb_per_xof, xof_per_usd from app.price_settings where org_id = $1`, [org]), q(`select value from app.org_settings where org_id = $1 and key = 'close_rates'`, [org])]), [org, tick]);
  useEffect(() => { if (data) put({ ps: data[0]?.[0] || null, close: data[1]?.[0]?.value || {} }); }, [data]);
  const s = useMV();
  return useCallback((xof, cur) => conv(xof, cur, s), [s]);
}

export function MoneyBtn() {
  const { org, role, toast, refresh } = useApp(); const s = useMV(); useMVRates();
  const [open, setOpen] = useState(false); const box = useRef(null); const [f, setF] = useState(null);
  useEffect(() => { S.hosts += 1; put({}); return () => { S.hosts -= 1; put({}); }; }, []);
  useEffect(() => { if (!open) return undefined; const k = (e) => { if (e.key === 'Escape') setOpen(false); }; const c = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    window.addEventListener('keydown', k); document.addEventListener('pointerdown', c); return () => { window.removeEventListener('keydown', k); document.removeEventListener('pointerdown', c); }; }, [open]);
  const r = rateNow(s); const ym = s.ym; const admin = role === 'admin' || role === 'finance';
  const save = async () => { try { await call(role, `select app.close_rate_set($1,$2::date,$3,$4)`, [org, `${ym}-01`, f.cny, f.usd]); toast(`${ym} 的结账汇率已存`); setF(null); refresh(); } catch (e) { toast(String(e.message || e).replace(/^[A-Z_]+: /, ''), 'err'); } };
  return (
    <span className="mv" ref={box}>
      <button type="button" className="btn mv-b" aria-expanded={open} aria-label={`金额显示：${s.cur}，${s.short ? '简写' : '完整数字'}`} onClick={() => setOpen(!open)}><b>{s.cur}</b><span>{s.short ? '简' : '全'}</span></button>
      {open && <div className="mv-pop" role="dialog" aria-label="金额怎么显示">
        <div className="mv-l">币种（整页一起换）</div>
        <div className="al-seg mv-seg">{CURS.map((c) => <button type="button" key={c} className={s.cur === c ? 'on' : ''} onClick={() => setMV({ cur: c })}>{c}</button>)}</div>
        <div className="mv-l">数字写法</div>
        <div className="al-seg mv-seg"><button type="button" className={s.short ? 'on' : ''} onClick={() => setMV({ short: true })}>简写 1.2M</button><button type="button" className={s.short ? '' : 'on'} onClick={() => setMV({ short: false })}>完整 1,200,000</button></div>
        <div className="mv-r">{r.closed ? <b>{ym} 结账汇率</b> : <b>{ym ? `${ym} 还没定结账汇率，先按现在的` : '现在的记账汇率'}</b>}<span>1 CNY = {r.cny ? r.cny.toFixed(2) : '—'} XOF</span><span>1 USD = {r.usd ? r.usd.toFixed(2) : '—'} XOF</span>
          {admin && ym && !f && <button type="button" className="linkbtn" onClick={() => setF({ cny: r.cny ? r.cny.toFixed(2) : '', usd: r.usd ? r.usd.toFixed(2) : '' })}>{r.closed ? '改' : `定 ${ym} 的结账汇率`} ›</button>}</div>
        {f && <div className="mv-f"><label>1 CNY =<input className="in" inputMode="decimal" value={f.cny} onChange={(e) => setF({ ...f, cny: e.target.value })} />XOF</label><label>1 USD =<input className="in" inputMode="decimal" value={f.usd} onChange={(e) => setF({ ...f, usd: e.target.value })} />XOF</label>
          <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}><button type="button" className="btn sm" onClick={() => setF(null)}>取消</button><button type="button" className="btn sm primary" onClick={save}>存下</button></div></div>}
      </div>}
    </span>);
}
// 各段原来自己的开关：页面上已经有全局按钮就不再出；没有（比如单独打开的卡片）才出一个同样的小按钮
export function MoneyTog() { const s = useMV(); return s.hosts > 0 ? null : <MoneyBtn />; }
