// 617：型号 → 本型号 + 通用型号（每张表的智能搜索用；一个公司只取一次）
import { q } from '../db/client.js';
const cache = new Map();
const T = (s) => String(s || '').toUpperCase().replace(/[\s\-_./·]+/g, '');
export function loadModelIndex(org) {
  if (!org) return Promise.resolve(null);
  if (!cache.has(org)) cache.set(org, q(`select model, shared_models from app.products where org_id = $1 and model is not null`, [org]).then((rows) => {
    const by = new Map();   // 紧凑写法 → { model, all:Set }
    const get = (m) => { const k = T(m); if (!by.has(k)) by.set(k, { model: String(m).toUpperCase(), all: new Set([String(m).toUpperCase()]) }); return by.get(k); };
    for (const r of rows || []) { const a = get(r.model); for (const s of r.shared_models || []) { if (!s) continue; a.all.add(String(s).toUpperCase()); get(s).all.add(String(r.model).toUpperCase()); } }
    return (w) => { const x = by.get(T(w)); return x ? { model: x.model, all: [...x.all] } : null; };
  }).catch(() => { cache.delete(org); return null; }));
  return cache.get(org);
}
