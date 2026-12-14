// 622 (Frank 12-14)：型号 / 编码 / 通用机型 的统一搜法 —— 全站选货、报价、询单、下单端都用这一个。
// 忽略大小写、空格、横杠、点、中英文括号、斜杠；打几个词 = 每个词都要包含（「infinix smart8」「8pro」「x6525b」都能出）。
// 通用性那一栏原样存（「infinix Smart8（X6525B）」），搜的时候拆不拆都行。
const KEEP = new WeakMap();
export const tightU = (s) => String(s ?? '').normalize('NFKC').toUpperCase().replace(/[\s\-_.·/\\()（）[\]【】,，、;；:：+'"’]+/g, '');
export const words = (q) => String(q ?? '').normalize('NFKC').trim().split(/\s+/).map(tightU).filter(Boolean);
const hay = (p) => {
  let h = KEEP.get(p);
  if (h === undefined) { h = { own: tightU([p.model, p.code, p.variant, p.kingdee_code].filter(Boolean).join('|')), shared: (p.shared_models || []).map((s) => [s, tightU(s)]) }; KEEP.set(p, h); }
  return h;
};
// 这个物料搜得到吗（每个词都要在 型号 / 编码 / 区分 / 通用性 里出现）
export function prodHit(p, q) {
  const ws = Array.isArray(q) ? q : words(q); if (!ws.length) return true;
  const h = hay(p); const all = h.own + '|' + h.shared.map((x) => x[1]).join('|');
  return ws.every((w) => all.includes(w));
}
// 是不是靠通用性搜到的：返回命中的那几条（原样写法），好在结果里写「通用：…」
export function compatHits(p, q) {
  const ws = Array.isArray(q) ? q : words(q); if (!ws.length) return [];
  const h = hay(p); if (ws.every((w) => h.own.includes(w))) return [];
  return h.shared.filter(([, t]) => ws.some((w) => t.includes(w) && !h.own.includes(w))).map((x) => x[0]);
}
// 通用性列表：命中的排前面
export const hitFirst = (list, q) => { const ws = words(q); if (!ws.length || !list?.length) return list || []; const hit = (s) => ws.some((w) => tightU(s).includes(w)); return [...list.filter(hit), ...list.filter((s) => !hit(s))]; };
// 排序：型号开头就是搜的词的最前，型号 / 编码里有的其次，只靠通用性搜到的最后
export const hitRank = (p, q) => { const ws = words(q); if (!ws.length) return 0; const m = tightU(p.model); const h = hay(p); return m.startsWith(ws[0]) ? 3 : ws.every((w) => h.own.includes(w)) ? 2 : 1; };
