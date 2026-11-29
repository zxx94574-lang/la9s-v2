// 11-29 542：像手机打开 App 一样——点哪里，弹窗 / 侧边档案 / 新建的页面就从那里放大出来
// 全局记住最近一次按下的位置；弹层一出来（700 毫秒内有按下）就以那个点为原点放大
let last = null;
if (typeof window !== 'undefined' && !window.__la9sZoom) {
  window.__la9sZoom = true;
  document.addEventListener('pointerdown', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    last = { x: e.clientX, y: e.clientY, t: performance.now(), page: !!t?.closest('.new-menu, .msheet, .linkbtn, .d2-card, [data-zoom]') };
  }, true);
  // 从「新建」菜单 / 手机底部卡片跳到新页面：整页从点的地方放大
  window.addEventListener('hashchange', () => {
    if (!last?.page || performance.now() - last.t > 900) return;
    const tap = last; last = null;
    requestAnimationFrame(() => { const m = document.querySelector('main.content'); if (m) zoomFrom(m, tap); });
  });
}
const reduce = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
export function zoomFrom(el, tap = last) {
  if (!el || !tap || performance.now() - tap.t > 900 || reduce()) return false;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return false;
  const ox = Math.max(0, Math.min(r.width, tap.x - r.left)); const oy = Math.max(0, Math.min(r.height, tap.y - r.top));
  el.style.transformOrigin = `${ox}px ${oy}px`;
  el.classList.remove('zoom-open'); void el.offsetWidth; el.classList.add('zoom-open');
  const done = () => { el.classList.remove('zoom-open'); el.style.transformOrigin = ''; el.removeEventListener('animationend', done); };
  el.addEventListener('animationend', done);
  return true;
}
