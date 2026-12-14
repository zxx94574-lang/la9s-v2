// 622：通用性导入 —— 纯函数，给「编码甄别 → 通用性」拖文件用，也给金蝶采购订单导入时顺手带上（0168 app.compat_import）。
// ① 金蝶「采购订单列表」：表头里有「物料编码」「物料兼容性」→ 每个编码一条兼容性原文（同一编码多行取最长的那条）
// ② 「通用机型表」：表头一行里有一组或几组「型号 | 通用机型 | 亮度」；型号格是合并的（下面几行空着），通用机型一行一条，原样留着
const S = (v) => (v == null ? '' : String(v).trim());

export function compatFromPoRows(rows) {
  const hi = rows.findIndex((r) => (r || []).some((c) => S(c) === '物料兼容性') && (r || []).some((c) => S(c) === '物料编码'));
  if (hi < 0) return null;
  const h = rows[hi].map(S); const ic = h.indexOf('物料兼容性'); const im = h.indexOf('物料编码');
  const m = new Map();
  for (const r of rows.slice(hi + 1)) {
    const code = S(r?.[im]); const t = S(r?.[ic]); if (!code || !t) continue;
    if (!m.has(code) || t.length > m.get(code).length) m.set(code, t);
  }
  return [...m].map(([code, compat]) => ({ code, compat }));
}

export function compatFromTableRows(rows) {
  let hi = -1; const heads = [];
  for (let i = 0; i < Math.min(rows.length, 8) && hi < 0; i++) {
    (rows[i] || []).forEach((c, j) => { if (S(c) === '型号' && S(rows[i][j + 1]).includes('通用')) heads.push(j); });
    if (heads.length) hi = i;
  }
  if (hi < 0) return null;
  const groups = [];
  for (const j of heads) {
    let cur = null;
    for (const r of rows.slice(hi + 1)) {
      const k = S(r?.[j]); const n = S(r?.[j + 1]);
      if (k === '型号') { cur = null; continue; }   // 中间又出现一行表头
      if (k) { cur = { key: k, entries: [] }; groups.push(cur); }
      if (n && cur && n !== '通用机型') cur.entries.push(n);
    }
  }
  return groups.filter((g) => g.key && (g.entries.length || /全通/.test(g.key)));
}

// 一个工作簿（每张表的二维数组）→ { kd, groups }
export function compatFromBook(sheets) {
  const kd = []; const groups = [];
  for (const rows of sheets) { const a = compatFromPoRows(rows); if (a) { kd.push(...a); continue; } const b = compatFromTableRows(rows); if (b) groups.push(...b); }
  return { kd, groups };
}
