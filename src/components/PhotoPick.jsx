// 651（12-23 Frank）：手机上选货看图 —— 种类 → 品牌 → 卡片（库存从多到少），点图放大，卡片上直接加减数量。
// 照片：物料照片（0178 product_photos）；还没拍的先画一张该种类的示意图、上面写型号，中方 / 仓库点开就能拍一张换上。
// 所有用 ModelPicker 的地方（新订单 / 改报价 / 追加 / 询单 / 拜访 / 回访 / FOB / 物资申请）手机上自动有「看图选货」。
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { q, call } from '../db/client.js';
import { useApp } from './ui.jsx';
import CatFilter, { useCatPrefs } from './CatFilter.jsx';
import { AvailPill } from './DocPeek.jsx';
import { useBackClose } from '../lib/backStack.js';
import { prodHit, words, hitRank, compatHits } from '../lib/compat.js';
import { brandName, byBrand } from '../lib/brand.js';
import { hasAny } from '../lib/domain.js';
import { money, friendlyError } from '../lib/format.js';

const availOf = (p) => (p.stock || []).reduce((a, s) => a + Number(s.on_hand) - Number(s.reserved), 0);
const rank = (p) => (p.band ? { ok: 1e6, low: 1e5, none: 0 }[p.band] || 0 : 0) + availOf(p);

// ── 照片：先问一次「哪些物料有照片」，再按屏幕上露出来的那几张取小图；取过的记住 ──
const cache = { org: null, ids: null, p: null, thumb: new Map() }; const subs = new Set();
const ping = () => subs.forEach((f) => f());
function loadIds(org) {
  if (cache.org !== org) { cache.org = org; cache.ids = null; cache.thumb.clear(); cache.p = q(`select product_id from app.product_photos where org_id = $1`, [org]).then((r) => { cache.ids = new Set(r.map((x) => x.product_id)); ping(); }).catch(() => { cache.ids = new Set(); }); }
}
let queue = new Set(); let timer = null;
function want(id) {
  if (cache.thumb.has(id)) return; cache.thumb.set(id, ''); queue.add(id);
  clearTimeout(timer); timer = setTimeout(() => { const ids = [...queue]; queue = new Set(); q(`select product_id, thumb from app.product_photos where product_id = any($1::uuid[])`, [`{${ids.join(',')}}`]).then((r) => { r.forEach((x) => cache.thumb.set(x.product_id, x.thumb)); ping(); }).catch(() => ids.forEach((i) => cache.thumb.delete(i))); }, 60);
}
function useThumb(id) {
  const { org } = useApp(); const [, up] = useState(0); const ref = useRef(null);
  useEffect(() => { const f = () => up((x) => x + 1); subs.add(f); loadIds(org); return () => subs.delete(f); }, [org]);
  const has = !!cache.ids?.has(id);
  useEffect(() => { if (!has || cache.thumb.has(id) || !ref.current) return undefined; const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); want(id); } }, { rootMargin: '300px' }); io.observe(ref.current); return () => io.disconnect(); }, [has, id]);
  return [ref, has ? cache.thumb.get(id) || '' : '', has];
}

// 没照片时的示意图：按种类画个样子，型号写在上面
const KIND = [[/LCD|屏/i, 'lcd'], [/BACK|COVER|盖|壳/i, 'back'], [/BATT|电池/i, 'bat'], [/CHARG|小板|尾插/i, 'chg'], [/FPC|排线|指纹/i, 'fpc'], [/主板|BOARD|电子/i, 'board'], [/耳机/i, 'ear']];
const kindOf = (cat) => (KIND.find(([re]) => re.test(cat || '')) || [0, 'box'])[1];
function Art({ p }) {
  const k = kindOf(p.category); const m = String(p.model || ''); const fs = m.length > 11 ? 9 : m.length > 7 ? 11.5 : 15; const T = (y, fill = '#fff') => <text x="60" y={y} textAnchor="middle" fontSize={fs} fontWeight="700" fill={fill}>{m.length > 16 ? m.slice(0, 15) + '…' : m}</text>;
  return (
    <svg viewBox="0 0 120 90" className="pk-art" aria-hidden="true">
      {k === 'lcd' && <><rect x="26" y="8" width="68" height="74" rx="8" fill="#1b2638" /><rect x="29" y="11" width="62" height="68" rx="5" fill="#2c5fb8" /><path d="M29 60l62-34v53H29z" fill="#3f78d6" opacity=".55" /><circle cx="60" cy="16" r="1.8" fill="#0d1524" />{T(50)}</>}
      {k === 'back' && <><rect x="26" y="8" width="68" height="74" rx="11" fill="#5d7a9c" /><rect x="32" y="14" width="22" height="24" rx="6" fill="#48627f" /><circle cx="39" cy="21" r="3.6" fill="#1b2638" /><circle cx="39" cy="31" r="3.6" fill="#1b2638" /><circle cx="48" cy="26" r="2.2" fill="#dfe8f3" />{T(60)}</>}
      {k === 'bat' && <><rect x="24" y="14" width="72" height="62" rx="6" fill="#2f3c4e" /><rect x="50" y="8" width="20" height="8" rx="2" fill="#d59a2b" /><rect x="24" y="24" width="72" height="10" fill="#e0a733" />{T(54)}<text x="60" y="68" textAnchor="middle" fontSize="8" fill="#b8c4d4">Li-ion</text></>}
      {k === 'chg' && <><path d="M18 30h84v26H74v16H46V56H18z" fill="#1d6b4a" /><rect x="50" y="64" width="20" height="10" rx="4" fill="#c9d2dd" /><rect x="24" y="34" width="10" height="8" fill="#0f4630" /><rect x="84" y="34" width="12" height="8" fill="#0f4630" />{T(50)}</>}
      {k === 'fpc' && <><path d="M20 24h30c14 0 8 42 24 42h26" fill="none" stroke="#c98322" strokeWidth="13" /><rect x="12" y="16" width="18" height="16" rx="2" fill="#8a5a14" /><rect x="90" y="58" width="18" height="16" rx="2" fill="#8a5a14" />{T(88, '#0d1b2e')}</>}
      {k === 'board' && <><rect x="20" y="12" width="80" height="66" rx="5" fill="#1a5c8c" /><rect x="30" y="20" width="22" height="18" fill="#0d2f48" /><rect x="64" y="20" width="26" height="12" fill="#0d2f48" />{T(60)}</>}
      {k === 'ear' && <><rect x="36" y="22" width="48" height="42" rx="18" fill="#e4eaf2" stroke="#9fb0c5" strokeWidth="2" /><path d="M36 42h48" stroke="#9fb0c5" strokeWidth="2" />{T(82, '#0d1b2e')}</>}
      {k === 'box' && <><path d="M60 10l36 16v34L60 78 24 60V26z" fill="#c9d6e8" /><path d="M24 26l36 16 36-16M60 42v36" fill="none" stroke="#8fa3bf" strokeWidth="2" />{T(88, '#0d1b2e')}</>}
    </svg>);
}
export function ProductPic({ p, onClick, className = '' }) {
  const [ref, src] = useThumb(p.id);
  return <span ref={ref} className={`pk-pic ${className}`} role={onClick ? 'button' : undefined} aria-label={onClick ? `放大看 ${p.model}` : undefined} onClick={onClick}>{src ? <img src={src} alt={p.model} loading="lazy" /> : <Art p={p} />}</span>;
}

const shrink = async (file, max, qual) => {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
  const s = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', qual);
};

// 点图放大：大图（再点一下放大两倍，能两指放大）+ 完整信息 + 拍一张换上
export function BigPic({ p, tier, showPrice, onClose, foot, noStock }) {
  const { role, toast } = useApp(); const [src, setSrc] = useState(''); const [zoom, setZoom] = useState(false); const [busy, setBusy] = useState(false); const file = useRef(null);
  const canShoot = hasAny(role, ['admin', 'manager', 'picker']);
  useBackClose(true, onClose);
  useEffect(() => { let on = true; if (cache.ids?.has(p.id)) q(`select photo from app.product_photos where product_id = $1`, [p.id]).then((r) => on && setSrc(r[0]?.photo || '')).catch(() => {}); return () => { on = false; }; }, [p.id]);
  const take = async (f) => {
    if (!f) return; if (!f.type?.startsWith('image/')) return toast('请放入图片', 'err'); setBusy(true);
    try { const [th, big] = [await shrink(f, 260, 0.62), await shrink(f, 1000, 0.72)]; await call(role, `select app.set_product_photo($1,$2,$3)`, [p.id, th, big]); (cache.ids ||= new Set()).add(p.id); cache.thumb.set(p.id, th); setSrc(big); ping(); toast(`${p.model} 的照片换好了，大家都看得到`); }
    catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  return createPortal(
    <div className="pk-big" role="dialog" aria-label={p.model}>
      <div className="pk-big-h"><b>{p.model}</b><span className="muted small">{p.category} · {brandName(p)}</span><span className="grow" /><button type="button" className="msheet-x" aria-label="关闭" onClick={onClose}>✕</button></div>
      <div className={`pk-big-p ${zoom ? 'zoom' : ''}`} onClick={() => src && setZoom(!zoom)}>{src ? <img src={src} alt={p.model} /> : <ProductPic p={p} />}</div>
      <div className="pk-big-b">
        {!src && !cache.ids?.has(p.id) && <div className="small muted">这是示意图，还没拍实物照片。</div>}
        <div className="pk-kv"><span>编码</span><b className="mono">{p.code}</b></div>
        {p.variant && <div className="pk-kv"><span>区分</span><b>{p.variant}</b></div>}
        {!noStock && <div className="pk-kv"><span>库存</span><b><AvailPill {...(p.band ? { band: p.band } : { n: availOf(p) })} pid={p.id} /></b></div>}
        {showPrice && tier && <div className="pk-kv"><span>单价</span><b>{money(p.prices?.[tier])} XOF</b></div>}
        {(p.shared_models || []).length > 0 && <div className="pk-kv"><span>通用</span><b className="pk-sh">{p.shared_models.join(' / ')}</b></div>}
      </div>
      <div className="pk-big-f">{canShoot && <button type="button" className="btn" disabled={busy} onClick={() => file.current.click()}>{busy ? '上传中…' : src ? '📷 换照片' : '📷 拍一张'}</button>}{foot}
        <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { take(e.target.files[0]); e.target.value = ''; }} /></div>
    </div>, document.body);
}

// 找货 / 复检 / 追加的每一行前面的小图：点图放大看实物（不算打勾），点别处才是打勾
export function TickPic({ l }) {
  const [big, setBig] = useState(false); if (!l.product_id) return null;
  const p = { ...l, id: l.product_id, shared_models: l.shared_models || [], stock: [] };
  return <><ProductPic p={p} className="tick-pic" onClick={(e) => { e.stopPropagation(); e.preventDefault(); setBig(true); }} />{big && <span onClick={(e) => e.stopPropagation()}><BigPic p={p} noStock onClose={() => setBig(false)} /></span>}</>;
}

export function Stepper({ value, onChange, onZero }) {
  const n = Number(value) || 0;
  return <span className="pk-step" onClick={(e) => e.stopPropagation()}><button type="button" aria-label="减一" onClick={() => (n <= 1 && onZero ? onZero() : onChange(String(Math.max(0, n - 1))))}>−</button>
    <input inputMode="numeric" value={value ?? ''} aria-label="数量" onFocus={(e) => e.target.select()} onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))} /><button type="button" aria-label="加一" onClick={() => onChange(String(n + 1))}>＋</button></span>;
}

// qtyOf / onQty 有 = 卡片上直接改数量（订单类）；没有 = 点一下选中 / 取消（询单、拜访等，数量在外面填）
export default function PickSheet({ catalog, categories, tier, showPrice, picked, qtyOf, onPick, onUnpick, onQty, onClose, extra }) {
  const cp = useCatPrefs(); const [cat, setCat] = useState(''); const [brand, setBrand] = useState(''); const [text, setText] = useState(''); const [lim, setLim] = useState(40); const [big, setBig] = useState(null);
  const body = useRef(null);
  useBackClose(true, onClose);
  const base = useMemo(() => (cp.hidden.length ? catalog.filter((p) => !cp.hidden.includes(p.category_id)) : catalog), [catalog, cp.hidden]);
  const present = useMemo(() => new Set(base.map((x) => x.category_id)), [base]);
  const T = text.trim().toUpperCase();
  const inCat = useMemo(() => { const ws = words(T); return base.filter((p) => (!cat || p.category_id === cat) && prodHit(p, ws)); }, [base, cat, T]);
  const groups = useMemo(() => { const g = byBrand(inCat, rank); if (T) for (const x of g) x.list.sort((a, b) => hitRank(b, T) - hitRank(a, T) || rank(b) - rank(a)); return g; }, [inCat, T]);
  const shown = brand ? groups.filter((g) => g.brand === brand) : groups;
  useEffect(() => { if (brand && !groups.some((g) => g.brand === brand)) setBrand(''); }, [groups, brand]);
  useEffect(() => { setLim(40); body.current?.scrollTo(0, 0); }, [cat, brand, T]);
  const total = shown.reduce((a, g) => a + g.list.length, 0);
  const onScroll = useCallback((e) => { const el = e.currentTarget; if (el.scrollTop + el.clientHeight > el.scrollHeight - 900) setLim((l) => (l < total ? l + 40 : l)); }, [total]);
  const ids = [...(picked || [])]; const pcs = qtyOf ? ids.reduce((a, id) => a + (Number(qtyOf(id)) || 0), 0) : 0;
  const add = (p) => { if (picked?.has(p.id)) { if (!onQty) onUnpick?.(p); } else onPick(p); };
  const act = (p) => (picked?.has(p.id) ? (onQty ? <Stepper value={qtyOf(p.id)} onChange={(v) => onQty(p, v)} onZero={() => onUnpick?.(p)} /> : <button type="button" className="pk-add on" onClick={() => onUnpick?.(p)}>✓ 已选</button>)
    : <button type="button" className="pk-add" onClick={() => add(p)}>＋ 加</button>);
  let left = lim;
  return createPortal(
    <div className="pksheet" role="dialog" aria-label="看图选货">
      <div className="pksheet-h">
        <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}><input className="in grow" placeholder="⌕ 型号 / 编码 / 通用机型" value={text} onChange={(e) => setText(e.target.value)} />{text && <button type="button" className="btn sm" onClick={() => setText('')}>清空</button>}<button type="button" className="msheet-x" aria-label="关闭" onClick={onClose}>✕</button></div>
        <CatFilter categories={categories} value={cat} only={present} onChange={(v) => { setCat(v); setBrand(''); }} />
        {groups.length > 1 && <div className="pk-brands"><button type="button" className={!brand ? 'on' : ''} onClick={() => setBrand('')}>全部品牌</button>{groups.map((g) => <button type="button" key={g.brand} className={brand === g.brand ? 'on' : ''} onClick={() => setBrand(brand === g.brand ? '' : g.brand)}>{g.brand} <i>{g.list.length}</i></button>)}</div>}
      </div>
      <div className="pksheet-b" ref={body} onScroll={onScroll}>
        {shown.map((g) => { if (left <= 0) return null; const ls = g.list.slice(0, left); left -= ls.length; return (
          <section key={g.brand}><h3>{g.brand} <span>{g.list.length} 个型号</span></h3>
            <div className="pk-grid">{ls.map((p) => { const hit = T ? compatHits(p, T) : []; return (
              <div key={p.id} className={`pk-card ${picked?.has(p.id) ? 'on' : ''}`}>
                <ProductPic p={p} onClick={() => setBig(p)} />
                <span className="pk-av"><AvailPill {...(p.band ? { band: p.band } : { n: availOf(p) })} /></span>
                <button type="button" className="pk-t" onClick={() => add(p)}><b>{p.model}</b><small>{p.category}{p.variant ? ` · ${p.variant}` : ''}</small>{hit.length > 0 && <small className="blue-t">通用：{hit[0]}</small>}
                  {showPrice && <span className="pk-pr">{tier ? <>{money(p.prices?.[tier])} <i>XOF</i></> : <i>先选客户看价</i>}</span>}</button>
                {act(p)}
              </div>); })}</div></section>); })}
        {!total && <div className="empty">没有匹配的。客户要的我们没有？关掉这里，点「＋ 没建档的型号」记下来。</div>}
        {lim < total && <div className="small muted" style={{ textAlign: 'center', padding: 12 }}>往下滑还有 {total - lim} 个</div>}
      </div>
      <div className="pksheet-f"><span className="grow">{ids.length ? <>已选 <b>{ids.length}</b> 个型号{onQty ? <> · <b>{pcs}</b> 片</> : null}</> : <span className="muted">点图看大图，点「＋ 加」选货</span>}</span>{extra}<button type="button" className="btn primary lg" onClick={onClose}>选好了</button></div>
      {big && <BigPic p={big} tier={tier} showPrice={showPrice} onClose={() => setBig(null)} foot={act(big)} />}
    </div>, document.body);
}
