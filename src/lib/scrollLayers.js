// 11-26 Frank：界面分层 —— 在上层（侧栏、弹窗、下拉、底部卡片、点中的表格）里上下滑，只滑这一层；
// 这一层滑到头了也不许带着后面的页面动。滑外面才滑页面。
// 11-30 Frank（平板上侧栏打开着却滑不动、反而滑了右边内容）重做，三层保险：
//  ① 一次手势一开始就定下归谁：第一下移动就判断（以前要动够 2px 才判断，iPad 上浏览器这时已经开始滚后面的页面，之后再拦也拦不住）；
//     判定这一层不让滚 → 这一整次手势都拦住，中途不会突然「漏」到后面去。
//  ② 有盖住页面的上层（弹窗、侧边档案、手机侧栏、底部卡片、搜索）打开时，后面的页面整个锁住（body 固定在原位，关掉回到原来的位置）。
//  ③ 每一层自己都是滚动容器、`overscroll-behavior: contain`，高度用「看得见的屏幕高」(dvh)，iPad 地址栏占掉的那截不会让侧栏底下的入口够不着。
// 页面自己滑到底 / 顶也不再弹、不再带动外面（`overscroll-behavior: none`），手机上也不会误下拉刷新把正在填的东西刷掉。
export const LAYERS = '.side, .scrim, .overlay, .menu, .per-menu, .msheet, .dp-pop, .cell-pop, .ask-veil, .tw-on, .drawer, .drawer-scrim, .pe-body, .pe-win, .mnav, .top, .rsheet, .rsheet-veil, .slot-sheet, .slot-veil, .pksheet, .pk-big, .ss';
// 盖住页面的上层：开着时后面的页面锁住不动
const COVERS = '.overlay, .drawer-scrim, .msheet, .ask-veil, .scrim, .rsheet-veil, .slot-veil, .pksheet, .pk-big, .ss';

const canScroll = (el, dy) => {
  const st = getComputedStyle(el); if (!/(auto|scroll|overlay)/.test(st.overflowY)) return false;
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  return dy < 0 ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1;
};
// 事件落在某一层里：从手指下面往上找，这一层里（含这一层）有能往这个方向滚的就放行，没有就拦
function blockedIn(target, dy) {
  const layer = target?.closest?.(LAYERS);
  if (!layer) return document.querySelector(COVERS) ? 'cover' : false;   // 上层开着时点到外面（不在任何一层里）也不许滚后面
  if (!dy) return false;
  // 12-15：表格自己的滚动区内容没超出（几行的小明细）= 不算一层，照常滑页面
  if (layer.classList.contains('tw-on') && layer.scrollHeight <= layer.clientHeight + 1) return false;
  for (let el = target; el; el = el.parentElement) { if (canScroll(el, dy)) return false; if (el === layer) break; }
  return true;
}

// ② 后面的页面锁住：body 固定在当前位置（iOS Safari 只给 overflow:hidden 是锁不住的）
let lockY = null;
function syncLock() {
  const on = !!document.querySelector(COVERS);
  const b = document.body; if (!b) return;
  if (on && lockY === null) {
    lockY = window.scrollY || document.documentElement.scrollTop || 0;
    b.style.position = 'fixed'; b.style.top = `-${lockY}px`; b.style.left = '0'; b.style.right = '0'; b.style.width = '100%';
    document.documentElement.classList.add('layer-lock');
  } else if (!on && lockY !== null) {
    const y = lockY; lockY = null;
    b.style.position = ''; b.style.top = ''; b.style.left = ''; b.style.right = ''; b.style.width = '';
    document.documentElement.classList.remove('layer-lock');
    window.scrollTo(0, y);
  }
}

export function installScrollLayers() {
  let y0 = 0; let x0 = 0; let decided = null;   // 这一次手势：null 没定 / 'block' 拦 / 'pass' 放
  const wheel = (e) => { if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return; if (blockedIn(e.target, e.deltaY) && e.cancelable) e.preventDefault(); };
  const ts = (e) => { y0 = e.touches[0]?.clientY || 0; x0 = e.touches[0]?.clientX || 0; decided = null; };
  const tm = (e) => {
    if (e.touches.length !== 1) return;
    const y = e.touches[0].clientY; const x = e.touches[0].clientX; const dy = y0 - y; const dx = x0 - x;
    if (decided === null) {
      if (!dy && !dx) return;
      if (Math.abs(dx) > Math.abs(dy)) { decided = 'pass'; return; }   // 横着滑（表格左右、侧栏关闭手势）不管
      decided = blockedIn(e.target, dy) ? 'block' : 'pass';
    } else if (decided === 'pass') {
      // 这一层滚到头了还在往同一个方向拉：拦住，不让它带着后面动（Safari 老版本不认 overscroll-behavior）
      const step = y0 - y; y0 = y; x0 = x;
      if (step && blockedIn(e.target, step) === true && e.cancelable) e.preventDefault();
      return;
    }
    y0 = y; x0 = x;
    if (decided === 'block' && e.cancelable) e.preventDefault();
  };
  const te = () => { decided = null; };
  window.addEventListener('wheel', wheel, { passive: false });
  window.addEventListener('touchstart', ts, { passive: true });
  window.addEventListener('touchmove', tm, { passive: false });
  window.addEventListener('touchend', te, { passive: true });
  window.addEventListener('touchcancel', te, { passive: true });
  // 上层开 / 关时锁 / 解锁后面的页面
  const mo = new MutationObserver(() => syncLock());
  mo.observe(document.body, { childList: true, subtree: true });
  syncLock();
  return () => { window.removeEventListener('wheel', wheel); window.removeEventListener('touchstart', ts); window.removeEventListener('touchmove', tm); window.removeEventListener('touchend', te); window.removeEventListener('touchcancel', te); mo.disconnect(); syncLock(); };
}
