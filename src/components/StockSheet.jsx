// 652（12-23 Frank）：库存清单出图 —— 不是把表格再印一遍，是一眼看清「仓库里还剩什么」：
//   封面 = 每个种类一块（几个型号、几片、哪几个牌子）；后面每个种类一套图，一种颜色，按品牌分栏，型号 + 片数。
//   一键「隐藏数量」→ 变成「有货清单」，按字母排（不按多少排，免得看顺序猜出数量），能直接发给客户。
//   图上只有 logo、种类、品牌、型号、片数、日期；没有价格、成本、编码、库位、任何联系方式。
// 谁能用：权限总表「库存清单出图」，默认只有中方。
import React, { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from './ui.jsx';
import { useBackClose } from '../lib/backStack.js';
import { byBrand } from '../lib/brand.js';
import { paginate, stockKinds } from '../lib/stockSheet.js';
import { qty, today, friendlyError } from '../lib/format.js';
const LOGO_FULL = './la9s-logo.png';

const W = { fr: { stock: 'STOCK ENTREPÔT', avail: 'MODÈLES DISPONIBLES', m: 'modèles', p: 'pcs', other: 'AUTRES', cont: 'suite' }, en: { stock: 'WAREHOUSE STOCK', avail: 'AVAILABLE MODELS', m: 'models', p: 'pcs', other: 'OTHERS', cont: 'cont.' }, zh: { stock: '仓库库存', avail: '有货清单', m: '个型号', p: '片', other: '其他', cont: '续' } };
export default function StockSheet({ rows, onClose }) {
  const { toast } = useApp(); const [hide, setHide] = useState(false); const [lang0, setLang] = useState(null); const lang = lang0 || (hide ? 'fr' : 'zh');   /* 自己看 = 中文；隐藏数量发客户 = 法语；点过语言就按点的 */ const [min, setMin] = useState('1'); const [off, setOff] = useState(null); const [busy, setBusy] = useState('');
  const box = useRef(null); useBackClose(true, onClose);
  const w = W[lang]; const all = useMemo(() => stockKinds(rows, Number(min) || 1), [rows, min]);
  const isOff = (k) => (off ? off.has(k) : /[\u4e00-\u9fff]/.test(k));   // 未分类 / 辅料 / 物资默认不进图
  const kinds = all.filter((k) => !isOff(k.cat));
  const sheets = useMemo(() => kinds.map((k) => { const gs = byBrand(k.list, (x) => x.n); if (hide) gs.forEach((g) => g.list.sort((a, b) => a.model.localeCompare(b.model, 'en', { numeric: true }))); return { ...k, brands: gs, pages: paginate(gs) }; }), [all, off, hide]);   // eslint-disable-line react-hooks/exhaustive-deps
  const total = 1 + sheets.reduce((a, s) => a + s.pages.length, 0);
  const Head = ({ kind, page, of }) => <div className={`ss-h kt-${kind ? kind.key : 'all'}`}><span className="ss-logo"><img src={LOGO_FULL} alt="" /></span><div><b>{kind ? kind.cat : hide ? w.avail : w.stock}</b><small>{kind ? `${hide ? w.avail : w.stock} · ${qty(kind.list.length)} ${w.m}${hide ? '' : ` · ${qty(kind.n)} ${w.p}`}` : `${qty(sheets.reduce((a, s) => a + s.list.length, 0))} ${w.m}${hide ? '' : ` · ${qty(sheets.reduce((a, s) => a + s.n, 0))} ${w.p}`}`}</small></div><em>{today().split('-').reverse().join('/')}{of > 1 && <i>{page} / {of}</i>}</em></div>;
  const name = (b) => (b === '其他' ? w.other : b);
  const shots = () => [...box.current.querySelectorAll('.ss-page')];
  // 预览是缩小的（zoom），直接拍会带着缩小的比例：先原样复制一份到屏幕外，按 1080 宽拍
  const shoot = async (el) => {
    const { toBlob } = await import('html-to-image'); const host = document.createElement('div'); host.className = 'ss-shot'; const c = el.cloneNode(true); host.appendChild(c); document.body.appendChild(host);
    try { await Promise.all([...c.querySelectorAll('img')].map((i) => i.decode?.().catch(() => {}))); return await toBlob(c, { pixelRatio: 1.6, backgroundColor: '#fff' }); } finally { host.remove(); }
  };
  const fname = (el) => `${hide ? 'disponible' : 'stock'}-${el.dataset.name}-${today()}.png`;
  const down = (blob, n) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = n; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); };
  const copy = async (e) => { const el = e.currentTarget.closest('.ss-wrap').querySelector('.ss-page'); setBusy('正在出图…'); try { const b = await shoot(el); try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': b })]); toast('图片已复制，去 WhatsApp 粘贴'); } catch { down(b, fname(el)); toast('这个浏览器不能直接复制，已下载'); } } catch (er) { toast('出图失败：' + friendlyError(er), 'err'); } finally { setBusy(''); } };
  const every = async () => {
    try {
      const files = []; const els = shots();
      for (let i = 0; i < els.length; i += 1) { setBusy(`正在出第 ${i + 1} / ${els.length} 张…`); files.push(new File([await shoot(els[i])], fname(els[i]), { type: 'image/png' })); }
      if (/Android|iPhone|iPad/i.test(navigator.userAgent) && navigator.canShare?.({ files })) { try { await navigator.share({ files }); return; } catch (er) { if (er?.name === 'AbortError') return; } }
      for (const f of files) { down(f, f.name); await new Promise((r) => { setTimeout(r, 250); }); } toast(`${files.length} 张图都下载好了`);
    } catch (er) { toast('出图失败：' + friendlyError(er), 'err'); } finally { setBusy(''); }
  };
  return createPortal(
    <div className="ss" role="dialog" aria-label="库存清单出图">
      <div className="ss-top">
        <div className="ss-r1"><b>库存清单出图</b><span className="muted small">{total} 张</span><span className="grow" />
          <button type="button" className="btn primary" disabled={!!busy || !sheets.length} onClick={every}>{busy || '全部保存 / 分享'}</button><button type="button" className="msheet-x" aria-label="关闭" onClick={onClose}>✕</button></div>
        <div className="ss-r2"><button type="button" className={`ss-hide ${hide ? 'on' : ''}`} role="switch" aria-checked={hide} onClick={() => setHide(!hide)}><i />{hide ? '数量已隐藏（可以发客户）' : '隐藏数量'}</button>
          <span className="al-seg">{[['fr', 'FR'], ['en', 'EN'], ['zh', '中']].map(([k, l]) => <button type="button" key={k} className={lang === k ? 'on' : ''} onClick={() => setLang(k)}>{l}</button>)}</span>
          <label className="small">至少 <select className="in" value={min} onChange={(e) => setMin(e.target.value)}>{['1', '5', '10', '20', '50'].map((x) => <option key={x}>{x}</option>)}</select> 片才列</label></div>
        <div className="ss-k">{all.map((k) => <button type="button" key={k.cat} aria-pressed={!isOff(k.cat)} className={`kt kt-${k.key} ${isOff(k.cat) ? 'off' : ''}`} onClick={() => { const n = new Set(off || all.filter((x) => isOff(x.cat)).map((x) => x.cat)); n.has(k.cat) ? n.delete(k.cat) : n.add(k.cat); setOff(n); }}>{k.cat} {k.list.length}</button>)}</div>
      </div>
      <div className="ss-b" ref={box}>
        {!sheets.length ? <div className="empty">没有可以列的货：上面点一个种类</div> : <>
          <div className="ss-wrap"><div className="ss-page" data-name="total"><Head />
            <div className="ss-cov">{sheets.map((s) => <div key={s.cat} className={`ss-ck kt-${s.key}`}><div className="ss-ct"><b>{s.cat}</b><span>{qty(s.list.length)}<small> {w.m}</small></span>{!hide && <span>{qty(s.n)}<small> {w.p}</small></span>}</div>
              <div className="ss-cb">{s.brands.slice(0, 8).map((b) => <span key={b.brand}>{name(b.brand)}<b>{hide ? b.list.length : qty(b.n)}</b></span>)}</div></div>)}</div></div><button type="button" className="btn sm ss-cp" onClick={copy}>⧉ 复制这张</button></div>
          {sheets.flatMap((s) => s.pages.map((pg, i) => <div className="ss-wrap" key={s.cat + i}><div className="ss-page" data-name={`${s.cat.replace(/\W+/g, '_')}-${i + 1}`}><Head kind={s} page={i + 1} of={s.pages.length} />
            <div className={`ss-cols kt-${s.key} ${hide ? 'noq' : ''}`}>{pg.map((c, j) => <div key={j}>{c.map((x, n) => (x.list === undefined && x.model === undefined ? <h4 key={n}>{name(x.brand)}<small>{x.cont ? w.cont : x.n}</small></h4> : <p key={n}><span>{x.model}</span>{!hide && <b className={x.n < 10 ? 'few' : ''}>{qty(x.n)}</b>}</p>))}</div>)}</div></div><button type="button" className="btn sm ss-cp" onClick={copy}>⧉ 复制这张</button></div>))}
        </>}
      </div>
    </div>, document.body);
}
