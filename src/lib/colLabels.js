// 12-04 Frank：表头 ▾ →「修改列名」：中方改列名，全公司看到一样；中文改好，英 / 法按已有词表自动配上（配不上的自己补）。
// 存 org_settings 'col_labels' = { 表id: { 列key: { zh, en, fr } } }；读进来后把新词登记进翻译词表，切到英 / 法自动换。
import { useEffect, useState } from 'react';
import { q, call } from '../db/client.js';
import { addTerms, tAll } from './i18n.js';

let CACHE = null; let LOADING = null; const subs = new Set();
const register = (all) => { const m = {}; for (const g of Object.values(all || {})) for (const v of Object.values(g || {})) if (v?.zh && (v.en || v.fr)) m[v.zh] = [v.en || v.zh, v.fr || v.en || v.zh]; addTerms(m); };
export function loadColLabels(org, force) {
  if (CACHE && !force) return Promise.resolve(CACHE);
  if (LOADING && !force) return LOADING;
  LOADING = q(`select value from app.org_settings where org_id = $1 and key = 'col_labels'`, [org]).then(([r]) => { CACHE = r?.value || {}; register(CACHE); subs.forEach((f) => f(CACHE)); return CACHE; }).catch(() => (CACHE = {}));
  return LOADING;
}
export function useColLabels(org, gridId) {
  const [all, setAll] = useState(CACHE);
  useEffect(() => { subs.add(setAll); loadColLabels(org).then(setAll); return () => subs.delete(setAll); }, [org]);
  return (all || {})[gridId] || {};
}
// 12-04：是否为必填（蓝底）也存在这里：{ req: true / false }，不动列名
export async function saveColReq(role, org, gridId, key, req) {
  const [r] = await q(`select value from app.org_settings where org_id = $1 and key = 'col_labels'`, [org]);
  const cur = r?.value || {}; const g = { ...(cur[gridId] || {}) };
  g[key] = { ...(g[key] || {}), req };
  const next = { ...cur, [gridId]: g };
  await call(role, `select app.set_org_setting($1,'col_labels',$2)`, [org, JSON.stringify(next)]);
  CACHE = next; subs.forEach((f) => f(CACHE));
}
// 12-04 Frank：这一列哪些岗位看不到 —— { hide: ['sales', ...] }（中方永远看得到）
export async function saveColHide(role, org, gridId, key, hide) {
  const [r] = await q(`select value from app.org_settings where org_id = $1 and key = 'col_labels'`, [org]);
  const cur = r?.value || {}; const g = { ...(cur[gridId] || {}) };
  g[key] = { ...(g[key] || {}), hide: hide.length ? hide : undefined };
  const next = { ...cur, [gridId]: g };
  await call(role, `select app.set_org_setting($1,'col_labels',$2)`, [org, JSON.stringify(next)]);
  CACHE = next; subs.forEach((f) => f(CACHE));
}
export async function saveColLabel(role, org, gridId, key, val) {
  const [r] = await q(`select value from app.org_settings where org_id = $1 and key = 'col_labels'`, [org]);
  const cur = r?.value || {}; const g = { ...(cur[gridId] || {}) };
  const keep = g[key]?.req;
  if (val) g[key] = { ...val, ...(keep != null ? { req: keep } : {}) }; else if (keep != null) g[key] = { req: keep }; else delete g[key];
  const next = { ...cur, [gridId]: g };
  await call(role, `select app.set_org_setting($1,'col_labels',$2)`, [org, JSON.stringify(next)]);
  CACHE = next; register(CACHE); subs.forEach((f) => f(CACHE));
}
// 中文 → 英 / 法：整句在词表里就用；不在就按「- / · 、 空格 （）」拆开一段段配，配不上的那段原样留着（返回 miss 提示要补）
export function guessLabel(zh) {
  const s = String(zh || '').trim(); if (!s) return { en: '', fr: '', miss: [] };
  const whole = tAll(s); if (whole.length) return { en: whole[0], fr: whole[1], miss: [] };
  const parts = s.split(/(\s*[-/·、|（）()]\s*|\s+)/); const miss = [];
  const tr = (i) => parts.map((p, k) => { if (k % 2) return p.trim() ? ` ${p.trim().replace('（', '(').replace('）', ')')} ` : ' '; if (!p) return ''; const d = tAll(p); if (!d.length) { if (/[一-鿿]/.test(p) && !miss.includes(p)) miss.push(p); return p; } return d[i]; }).join('').replace(/\s+/g, ' ').trim();
  return { en: tr(0), fr: tr(1), miss };
}
