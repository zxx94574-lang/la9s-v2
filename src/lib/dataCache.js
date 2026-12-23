// 12-16 Frank：换页面要等很久 —— 每进一页所有数都重新向服务器要一遍（服务器在法兰克福，一来一回 0.2–0.5 秒，一页十几句）。
// 这里记住每页上一次取到的数：再进这一页先把上次的立刻显示出来，同时在后台取新的，到了就换上。
// 换账号 / 以别人身份看 / 退出登录 → 全清，绝不把上一个人的数给下一个人看。
// 保险：① 同一页上两处写法、条件一模一样，取回来的却不一样（= 其实是两样东西）→ 这个 key 永远不存；② 弹窗 / 侧边档案里的不存（NoCache）。
const M = new Map(); const MAX = 500; const BAN = new Set();
// 627 (12-16 Frank「点哪页就是哪页」)：再存一份到本机磁盘（IndexedDB）—— 关了网页、第二天再开也立刻有数。
// D = 磁盘上读回来还没解开的（用到才解，开机不卡）；scope = 登录人 | 以谁的身份看，对不上整库清掉。
const D = new Map(); let db = null; let scopeNow = ''; const dirty = new Set(); let timer = null;
const WEEK = 7 * 864e5;
const idb = (mode, fn) => new Promise((res) => { if (!db) return res(null); try { const tx = db.transaction('kv', mode); const r = fn(tx.objectStore('kv')); tx.oncomplete = () => res(r?.result ?? null); tx.onerror = tx.onabort = () => res(null); } catch { res(null); } });
export async function openDisk(scope) {
  scopeNow = `v3|${scope || ''}`;   // 12-17：v2 = 清掉旧的（里面有被存坏的 Map）
  if (typeof indexedDB === 'undefined') return;
  try {
    db = await new Promise((res, rej) => { const o = indexedDB.open('la9s-dc', 1); o.onupgradeneeded = () => o.result.createObjectStore('kv'); o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error); });
    const was = await idb('readonly', (st) => st.get('~scope'));
    if (was !== scopeNow) { await idb('readwrite', (st) => { st.clear(); st.put(scopeNow, '~scope'); }); return; }
    const [keys, vals] = await Promise.all([idb('readonly', (st) => st.getAllKeys()), idb('readonly', (st) => st.getAll())]);
    const now = Date.now();
    (keys || []).forEach((k, i) => { const v = vals[i]; if (k !== '~scope' && v && typeof v.s === 'string' && now - v.t < WEEK && !M.has(k)) D.set(k, v); });
  } catch { db = null; }
}
// 12-17 事故：取回来的数里有 Map（经营总览 owners）→ JSON 存成 {}，第二天读回来 .get 不是函数，整页报错。
// 12-22：Map / Set 存成带记号的样子、读回来还原（以前直接不存，所以经营总览每次开网页都要重新等）。
// 日期 / 函数 / 类实例 / 自带 ~m ~s 记号的一律不存磁盘（内存里那份照旧）。
const BAD = Symbol('bad');
const enc = (v, d = 0) => {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : BAD;
  if (typeof v !== 'object' || d > 40) return BAD;
  const arr = (a) => { const o = []; for (const x of a) { const e = enc(x, d + 1); if (e === BAD) return BAD; o.push(e); } return o; };
  if (Array.isArray(v)) return arr(v);
  if (v instanceof Map) { const e = arr([...v].map(([a, b]) => [a, b === undefined ? null : b])); return e === BAD ? BAD : { '~m': e }; }
  if (v instanceof Set) { const e = arr([...v]); return e === BAD ? BAD : { '~s': e }; }
  const pr = Object.getPrototypeOf(v); if (pr !== Object.prototype && pr !== null) return BAD;
  const o = {};
  for (const k in v) { if (k === '~m' || k === '~s') return BAD; if (v[k] === undefined) continue; const e = enc(v[k], d + 1); if (e === BAD) return BAD; o[k] = e; }
  return o;
};
export const packJson = (v) => { const e = enc(v); return e === BAD ? null : JSON.stringify(e); };
export const unpackJson = (s) => JSON.parse(s, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? (v['~m'] ? new Map(v['~m']) : v['~s'] ? new Set(v['~s']) : v) : v));
const flush = () => {
  timer = null; const ks = [...dirty]; dirty.clear(); if (!db || !ks.length) return;
  const rows = [];
  for (const k of ks) { const e = M.get(k); if (!e) continue; try { const str = packJson(e.v); if (str && str.length < 3e6) rows.push([k, { s: str, t: e.t }]); } catch { /* 存不了的不存 */ } }
  idb('readwrite', (st) => { rows.forEach(([k, v]) => st.put(v, k)); });
};
const fromDisk = (k) => { const d = D.get(k); if (!d) return false; D.delete(k); try { M.set(k, { v: unpackJson(d.s), t: d.t, who: null }); return true; } catch { return false; } };
export const dcGet = (k) => (k && !BAN.has(k) && (M.has(k) || fromDisk(k)) ? M.get(k).v : undefined);
export const dcSet = (k, v, who) => {
  if (!k || BAN.has(k)) return;
  const p = M.get(k);
  // 后台预取（who.warm）和真页面同时取到的不比：带「现在几点」的数本来就会差一点
  if (p && p.who && who && p.who !== who && !p.who.warm && !who.warm && Date.now() - p.t < 8000 && p.v !== v) {
    let same = false; try { same = JSON.stringify(p.v) === JSON.stringify(v); } catch { same = false; }
    if (!same) { BAN.add(k); M.delete(k); idb('readwrite', (st) => { st.delete(k); }); return; }
  }
  M.delete(k); M.set(k, { v, t: Date.now(), who }); if (M.size > MAX) M.delete(M.keys().next().value);
  D.delete(k); dirty.add(k); if (!timer) timer = setTimeout(flush, 800);
};
export const setDiskScope = (scope) => { scopeNow = `v3|${scope || ''}`; };
export const setDiskView = (va) => { scopeNow = `v3|${scopeNow.split('|')[1] || ''}|${va || ''}`; };
export const clearDataCache = () => { M.clear(); D.clear(); dirty.clear(); idb('readwrite', (st) => { st.clear(); st.put(scopeNow, '~scope'); }); };
export const dcKey = (fn, deps, page) => {
  try { return `${page || (typeof location !== 'undefined' ? location.hash.split('?')[0] : '')}|${String(fn)}|${JSON.stringify(deps)}`; } catch { return null; }
};
