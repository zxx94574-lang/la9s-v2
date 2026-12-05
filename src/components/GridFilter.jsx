// 253 / 256 (Frank 11-12): 飞书多维表格式筛选 —— 一个筛选图标, 面板里一行一个条件 (字段 + 关系 + 值), 可叠加, 符合所有 / 任一;
// 选值的下拉: 第一行冻结搜索框, 点一下选中、再点取消, 可多选; 条件只影响自己 (存在本机这个岗位下); 筛选方案按个人存, 中方可推公司共用
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { q, call } from '../db/client.js';
import { useApp, useData, SortList, usePopBus, Assumed, Modal } from './ui.jsx';
import { saveColLabel, saveColHide, guessLabel } from '../lib/colLabels.js';
import { ROLES } from '../lib/domain.js';
import { friendlyError } from '../lib/format.js';

export const OPS_PICK = [['in', '等于（其中之一）'], ['not_in', '不等于'], ['contains', '包含'], ['not_contains', '不包含'], ['empty', '为空'], ['not_empty', '不为空']];
export const OPS_NUM = [['eq', '等于'], ['ne', '不等于'], ['gt', '大于'], ['lt', '小于'], ['between', '介于'], ['empty', '为空'], ['not_empty', '不为空']];
const NO_VAL = ['empty', 'not_empty'];
export const condReady = (f) => !!f.key && (NO_VAL.includes(f.op) || (['in', 'not_in'].includes(f.op) ? (f.vals || []).length > 0 : String(f.a ?? '') !== ''));
let SEQ = 1; export const newCond = (key = '', num = false) => ({ id: 'c' + Date.now() + (SEQ += 1), key, op: num ? 'gt' : 'in', a: '', b: '', vals: [] });
// 一格可能有几个值 (例: 一张单的机型「BF7 / BG6M」) → 拆开当选项
export const splitVals = (raw) => String(raw ?? '').split(/\s+\/\s+|\s*[、;]\s*/).map((x) => x.trim()).filter(Boolean);

function usePop(open, onClose) {
  const ref = useRef();
  useEffect(() => { if (!open) return undefined; const h = (e) => { if (ref.current && !ref.current.contains(e.target) && !e.target.closest?.('.gf-keep')) onClose(); }; const t = setTimeout(() => document.addEventListener('pointerdown', h), 0); return () => { clearTimeout(t); document.removeEventListener('pointerdown', h); }; }, [open]);   // eslint-disable-line react-hooks/exhaustive-deps
  return ref;
}
// 423 (Frank 11-19): 面板贴着点开它的那个东西出现 —— at = { left, top (= 触发点下沿), above (= 触发点上沿) };
// 量出面板自己多宽多高以后: 右边放不下往左挪, 下面放不下而上面放得下就翻到上面; 都放不下就贴着下沿、限高滚动. 手机上 CSS 统一居中.
export function usePlace(ref, at, deps = []) {
  const [pos, setPos] = useState({ left: at.left, top: at.top, ready: false });
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const vw = window.innerWidth, vh = window.innerHeight, w = el.offsetWidth, h = el.scrollHeight;
    const left = Math.max(8, Math.min(at.left, vw - w - 8));
    let top = at.top;
    if (top + h > vh - 8 && at.above != null && at.above - 6 - h >= 8 && at.above > vh - at.top) top = at.above - 6 - h;
    setPos({ left, top, ready: true });
  }, [at.left, at.top, at.above, ...deps]);   // eslint-disable-line react-hooks/exhaustive-deps
  return { position: 'fixed', left: pos.left, top: pos.top, zIndex: 400, maxHeight: `calc(100vh - ${Math.max(8, pos.top) + 12}px)`, visibility: pos.ready ? 'visible' : 'hidden' };
}
// 多选值: 搜索框冻结在最上面
export function ValuePick({ options, value = [], onChange, placeholder = '选值', tagOf }) {
  const tag = (v) => { const tn = tagOf?.(v); return tn ? <span className={`pill ${tn}`}>{v}</span> : <span>{v}</span>; };
  const [open, setOpen] = useState(false); const [t, setT] = useState(''); const [at, setAt] = useState(null); const btn = useRef();
  const ref = usePop(open, () => setOpen(false));
  const list = useMemo(() => { const u = t.trim().toUpperCase(); return options.filter((o) => !u || o.toUpperCase().includes(u)); }, [options, t]);
  const tog = (v) => onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  const show = () => { const r = btn.current.getBoundingClientRect(); const w = Math.max(240, r.width); setAt({ left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)), top: Math.min(r.bottom + 4, window.innerHeight - 340), width: w }); setOpen(true); };
  return (<>
    <button type="button" ref={btn} className={`gf-val ${value.length ? 'on' : ''}`} onClick={() => (open ? setOpen(false) : show())} title={value.join('、')}>
      {value.length === 0 ? <span className="muted">{placeholder}</span> : value.length <= 2 ? value.map((v) => <span key={v} className={`pill ${tagOf?.(v) || 'blue'}`}>{v}</span>) : <><span className="pill blue">{value[0]}</span><span className="pill blue">等 {value.length} 个</span></>}<span className="gf-caret">▾</span></button>
    {open && at && createPortal(
      <div className="menu gf-pick gf-keep" ref={ref} style={{ position: 'fixed', left: at.left, top: at.top, width: at.width, zIndex: 420 }}>
        <div className="gf-pick-search"><input className="in sm" autoFocus placeholder="⌕ 搜索" value={t} onChange={(e) => setT(e.target.value)} />
          <span className="small muted">{value.length ? `已选 ${value.length}` : `${list.length} 项`}</span>{value.length > 0 && <button type="button" className="btn sm ghost" onClick={() => onChange([])}>清空</button>}</div>
        <div className="gf-pick-list">{list.slice(0, 300).map((v) => <button type="button" key={v} className={`mi ${value.includes(v) ? 'focus' : ''}`} onClick={() => tog(v)}><span className="gf-check">{value.includes(v) ? '✓' : ''}</span>{tag(v)}</button>)}
          {!list.length && <div className="hint" style={{ padding: 8 }}>没有匹配的</div>}{list.length > 300 && <div className="hint" style={{ padding: 8 }}>还有 {list.length - 300} 项，再输几个字缩小范围</div>}</div>
      </div>, document.body)}
  </>);
}

export function FilterPanel({ at, cols, isNum, optionsOf, conds, setConds, any, setAny, onClose, schemes }) {
  const ref = usePop(true, onClose); usePopBus(true, onClose);
  const place = usePlace(ref, at, [conds.length]);
  const upd = (id, patch) => setConds(conds.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  const colOf = (k) => cols.find((c) => c.key === k);
  return createPortal(
    <div className="menu gf-panel gf-keep" ref={ref} style={place} data-for={at.forKey || undefined} onClick={(e) => e.stopPropagation()}>
      <div className="gf-head"><b>设置筛选条件</b><span className="grow" /><button type="button" className="btn sm ghost" onClick={onClose}>✕</button></div>
      <div className="gf-mode">符合以下 <select className="in sm" value={any ? 'any' : 'all'} onChange={(e) => setAny(e.target.value === 'any')}><option value="all">所有</option><option value="any">任一</option></select> 条件</div>
      <div className="gf-rows">{conds.map((f) => { const c = colOf(f.key); const num = c && isNum(c); const ops = num ? OPS_NUM : OPS_PICK; return (
        <div key={f.id} className="gf-row">
          <select className="in sm gf-col" value={f.key} onChange={(e) => { const nc = colOf(e.target.value); const n = nc && isNum(nc); upd(f.id, { key: e.target.value, op: n ? 'gt' : 'in', a: '', b: '', vals: [] }); }}>
            <option value="">选字段…</option>{cols.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
          <select className="in sm gf-op" value={f.op} disabled={!c} onChange={(e) => upd(f.id, { op: e.target.value })}>{ops.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <span className="gf-value">{!c || NO_VAL.includes(f.op) ? null : ['in', 'not_in'].includes(f.op) ? <ValuePick options={optionsOf(c)} tagOf={c.tagOf} value={f.vals || []} onChange={(v) => upd(f.id, { vals: v })} />
            : <><input className="in sm" value={f.a ?? ''} inputMode={num ? 'decimal' : undefined} placeholder={f.op === 'between' ? '从' : '输入'} onChange={(e) => upd(f.id, { a: e.target.value })} />{f.op === 'between' && <input className="in sm" value={f.b ?? ''} inputMode="decimal" placeholder="到" onChange={(e) => upd(f.id, { b: e.target.value })} />}</>}</span>
          <button type="button" className="gf-x" title="删掉这一行条件" onClick={() => setConds(conds.filter((x) => x.id !== f.id))}>✕</button>
        </div>); })}</div>
      <div className="gf-foot"><button type="button" className="btn sm" onClick={() => setConds([...conds, newCond()])}>＋ 添加条件</button>
        {conds.length > 0 && <button type="button" className="btn sm ghost" onClick={() => setConds([])}>全部清掉</button>}<span className="grow" />{schemes}</div>
    </div>, document.body);
}

// 筛选方案: 自己的存在本机 (这个岗位下), 可改名 / 拖动排序 / 置顶; 中方可以把自己的某个方案推成「公司共用」(所有人能用、不能改)
export function Schemes({ id, current, onApply, hideButton, openKey, anchor }) {
  const { org, role, toast, refresh } = useApp() || {};
  const key = `la9s.gs.${role}.${id}`;
  const [mine, setMine] = useState(() => { try { return JSON.parse(localStorage.getItem(key) || '[]'); } catch { return []; } });
  const [open, setOpen] = useState(false); const [name, setName] = useState(''); const [ren, setRen] = useState(null); const [del, setDel] = useState(null); const [at, setAt] = useState(null); const btn = useRef();
  const ref = usePop(open, () => setOpen(false)); usePopBus(open, () => setOpen(false));
  const shared = useData(async () => { if (!org) return []; const [r] = await q(`select value from app.org_settings where org_id = $1 and key = $2`, [org, 'filter_schemes:' + id]); return Array.isArray(r?.value) ? r.value.filter((s) => s.conds || s.groups) : []; }, [org, id]).data || [];
  const save = (next) => { setMine(next); try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* 存不了就只在这次有效 */ } };
  const sorted = [...mine].sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0));
  const share = async (s, on) => { try { const next = on ? [...shared.filter((x) => x.name !== s.name), { name: s.name, conds: s.conds, any: s.any, q: s.q, groups: s.groups || [] }] : shared.filter((x) => x.name !== s.name); await call(role, `select app.set_org_setting($1,$2,$3)`, [org, 'filter_schemes:' + id, JSON.stringify(next)]); toast(on ? `「${s.name}」已推给所有人` : `已取消共用「${s.name}」`); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  // 12-04：按钮收进表格右上角「⋯」里 —— 从那里点开（openKey 变一次 = 开一次），贴着「⋯」出现
  useEffect(() => { if (openKey) show(); }, [openKey]);   // eslint-disable-line react-hooks/exhaustive-deps
  const show = () => { const r = (hideButton ? anchor?.current : btn.current)?.getBoundingClientRect() || { left: 16, bottom: 120 }; setAt({ left: Math.max(8, Math.min(r.left, window.innerWidth - 348)), top: r.bottom + 4 }); setOpen(true); };
  useEffect(() => { if (openKey) show(); }, [openKey]);   // eslint-disable-line react-hooks/exhaustive-deps
  const has = (current.conds || []).some(condReady) || current.q || (current.groups || []).length;
  return (<>
    {!hideButton && <button type="button" ref={btn} className="btn sm gf-keep" onClick={() => (open ? setOpen(false) : show())}>☆ 筛选方案{mine.length + shared.length ? `（${mine.length + shared.length}）` : ''}</button>}
    {open && at && createPortal(
      <div className="menu gf-schemes gf-keep" ref={ref} style={{ position: 'fixed', left: at.left, top: at.top, width: 340, zIndex: 430 }}>
        {shared.length > 0 && <><div className="gf-sub">公司共用</div>{shared.map((s) => <div key={'s' + s.name} className="row" style={{ gap: 4 }}><button type="button" className="mi grow" onClick={() => { onApply(s); setOpen(false); }}><span>🏢 {s.name}</span></button>{role === 'admin' && <button type="button" className="btn sm ghost" title="取消共用" onClick={() => share(s, false)}>✕</button>}</div>)}</>}
        <div className="gf-sub">我的方案 <span className="muted">（拖动调顺序）</span></div>
        {!mine.length && <div className="hint" style={{ padding: 8 }}>还没有。先把筛选条件 / 分组选好，再在下面起个名字存起来；切换方案时筛选和分组一起恢复。</div>}
        <SortList items={sorted} keyOf={(s) => s.name} onChange={(next) => save(next)} render={(s) => (
          <div className="row" style={{ gap: 2, flex: 1, minWidth: 0 }}>
            {ren === s.name ? <input className="in sm" autoFocus defaultValue={s.name} style={{ flex: 1 }} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== s.name) save(mine.map((x) => (x.name === s.name ? { ...x, name: v } : x))); setRen(null); }} onKeyDown={(e) => e.key === 'Enter' && e.target.blur()} />
              : <button type="button" className="mi grow" style={{ minWidth: 0 }} onClick={() => { onApply(s); setOpen(false); }}><span>{s.pin ? '📌 ' : ''}{s.name}</span></button>}
            <button type="button" className="btn sm ghost" title={s.pin ? '取消置顶' : '置顶'} onClick={() => save(mine.map((x) => (x.name === s.name ? { ...x, pin: !x.pin } : x)))}>{s.pin ? '📌' : '📍'}</button>
            <button type="button" className="btn sm ghost" title="改名" onClick={() => setRen(s.name)}>✎</button>
            {role === 'admin' && <button type="button" className="btn sm ghost" title="推给所有人（公司共用）" onClick={() => share(s, true)}>🏢</button>}
            <button type="button" className="btn sm ghost" title="删除（删了找不回来，要再点一次确认）" onClick={() => (del === s.name ? (save(mine.filter((x) => x.name !== s.name)), setDel(null)) : setDel(s.name))}>{del === s.name ? <b style={{ color: '#b42318' }}>确认删？</b> : '🗑'}</button>
          </div>)} />
        <div className="row" style={{ gap: 6, padding: '8px 6px 4px', borderTop: '1px solid var(--line-2)' }}>
          <input className="in sm" style={{ flex: 1 }} placeholder={has ? '给现在的筛选 / 分组起个名字' : '先选好筛选条件或分组'} disabled={!has} value={name} onChange={(e) => setName(e.target.value)} />
          <button type="button" className="btn sm primary" disabled={!has || !name.trim()} onClick={() => { save([...mine.filter((x) => x.name !== name.trim()), { name: name.trim(), conds: (current.conds || []).filter(condReady), any: current.any, q: current.q, groups: current.groups || [] }]); setName(''); toast?.(`已存成方案「${name.trim()}」`); }}>存成方案</button></div>
      </div>, document.body)}
  </>);
}


// 362 (Frank 11-18): 分组面板 —— 和「设置筛选条件」同一种样子: ＋ 添加字段 → 选字段 → 一行一个字段 (多个 = 多级分组), 可删、可拖动调顺序、可选排序方向.
export const GROUP_MAX = 3;
export function GroupPanel({ at, cols, groups, setGroups, onClose, schemes, valuesOf }) {
  const ref = usePop(true, onClose); usePopBus(true, onClose);
  const used = new Set(groups.map((g) => g.key));
  const upd = (i, patch) => setGroups(groups.map((g, j) => (j === i ? { ...g, ...patch } : g)));
  const place = usePlace(ref, at, [groups.length]);
  return createPortal(
    <div className="menu gf-panel gf-keep" ref={ref} style={place} onClick={(e) => e.stopPropagation()}>
      <div className="gf-head"><b>设置分组</b><Assumed>最多 {GROUP_MAX} 级（再多表格就看不清了）；每一级可以选从小到大还是从大到小排。</Assumed><span className="grow" /><button type="button" className="btn sm ghost" onClick={onClose}>✕</button></div>
      <div className="gf-mode">按下面的字段一级一级分组，上面的先分</div>
      {groups.length ? <SortList items={groups} keyOf={(g) => g.key || 'new'} onChange={setGroups} render={(g, i) => (
        <div className="gf-row grp">
          <select className="in sm gf-col" value={g.key} onChange={(e) => upd(i, { key: e.target.value })}>
            <option value="">选字段…</option>{cols.filter((x) => x.key === g.key || !used.has(x.key)).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
          <select className="in sm gf-op" value={g.dir || 'asc'} onChange={(e) => upd(i, { dir: e.target.value, ...(e.target.value === 'custom' && !(g.order || []).length && valuesOf ? { order: valuesOf(g.key) } : {}) })}><option value="asc">从小到大 / A→Z</option><option value="desc">从大到小 / Z→A</option><option value="custom">自己排（拖动）</option></select>
          <span className="small muted">{i === 0 ? '第一级' : i === 1 ? '第二级' : '第三级'}</span>
          <button type="button" className="gf-x" title="去掉这一级分组" onClick={() => setGroups(groups.filter((_, j) => j !== i))}>✕</button>
          {g.dir === 'custom' && g.key && valuesOf && (() => { const all = valuesOf(g.key); const cur = [...(g.order || []).filter((v) => all.includes(v)), ...all.filter((v) => !(g.order || []).includes(v))]; return (
            <div className="gf-order" onPointerDown={(e) => e.stopPropagation()}><div className="small muted">拖动排组的先后，最上面的排第一个：</div>
              <SortList items={cur.map((v) => ({ v }))} keyOf={(x) => 'v:' + x.v} onChange={(xs) => upd(i, { order: xs.map((x) => x.v) })} render={(x) => <div className="gf-ord-it">{x.v === '' ? '（空）' : x.v}</div>} /></div>); })()}
        </div>)} /> : <div className="hint">现在没有分组。点「＋ 添加字段」选一列，表格就按这一列分成一组一组，组头显示行数和小计。</div>}
      <div className="gf-foot"><button type="button" className="btn sm" disabled={groups.length >= GROUP_MAX || groups.some((g) => !g.key)} onClick={() => setGroups([...groups, { key: '', dir: 'asc' }])}>＋ 添加字段</button>
        {groups.length > 0 && <button type="button" className="btn sm ghost" onClick={() => setGroups([])}>不分组</button>}<span className="grow" />{schemes}</div>
    </div>, document.body);
}

// 12-04 Frank：表头 ▾ = 先出一张小菜单（照飞书），点了再进二级（筛选面板 / 分组面板），常用的一下就做完
const I = {
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6', asc: 'M7 4v16M3 8l4-4 4 4M14 6h7M14 12h5M14 18h3', desc: 'M7 4v16M3 16l4 4 4-4M14 6h3M14 12h5M14 18h7',
  filter: 'M3 5h18l-7 8v6l-4-2v-4z', group: 'M4 5h16M4 12h16M4 19h16M8 5v14', copy: 'M8 8h11v12H8zM5 16V4h11',
  fit: 'M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4', pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7', hide: 'M3 3l18 18M10.6 6.2A9.8 9.8 0 0 1 12 6c6 0 9 6 9 6a15 15 0 0 1-3 3.6M6.6 6.6C4.1 8.2 3 12 3 12s3 6 9 6c1.6 0 3-.4 4.2-1',
  req: 'M4 6h16v12H4zM8 12h8', show: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7zM12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6',
  x: 'M6 6l12 12M18 6L6 18', edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
};
const Ico = ({ d }) => <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
export function ColMenu({ at, col, sort, filtered, grouped, firstGroup, pinned, canRename, req, hideN = 0, hiddenCols = [], onPick, onClose }) {
  const ref = usePop(true, onClose); usePopBus(true, onClose);
  const place = usePlace(ref, at, []);
  const it = (k, icon, label, extra) => <button type="button" key={k} className={`mi ${extra?.on ? 'on' : ''} ${extra?.danger ? 'danger' : ''}`} onClick={() => { onPick(k); }}><Ico d={I[icon]} /><span className="grow">{label}</span>{extra?.on && <span className="cm-ok">✓</span>}{extra?.more && <span className="cm-more">›</span>}</button>;
  const can = { sort: col.sortable !== false, filter: col.filterable !== false };
  return createPortal(
    <div className="menu colmenu gf-keep" ref={ref} style={place} onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
      {(canRename || req != null) && <div className="cm-sec">
        {canRename && it('rename', 'edit', '修改列名', { more: true })}
        {canRename && it('roles', 'eye', hideN ? `哪些岗位能看（${hideN} 个看不到）` : '哪些岗位能看', { more: true })}
        {req != null && <button type="button" className="mi" onClick={() => onPick('req')}><Ico d={I.req} /><span className="grow">是否为必填</span><span className={`cm-sw ${req ? 'on' : ''}`}><i /></span></button>}
      </div>}
      {can.sort && <div className="cm-sec">
        {it('asc', 'asc', '升序（小 → 大）', { on: sort?.key === col.key && sort.dir === 'asc' })}
        {it('desc', 'desc', '降序（大 → 小）', { on: sort?.key === col.key && sort.dir === 'desc' })}
        {sort?.key === col.key && it('unsort', 'x', '取消排序')}
      </div>}
      {can.filter && <div className="cm-sec">
        {it('filter', 'filter', `按「${col.label}」筛选`, { more: true, on: filtered })}
        {filtered && it('unfilter', 'x', '清掉这一列的筛选')}
      </div>}
      {can.filter && <div className="cm-sec">
        {it('group', 'group', `按「${col.label}」分组`, { on: firstGroup })}
        {it('groups', 'group', '分组设置', { more: true })}
        {grouped && it('ungroup', 'x', '取消分组')}
      </div>}
      <div className="cm-sec">
        {it('copy', 'copy', '复制整列')}
        {it('fit', 'fit', '自适应列宽')}
        {pinned ? it('unpin', 'pin', '取消钉住', { on: true }) : it('pin', 'pin', '钉在最左边')}
      </div>
      <div className="cm-sec">{it('hide', 'hide', '隐藏这一列')}
        {hiddenCols.length > 0 && <div className="cm-sub">已隐藏的列（点一下显示回来）</div>}
        {hiddenCols.map(([k, l]) => <button type="button" key={k} className="mi cm-hidden" onClick={() => onPick('show:' + k)}><Ico d={I.show} /><span className="grow">{l}</span></button>)}
      </div>
    </div>, document.body);
}

// 修改列名：中文改好，英 / 法按词表自动配（配不上的那几个字标出来，自己补一下）；全公司一样，只有中方能改
// 12-04 Frank：这一列对哪些岗位隐藏（点一下变灰 = 这个岗位看不到；中方永远看得到）
const COL_ROLES = ['country_manager', 'manager', 'sales_manager', 'sales', 'picker', 'hotline', 'finance', 'recycle_manager', 'recycler', 'cn_support', 'cn_business', 'cn_finance'];
export function ColRoles({ r, gridId, onClose }) {
  const { org, role, toast } = useApp();
  const [hide, setHide] = useState(r.hide || []);
  const save = async () => { try { await saveColHide(role, org, gridId, r.key, hide); toast(hide.length ? `「${r.label}」对 ${hide.length} 个岗位隐藏了` : `「${r.label}」所有岗位都能看`); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title={`「${r.label}」哪些岗位能看`} onClose={onClose} footer={<><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" onClick={save}>保存</button></>}>
      <div className="stack">
        <div className="permb-chips">{COL_ROLES.filter((k) => ROLES[k]).map((k) => { const on = !hide.includes(k); return (
          <button key={k} type="button" className={`pchip ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => setHide(on ? [...hide, k] : hide.filter((x) => x !== k))}>{on ? '✓ ' : ''}{ROLES[k].label}</button>); })}</div>
        <div className="small muted">绿 = 能看，点一下变灰 = 这个岗位看不到这一列；中方永远看得到。全公司这张表都一样。</div>
      </div>
    </Modal>);
}
export function RenameCol({ r, gridId, onClose }) {
  const { org, role, toast } = useApp();
  const [zh, setZh] = useState(r.cur?.zh || r.orig);
  const g0 = guessLabel(r.cur?.zh || r.orig);
  const [en, setEn] = useState(r.cur?.en || g0.en); const [fr, setFr] = useState(r.cur?.fr || g0.fr);
  const [touched, setTouched] = useState(false);
  const [miss, setMiss] = useState(r.cur ? [] : g0.miss);
  const onZh = (v) => { setZh(v); if (!touched) { const g = guessLabel(v); setEn(g.en); setFr(g.fr); setMiss(g.miss); } };
  const save = async (reset) => {
    try { await saveColLabel(role, org, gridId, r.key, reset ? null : { zh: zh.trim(), en: en.trim(), fr: fr.trim() }); toast(reset ? '已改回原来的名字' : '列名改好了，所有人都一样'); onClose(); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <Modal title="修改列名" onClose={onClose} footer={<>{r.cur && <button type="button" className="btn ghost sm" onClick={() => save(true)}>改回「{r.orig}」</button>}<span className="grow" />
      <button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!zh.trim()} onClick={() => save(false)}>保存</button></>}>
      <div className="stack">
        <div className="field req"><label>中文</label><input className="in" autoFocus value={zh} onChange={(e) => onZh(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && zh.trim() && save(false)} /></div>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <div className="field" style={{ flex: '1 1 180px' }}><label>English</label><input className="in" value={en} onChange={(e) => { setTouched(true); setEn(e.target.value); }} /></div>
          <div className="field" style={{ flex: '1 1 180px' }}><label>Français</label><input className="in" value={fr} onChange={(e) => { setTouched(true); setFr(e.target.value); }} /></div>
        </div>
        {miss.length > 0 && !touched && <div className="small" style={{ color: 'var(--amber-ink, #9a6400)' }}>「{miss.join('、')}」词表里没有，英 / 法那边先照抄了中文，改一下再保存。</div>}
        <div className="small muted">原名：{r.orig}。改了以后所有人看到的都是新名字，切到英语 / 法语自动换成上面这两个。</div>
      </div>
    </Modal>);
}
