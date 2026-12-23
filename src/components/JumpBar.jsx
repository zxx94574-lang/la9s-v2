// 651（12-23 Frank）：长页面顶上的小按钮 —— 点一下直接到那一块，滑到哪亮到哪；放在 .pagehead 里跟着冻结。
// items = [{ id, l, n?, tone?, open? }]（id = 页面里那一块的元素 id；open = 先展开再跳）；或 auto = 选择器，自己认页面里的标题
import React, { useEffect, useRef, useState } from 'react';
const headBottom = () => { const b = document.querySelector('.content .pagehead')?.getBoundingClientRect(); return b ? b.height + (document.querySelector('header.top')?.offsetHeight || 0) : 60; };
export default function JumpBar({ items: given, auto }) {
  const [found, setFound] = useState([]); const [cur, setCur] = useState(''); const bar = useRef(null); const hold = useRef(0); const rest = useRef(null);   // 点了哪个就亮哪个，自己再滑开 40 像素才重新认（最后几块短，滑不到顶）
  // 652：顺序跟着页面上真的摆放顺序走（中方在「配置看板」里挪了板块，这里跟着变；隐藏掉的不出）
  const [seq, setSeq] = useState(null); const gk = given ? given.map((x) => x.id).join() : '';
  useEffect(() => { if (!gk) return undefined; const scan = () => { const ids = gk.split(',').map((id) => document.getElementById(id)).filter(Boolean).sort((a, b) => (a.compareDocumentPosition(b) & 4 ? -1 : 1)).map((e) => e.id).join(); setSeq((o) => (o === ids ? o : ids)); }; scan(); const t = setInterval(scan, 1000); return () => clearInterval(t); }, [gk]);
  const items = given ? (seq ? seq.split(',').map((id) => given.find((x) => x.id === id)).filter(Boolean) : given) : found;
  useEffect(() => {
    if (!auto) return undefined;
    const scan = () => { const xs = [...document.querySelectorAll(auto)].map((h, i) => { const box = h.closest('section, .card') || h; if (!box.id) box.id = 'jb-' + i; return { id: box.id, l: (h.childNodes[0]?.textContent || h.textContent || '').trim().replace(/[（(·:：].*$/, '').slice(0, 8) }; }).filter((x) => x.l); setFound((o) => (JSON.stringify(o) === JSON.stringify(xs) ? o : xs)); };
    scan(); const t = setInterval(scan, 1500); return () => clearInterval(t);
  }, [auto]);
  const key = items.map((x) => x.id).join();
  useEffect(() => {
    const on = () => { if (Date.now() < hold.current) return; if (rest.current === 'set') rest.current = window.scrollY; if (rest.current !== null && Math.abs(window.scrollY - rest.current) < 40) return; rest.current = null; if ( document.documentElement.classList.contains('layer-lock')) return; const y = headBottom() + 60; let c = items[0]?.id;
      for (const it of items) { const el = document.getElementById(it.id); if (el && el.getBoundingClientRect().height && el.getBoundingClientRect().top <= y) c = it.id; }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) c = [...items].reverse().find((it) => document.getElementById(it.id)?.getBoundingClientRect().height)?.id || c;
      setCur(c || ''); };
    on(); window.addEventListener('scroll', on, { passive: true }); return () => window.removeEventListener('scroll', on);
  }, [key]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const b = bar.current?.querySelector('.on'); if (b) bar.current.scrollTo({ left: b.offsetLeft - bar.current.clientWidth / 2 + b.offsetWidth / 2, behavior: 'smooth' }); }, [cur]);
  const jump = (it) => { it.open?.(); setCur(it.id); hold.current = Date.now() + 1300; rest.current = 'set';
    const to = () => { const el = document.getElementById(it.id); if (el) window.scrollTo({ top: Math.max(0, window.scrollY + el.getBoundingClientRect().top - headBottom() - 8), behavior: 'smooth' }); };
    setTimeout(to, it.open ? 80 : 0); setTimeout(() => { const el = document.getElementById(it.id); if (el && Math.abs(el.getBoundingClientRect().top - headBottom() - 8) > 24) to(); }, 650); setTimeout(() => { if (rest.current === 'set') rest.current = window.scrollY; }, 1310); };   // 第一下滑的时候标题条会变矮，停下来再对准一次
  if (items.length < 2) return null;
  return <nav className="jumpbar" ref={bar} aria-label="跳到这一块">{items.map((it) => <button type="button" key={it.id} className={cur === it.id ? 'on' : ''} onClick={() => jump(it)}>{it.l}{it.n > 0 && <i className={it.tone || 'red'}>{it.n}</i>}</button>)}</nav>;
}
