// Excel-like table used everywhere (Frank 待改 2,3,4,5,6,7,12):
//  · real grid lines (horizontal + vertical) · the column you must fill is tinted + ✎ and glows while you are in it
//  · Enter = next row same column · Tab = next cell · paste a block from Excel/WhatsApp · ⌘/Ctrl+D = fill down
//  · drag-select cells then ⌘/Ctrl+C · select several cells of a fill column → fill them with one value
//  · drag column grip to reorder (neighbours slide) · drag the header edge to resize, double-click it to auto-fit
//  · ▲▼ sort · funnel filter (text: 包含/不包含/等于/…; number: 等于/大于/小于/介于/…) · totals follow the filter
//  · alignment: money right, quantities centre, everything else left
import { useLineView, ViewSwitch, LineCardView, ListCardView } from './LineKit.jsx';
import React, { useEffect, useMemo, useRef, useState, useCallback, createContext, useContext } from 'react';
// 12-15 Frank：点开的明细里的表（指标 ☰、看板 ☰）= 进到表里：鼠标放上去就只滑表。明细外层包 <DetailScroll.Provider value>
export const DetailScroll = createContext(false);
import { createPortal } from 'react-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import { useOutside, DateCalendar, useApp, copyToClipboard, Info, Modal, SortList } from './ui.jsx';
import { myUid } from '../db/client.js';
import { gridAsk } from '../lib/gridAsk.js';
import { loadModelIndex } from '../lib/modelIndex.js';
import { tIn } from '../lib/i18n.js';
import { loadTableOptions, loadRowAttrs, saveRowAttrs, customColumns } from '../lib/tableOptions.js';
import TableOptionsModal from './TableOptions.jsx';
import { gridAlign, colAlign, saveGridAlign, PAD_PX } from '../lib/gridPrefs.js';

const PORTAL_ROLES = new Set(['boss', 'clerk', 'guest']);

const p2 = (n) => String(n).padStart(2, '0');
// 376 (Frank 11-18): 表格里的日期一律放进一个中性色小方块 (日期在前, 时间用更浅的字跟在后面), 和旁边的数字文字分开. 空的不出方块.
const DATE_RE = /^(\d{4}-\d{2}-\d{2}|\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(?::\d{2})?)?$/;
export const dateChip = (txt) => { const m = typeof txt === 'string' ? DATE_RE.exec(txt.trim()) : null; return m ? <span className="date-chip">{m[1]}{m[2] ? <i>{m[2]}</i> : null}</span> : txt; };
const fmtDate = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;

function loadLayout(id, cols) {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('grid:' + id) || 'null'); } catch { /* storage blocked */ }
  const keys = cols.map((c) => c.key);
  const order = (saved?.order || []).filter((k) => keys.includes(k));
  for (const k of keys) if (!order.includes(k)) order.splice(Math.min(keys.indexOf(k), order.length), 0, k);
  const hidden = (saved?.hidden || cols.filter((c) => c.hidden).map((c) => c.key)).filter((k) => keys.includes(k));
  return { order, hidden, widths: saved?.widths || {}, rowOrder: saved?.rowOrder || [] };
}

const TEXT_OPS = [['contains', '包含'], ['not_contains', '不包含'], ['eq', '等于'], ['ne', '不等于'], ['starts', '以…开始'], ['ends', '以…结束'], ['empty', '为空'], ['not_empty', '不为空']];
const NUM_OPS = [['eq', '等于'], ['ne', '不等于'], ['gt', '大于'], ['lt', '小于'], ['between', '介于'], ['empty', '为空'], ['not_empty', '不为空']];
// alignment rule (待改 12): money right, quantities centre, everything else left — inferred from the label when a column does not say
const MONEY_RE = /单价|金额|价格|售价|底价|欠款|应收|实收|已收|待付|余额|合计金额|收款额|总额|预付|抹零|手续费|Balance|小计|总价|未付|未收|已冲|未冲|将冲|折合|累计|收款（|这笔收款|汇率/;
const QTY_RE = /数量|实存|预占|可售|已出库|已退|缺口|实际供货|找到|件数|行数|笔数|^需求$|复核数|可退|型号数|被问次数/;
const kindOf = (c) => c.type || (MONEY_RE.test(c.label) ? 'money' : QTY_RE.test(c.label) ? 'number' : 'text');
const isNumCol = (c) => kindOf(c) !== 'text';
// 374: 金额 / 价格 / 数量一律右对齐 (固定); 其余列: 公司给这一列单独设的 > 列自己写的 > 公司的文字默认
let ALIGN_GRID = 'grid';
// 431 (Frank 11-19 定 A): 数字列默认右对齐, 但也能单独改; 表头默认居中 (公司设置 head)
const alignOf = (c) => colAlign(ALIGN_GRID, c.key) || (kindOf(c) !== 'text' ? 'right' : (c.align || gridAlign().text || 'left'));
const headAlign = () => gridAlign().head || 'center';
const fmtStat = (n) => (Number.isInteger(n) ? n.toLocaleString('en-US') : n.toLocaleString('en-US', { maximumFractionDigits: 2 }));

// 只写了 render、没写 value 的列 (比如询单的 实存 / 预占 / 可售): 排序和筛选用「格子里显示的字」, 数字列再转成数字
// (11-02 Frank: 点排序没反应、筛选大于以后整张表空了, 就是这个原因)
const textCache = new WeakMap();
function renderedText(c, row) {
  let m = textCache.get(row); if (!m) { m = new Map(); textCache.set(row, m); }
  if (!m.has(c)) {
    let t = '';
    try { t = renderToStaticMarkup(React.createElement(React.Fragment, null, c.render(row))); } catch { /* 用到页面状态的格子渲染不了, 当空 */ }
    t = t.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;|&#xa0;/gi, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'");
    m.set(c, t.replace(/\s+/g, ' ').trim());
  }
  return m.get(c);
}
const toNum = (t) => { const s = String(t ?? '').replace(/[\s\u00a0\u202f]/g, '').replace(/[^\d.,-]/g, '').replace(',', '.'); return s === '' || s === '-' ? null : Number(s); };
function cellValue(c, row) {
  if (c.value) return c.value(row);
  const v = row[c.key];
  if (v instanceof Date) return fmtDate(v);
  if (v === undefined && c.render) { const t = renderedText(c, row); return isNumCol(c) ? toNum(t) : t; }
  return v;
}
function passes(c, row, f) {
  const raw = cellValue(c, row);
  const empty = raw === null || raw === undefined || raw === '';
  if (f.op === 'drange') { if (empty) return false; const d = raw instanceof Date ? fmtDate(raw).slice(0, 10) : String(raw).slice(0, 10); return (!f.a || d >= f.a) && (!f.b || d <= f.b); }   // 617：日期段（智能搜索认出来的）
  if (f.op === 'empty') return empty;
  if (f.op === 'not_empty') return !empty;
  if (f.op === 'in' || f.op === 'not_in') {   // 253: 多选值; 一格里有几个值 (BF7 / BG6M) 时, 中一个就算
    const mine = splitVals(raw).map((x) => x.toUpperCase()); const want = (f.vals || []).map((x) => String(x).toUpperCase());
    if (!want.length) return true;
    const hit = mine.some((x) => want.includes(x)) || want.includes(String(raw ?? '').trim().toUpperCase());
    return f.op === 'in' ? hit : !hit;
  }
  if (f.op === 'contains' || f.op === 'not_contains') { const q0 = String(f.a ?? '').toUpperCase(); if (!q0) return true; const h = String(raw ?? '').toUpperCase().includes(q0); return f.op === 'contains' ? h : !h; }
  if (isNumCol(c)) {
    const v = Number(raw), a = Number(String(f.a).replace(',', '.')), b = Number(String(f.b ?? '').replace(',', '.'));
    if (f.a === '' || f.a === undefined || Number.isNaN(a)) return true;
    if (empty || Number.isNaN(v)) return false;
    switch (f.op) {
      case 'eq': return v === a; case 'ne': return v !== a; case 'gt': return v > a; case 'lt': return v < a;
      case 'between': return f.b === '' || f.b === undefined ? v >= a : v >= Math.min(a, b) && v <= Math.max(a, b);
      default: return true;
    }
  }
  const s = String(raw ?? '').toUpperCase(), q = String(f.a ?? '').toUpperCase();
  if (!q) return true;
  switch (f.op) {
    case 'contains': return s.includes(q); case 'not_contains': return !s.includes(q); case 'eq': return s === q; case 'ne': return s !== q;
    case 'starts': return s.startsWith(q); case 'ends': return s.endsWith(q); default: return true;
  }
}

// 11-01 飞书式选格 (LineEntry 用): onSelChange(rows, colKeys) 选中范围变化; onPasteSel(row, colKey, text) 选中格上 ⌘V;
// onCellOpen(row, colKey, char?) 双击 / 回车 / 直接打字 → 打开这一格的编辑; onClearSel(rows, colKeys) 选中后按 Delete
//
// 11-07 Frank 定的全局规则 (所有表): 列上写 edit(row) → {type:'text'|'number'|'select'|'date', value, options?, onChange(v)} 的格子
//  · 平时显示成普通格子, 点一下 = 选中, 再点一下 / 回车 / 直接打字 = 进编辑 (Esc 放弃, 回车保存并下移, Tab 右移)
//  · 单选列进编辑弹「查找选项」的白底选择框; 日期列弹日历 (年 / 月 / 日)
//  · onChange 在「保存」时才调一次 (不是每敲一个字), 页面在 onChange 里直接写库 = 改一格存一格
//  · ⌘C 复制选中那块 (制表符表格); ⌘V 只填进选中区域: 选一格 → 从这格铺整块, 选一片 → 只填这一片, 剪贴板不够就重复铺满
//  · Delete 清空选中的可编辑格; 点行号选整行; onReorder(fromRow, toRow) 时左侧出现 ⋮⋮ 拖动手柄
import { useColLabels, saveColReq } from '../lib/colLabels.js';
import { FilterPanel, GroupPanel, ColMenu, RenameCol, ColRoles, GROUP_MAX, Schemes, newCond, condReady, splitVals } from './GridFilter.jsx';
const LAST_COPY = { out: '', raw: '' };   // 最近一次从表格复制的内容: out = 带行号 (给 Excel), raw = 不带 (表格内粘贴)

// 拖列 / 拖行时鼠标靠近边缘自动滚 (Frank 11-13 295): 横向滚表格, 纵向滚表格自己 (有限高时) 再滚页面
function edgeScroller(box) {
  let raf = 0, vx = 0, vy = 0;
  const tick = () => {
    if (vx && box) box.scrollLeft += vx;
    if (vy) { if (box && box.scrollHeight > box.clientHeight + 2) box.scrollTop += vy; else window.scrollBy(0, vy); }
    raf = vx || vy ? requestAnimationFrame(tick) : 0;
  };
  return {
    update(ev, { x = true, y = true } = {}) {
      const r = box?.getBoundingClientRect(); const E = 48, sp = (d) => Math.ceil((E - d) / 4) + 2;
      vx = x && r ? (ev.clientX < r.left + E ? -sp(ev.clientX - r.left) : ev.clientX > r.right - E ? sp(r.right - ev.clientX) : 0) : 0;
      const top = Math.max(0, r?.top ?? 0), bot = Math.min(window.innerHeight, r?.bottom ?? window.innerHeight);
      vy = y ? (ev.clientY < top + E ? -sp(ev.clientY - top) : ev.clientY > bot - E ? sp(bot - ev.clientY) : 0) : 0;
      if ((vx || vy) && !raf) raf = requestAnimationFrame(tick);
    },
    stop() { vx = vy = 0; if (raf) cancelAnimationFrame(raf); raf = 0; },
  };
}

// 父子行重排: 顶层按现在的顺序, 每个顶层后面接它的子行 (子行之间保持现在的顺序); 父行被筛掉的子行放在最后
function treeOrder(rows, parentOf, rowKey) {
  const kids = new Map(); const tops = []; const orphans = [];
  for (const r of rows) { const p = parentOf(r); if (p == null) tops.push(r); else { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(r); } }
  const out = [];
  for (const t of tops) { out.push(t); const k = kids.get(rowKey(t)); if (k) { out.push(...k); kids.delete(rowKey(t)); } }
  for (const k of kids.values()) orphans.push(...k);
  return out.concat(orphans);
}

// 11-26 Frank「手机上调配都无法调配成功」：卡片模式下可改的格子直接给输入框 / 下拉（原来卡片只能看）
function CardEdit({ ed, align, onCommit }) {
  const type = ed.type || 'text';
  const [v, setV] = useState(ed.value ?? '');
  useEffect(() => { setV(ed.value ?? ''); }, [ed.value]);
  const done = () => { if (String(v ?? '') !== String(ed.value ?? '')) onCommit(v); };
  if (type === 'select') return <select className={`in gc-in ${ed.invalid ? 'err' : ''}`} value={ed.value ?? ''} onChange={(e) => onCommit(e.target.value)}>{(ed.options || []).map(([ov, ol]) => <option key={String(ov)} value={ov}>{ol}</option>)}</select>;
  return <input className={`in gc-in ${ed.invalid ? 'err' : ''}`} type={type === 'date' ? 'date' : 'text'} inputMode={type === 'number' ? 'decimal' : undefined} value={v ?? ''} title={ed.title}
    style={{ textAlign: align === 'right' || type === 'number' ? 'right' : 'left' }}
    onChange={(e) => { const x = type === 'number' ? e.target.value.replace(/[^\d.,-]/g, '') : e.target.value; setV(x); if (type === 'date') onCommit(x); }}
    onBlur={type === 'date' ? undefined : done} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }} />;
}

export default function Grid({ id, columns: baseColumns, rows, rowKey: rowKeyProp = (r) => r.id, rowClass, onRowClick, onDelete, selectable: selectableProp, foot, tools, empty = '暂无数据', maxHeight, noTools,
  onSelChange, onPasteSel, onCellOpen, onClearSel, onReorder, api, table, attrsEditable, errors, onShown, compactTools, slimTools, rowActions, selActions, parentOf, pin, mFirst, ownScroll, lineCards = table === 'deal_lines', listCard }) {
  // 行没有 id 的表 (汇总表): 退到 key / employee_id / deal_id, 免得 React 报 key 重复、选区错位
  const rowKey = (r) => rowKeyProp(r) ?? r?.key ?? r?.employee_id ?? r?.deal_id ?? r?.code;
  // ── 每张表的自定义列 (Frank 11-08): 传 table="xxx" 就自动长出「选项设置」里加的列, 值存 row_attrs ──
  const app = useApp() || {};
  // 388 (Frank 11-18, 全站): 删了就没了的动作 (rowActions 里 danger: true) —— 必须先勾选 (不按光标在哪一行算), 再弹确认框写清楚删的是哪几条. 这种表自动带勾选列.
  const [ownSel, setOwnSel] = useState(() => new Set()); const [dangerAsk, setDangerAsk] = useState(null);
  // 12-03 Frank：勾选框全站统一 —— 每张表都有（页面传 selectable={false} 才不要）；勾了就出「已选 N 行」操作条
  const selectable = selectableProp === false ? undefined : (selectableProp || { selected: ownSel, onChange: setOwnSel });
  const [dangerCode, setDangerCode] = useState('');
  const [tbl, setTbl] = useState({ opts: null, attrs: {} });
  const [optOpen, setOptOpen] = useState(false);
  const [tblTick, setTblTick] = useState(0);
  useEffect(() => {
    if (!table || !app.org) return undefined;
    let on = true;
    Promise.all([loadTableOptions(app.org, table), loadRowAttrs(app.org, table)]).then(([opts, attrs]) => on && setTbl({ opts, attrs })).catch(() => {});
    return () => { on = false; };
  }, [table, app.org, app.tick, tblTick]);
  const canEditAttrs = attrsEditable ?? !PORTAL_ROLES.has(app.role);
  const colLbl = useColLabels(app.org, id);
  const columns0 = useMemo(() => {
    if (!table || !tbl.opts?.custom?.length) return baseColumns;
    const saveAttr = async (row, key, v, meta) => {
      const rid = rowKey(row);
      if (!rid || !/^[0-9a-f-]{36}$/i.test(String(rid))) return app.toast?.('这一行还没有正式记录，存不了自定义列', 'err');
      setTbl((t) => ({ ...t, attrs: { ...t.attrs, [rid]: { ...(t.attrs[rid] || {}), [key]: v } } }));
      try { await saveRowAttrs(app.role, app.org, table, rid, { [key]: v }); if (!meta?.batch || meta.last) app.toast?.('已保存'); }
      catch (e) { app.toast?.(e.message, 'err'); setTblTick((x) => x + 1); }
    };
    return [...baseColumns, ...customColumns(tbl.opts, { attrsOf: (row) => tbl.attrs[rowKey(row)], canEdit: canEditAttrs, onSave: saveAttr })];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseColumns, table, tbl, canEditAttrs]);
  // 12-04：中方改过的列名（全公司一样）
  // 12-04 Frank：中方在表头 ▾「哪些岗位能看」里对某些岗位隐藏的列，这些岗位直接没有这一列
  const columns = useMemo(() => columns0.filter((c) => app.role === 'admin' || !(colLbl[c.key]?.hide || []).includes(app.role)).map((c) => (colLbl[c.key]?.zh ? { ...c, label: colLbl[c.key].zh, head: undefined, origLabel: c.label } : c)), [columns0, colLbl, app.role]);
  const [layout, setLayout] = useState(() => loadLayout(id, columns));
  useEffect(() => { setLayout(loadLayout(id, columns)); // eslint-disable-next-line
  }, [id, columns.map((c) => c.key).join()]);
  useEffect(() => { try { localStorage.setItem('grid:' + id, JSON.stringify(layout)); } catch { /* ignore */ } }, [id, layout]);

  // a column without a label (buttons / actions) gets no sort or filter
  const byKey = useMemo(() => Object.fromEntries(columns.map((c) => [c.key, c.label ? c : { ...c, sortable: false, filterable: false }])), [columns]);
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.innerWidth < 640);
  const vis0 = layout.order.filter((k) => !layout.hidden.includes(k) && byKey[k]).map((k) => byKey[k]);
  // 11-26 Frank：手机上「要填的」挪到前面 —— 钉住的名字列 → 要填 / 能改的列（数量、单价、总价…）→ 其余信息往右放；电脑上照原来的顺序
  const isFillCol = (c) => !!(c.fill || c.tint || c.edit);
  // 11-26 Frank：钉哪一列自己选（做单时编码放前面，找货时看机型）—— 手机上点表头的 📌，记在这台手机上
  const [userPin, setUserPin] = useState(() => { try { return localStorage.getItem('la9s.gpin.' + id) || null; } catch { return null; } });
  const choosePin = (k) => { setUserPin(k); try { localStorage.setItem('la9s.gpin.' + id, k); } catch { /* ignore */ } };
  const pinFirst = (userPin && vis0.some((c) => c.key === userPin) ? userPin : null) || pin || (narrow && table === 'deal_lines' && vis0.some((c) => c.key === 'model') ? 'model' : null) || vis0.find((c) => c.label)?.key;
  // 手机: 钉住列 → 要填的列 → 页面指定的「手机上先看」列 (mFirst, 例: 订单先看客户 / 状态 / 金额) → 其余
  // 651：订单明细（只看的那几张表）手机上型号后面先放数量和钱，不用往右滑才看得到
  const mf = (mFirst || (table === 'deal_lines' ? ['qty_req', 'qty_supply', 'qty_shipped', 'ship_now', 'price', 'unit_price', 'amount'] : [])).join(',');
  const vis = useMemo(() => {
    if (!narrow) return vis0;
    const firsts = mf ? mf.split(',') : [];
    const rest = vis0.filter((c) => c.key !== pinFirst);
    const fill = rest.filter(isFillCol); const pri = firsts.map((k) => rest.find((c) => c.key === k && !isFillCol(c))).filter(Boolean);
    return [...vis0.filter((c) => c.key === pinFirst), ...fill, ...pri, ...rest.filter((c) => !isFillCol(c) && !pri.includes(c))];
  }, [narrow, pinFirst, vis0, mf]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 手机（< 640px）：只看不改的表默认变成一行一张卡片（标题 = 第一列，其余「列名 · 值」）；有可改的列照旧表格；右上角能切换
  useEffect(() => { const f = () => setNarrow(window.innerWidth < 640); window.addEventListener('resize', f); return () => window.removeEventListener('resize', f); }, []);
  const autoCards = false;   // 11-26 Frank：手机默认就是表格（卡片太占地方），表格在手机上能横滑、点一下就改
  const [cardPref, setCardPref] = useState(() => { try { const v = localStorage.getItem('la9s.gcard.' + id); return v == null ? null : v === '1'; } catch { return null; } });
  const [lineV, setLineV] = useLineView(); const asCards = lineCards && lineV; const listOn = !!listCard && narrow && lineV; const cols0 = useRef([]); cols0.current = columns;
  const cardCell = (c, row, r) => { let x = c.render ? c.render(row, r) : c.value ? c.value(row) : row[c.key]; if (x instanceof Date) x = fmtDate(x); else if (x !== null && typeof x === 'object' && !React.isValidElement(x) && !Array.isArray(x)) x = String(x); return x; };
     // 652：一行货 = 卡片 / 表格一键切换（components/LineKit.jsx）
  const pickCards = (v) => { setCardPref(v); try { localStorage.setItem('la9s.gcard.' + id, v ? '1' : '0'); } catch { /* */ } };
  ALIGN_GRID = id || 'grid';   // alignOf 是模块级小函数, 每次渲染前告诉它现在是哪张表
  const tableRef = useRef();
  const gid = 'g-' + id.replace(/[^a-z0-9]/gi, '');

  // ── sort + filter ──
  const [sort, setSort] = useState(() => { try { const u = myUid(app.role) || app.role || 'x'; return (id && JSON.parse(localStorage.getItem(`la9s.gv.${u}.${id}`) || 'null')?.sort) || null; } catch { return null; } }); // {key, dir}
  // 253 (Frank 11-12): 飞书式筛选 —— 条件数组 + 符合所有 / 任一 + 全表搜索; 只影响自己: 存在本机这个岗位下 (关掉标签页就清)
  // 12-05 Frank：分组 / 筛选 / 排序每个人各存各的，退出再进来还在（以前只存在这个标签页里，关了就没了）。
  // 存在这台设备上、按登录账号分开（la9s.gv.<账号>.<表>）；搜索框里打的字不长期存（只在这个标签页里记着）。没有 id 的表不存。
  const gvUid = myUid(app.role) || app.role || 'x';
  const gfKey = `la9s.gf.${app.role || 'x'}.${id || 'grid'}`;
  const gvKey = id ? `la9s.gv.${gvUid}.${id}` : null;
  const [gf, setGf] = useState(() => {
    let v = null; try { v = gvKey && JSON.parse(localStorage.getItem(gvKey) || 'null'); } catch { /* 存储被禁 */ }
    let ses = null; try { ses = JSON.parse(sessionStorage.getItem(gfKey) || 'null'); } catch { /* */ }
    if (v) return { conds: v.conds || [], any: !!v.any, groups: v.groups || [], q: ses?.q || '' };
    return ses || { conds: [], any: false, q: '' };
  });
  useEffect(() => { try { sessionStorage.setItem(gfKey, JSON.stringify(gf)); } catch { /* 无痕模式存不了就算了 */ } }, [gf, gfKey]);
  useEffect(() => { if (!gvKey) return; try { const g = Array.isArray(gf.groups) && gf.groups.length ? gf.groups : (gf.group ? [{ key: gf.group, dir: 'asc' }] : []);
    if (!(gf.conds || []).length && !g.length && !sort) localStorage.removeItem(gvKey); else localStorage.setItem(gvKey, JSON.stringify({ conds: gf.conds || [], any: !!gf.any, groups: g, sort })); } catch { /* 存不了就算了 */ } }, [gf, sort, gvKey]);

  // ── 617 (Frank 12-12)：每张表的智能搜索 —— 列名、列里的值、日期、型号（带通用）、分组说法都认；中英法混着打也行 ──
  const [modelFn, setModelFn] = useState(null);
  const hasModelCol = Object.values(byKey).some((c) => typeof c.label === 'string' && /机型|型号/.test(c.label));
  useEffect(() => { let on = true; if (hasModelCol && String(gf.q || '').trim()) loadModelIndex(app.org).then((f) => { if (on && f) setModelFn(() => f); }); return () => { on = false; }; }, [hasModelCol, app.org, !!String(gf.q || '').trim()]);   // eslint-disable-line react-hooks/exhaustive-deps
  const askCtx = useMemo(() => {
    if (!String(gf.q || '').trim()) return null;
    const sample = rows.length > 3000 ? rows.slice(0, 3000) : rows;
    const cols = Object.values(byKey).filter((c) => typeof c.label === 'string' && c.label && c.key !== '_sel').map((c) => {
      const isDate = /(_at|_on|date)$/.test(c.key) || /时间|日期/.test(c.label) || c.type === 'date';
      const k = kindOf(c); const isNum = !isDate && k !== 'text';
      const raw = !(c.value || (sample[0] && sample[0][c.key] !== undefined));   // 只写了 render 的列取值太慢，不拿来认
      return { key: c.key, label: c.label, isDate, isNum, noLike: /阶段|明细|备注/.test(c.label), values: isDate || isNum || raw ? [] : sample.map((r) => cellValue(c, r)) };
    });
    return { cols, models: modelFn, tr: (v) => [tIn(v, 'en'), tIn(v, 'fr')].filter((x) => x && x !== v) };
  }, [gf.q && 1, rows, byKey, modelFn]);   // eslint-disable-line react-hooks/exhaustive-deps
  const ask = useMemo(() => (askCtx && String(gf.q || '').trim() ? gridAsk(gf.q, askCtx) : null), [gf.q, askCtx]);
  const [askOff, setAskOff] = useState(() => new Set()); const [askOn, setAskOn] = useState(() => new Set());
  useEffect(() => { setAskOff(new Set()); setAskOn(new Set()); }, [gf.q]);
  const [askFocus, setAskFocus] = useState(false);
  const filters = gf.conds; const setFilters = (v) => setGf((g) => ({ ...g, conds: typeof v === 'function' ? v(g.conds) : Array.isArray(v) ? v : [] }));
  const liveConds = filters.filter((f) => condReady(f) && byKey[f.key]);
  // 646 (Frank 12-21，照飞书)：改了一格以后，这行按筛选 / 分组 / 排序本该走的，先留在原位、打「记录将被过滤」，点到别的行（或表格外面）才走。
  // pins: 行 key → { gv: 改之前各级分组的值, after: 改之前排在它前面那行的 key, sv: 改之前排序列的值 }
  const [pins, setPins] = useState(() => new Map());
  const allShown = useMemo(() => {
    const live = filters.filter((f) => condReady(f) && byKey[f.key]);
    // 617：搜索框里打的字先「听懂」—— 认出来的当条件（和筛选同一套判断），剩下的照旧按字面搜
    const askConds = (ask?.items || []).filter((x) => x.cond && byKey[x.cond.key] && !askOff.has(x.label)).map((x) => x.cond).concat((ask?.alts || []).filter((x) => askOn.has(x.label) && byKey[x.cond.key]).map((x) => x.cond));
    const words = String(ask ? ask.rest : gf.q || '').trim().toUpperCase().split(/\s+/).filter(Boolean);
    const cols = Object.values(byKey).filter((c) => c.label);
    const hit = (r) => (!live.length || (gf.any ? live.some((f) => passes(byKey[f.key], r, f)) : live.every((f) => passes(byKey[f.key], r, f))))
      && askConds.every((f) => passes(byKey[f.key], r, f))
      && (!words.length || words.every((w) => cols.some((c) => String(cellValue(c, r) ?? '').toUpperCase().includes(w))));
    let out = rows.filter((r) => pins.has(rowKey(r)) || hit(r));
    if (sort && byKey[sort.key]) {
      const c = byKey[sort.key];
      const num = isNumCol(c);
      const blank = (v) => v == null || v === '' || (typeof v === 'number' && Number.isNaN(v));
      out = [...out].sort((a, b) => {
        const x = cellValue(c, a), y = cellValue(c, b);
        // 空白永远排最后, 不管升序降序 (Frank 11-07)
        const bx = blank(x), by = blank(y);
        if (bx || by) return bx && by ? 0 : bx ? 1 : -1;
        const r = num ? Number(x) - Number(y) : String(x).localeCompare(String(y), 'zh-CN', { numeric: true });
        return sort.dir === 'asc' ? r : -r;
      });
    }
    // 手动拖过行的表: 没排序时按拖出来的顺序 (记在本机)
    if (!sort && layout.rowOrder?.length) {
      const pos = new Map(layout.rowOrder.map((k, i) => [k, i]));
      out = [...out].map((r, i) => [r, i]).sort((a, b) => (pos.get(rowKey(a[0])) ?? 1e9 + a[1]) - (pos.get(rowKey(b[0])) ?? 1e9 + b[1])).map((x) => x[0]);
    }
    // 有父子行的表 (parentOf(row) = 父行的 key; 顶层返回 null): 不管怎么排序 / 拖行, 子行永远紧跟在自己的父行下面 (Frank 11-20 发现拖了父行明细没跟走)
    if (parentOf) out = treeOrder(out, parentOf, rowKey);
    else if (pins.size) {   // 留在原位：放回改之前前面那一行的后面
      const held = out.filter((r) => pins.has(rowKey(r)));
      out = out.filter((r) => !pins.has(rowKey(r)));
      held.forEach((r) => { const a = pins.get(rowKey(r)).after; const i = a == null ? -1 : out.findIndex((x) => rowKey(x) === a); out.splice(a == null ? 0 : i < 0 ? out.length : i + 1, 0, r); });
    }
    return out;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, gf, sort, byKey, layout.rowOrder, parentOf, ask, askOff, askOn, pins]);
  // 333 / 362 (Frank 11-17 / 11-18): 飞书式分组 —— 任意列都能当分组, 可以多级 (最多 3 级); 组内保持上面的筛选 / 排序; 组头 = 值 + 行数 (+ 数字列小计), 可收起.
  // 存法同筛选 (gf.groups = [{ key, dir }]; 老的 gf.group 照样认), 能存进筛选方案.
  const groupDefs = useMemo(() => (Array.isArray(gf.groups) && gf.groups.length ? gf.groups : (gf.group ? [{ key: gf.group, dir: 'asc' }] : [])).filter((g) => g.key && byKey[g.key]).slice(0, GROUP_MAX), [gf.groups, gf.group, byKey]);
  const groupCol = groupDefs.length ? byKey[groupDefs[0].key] : null;
  const [folded, setFolded] = useState(() => new Set());
  const gvOf = (c, r) => { const v = cellValue(c, r); return v == null || v === '' ? '' : String(v); };
  // seq: 按显示顺序排好的 组头 / 行; 收起的组不往下展开
  const groupSeq = useMemo(() => {
    if (!groupDefs.length) return null;
    const seq = [];
    const walk = (rs, depth, prefix) => {
      if (depth >= groupDefs.length) { rs.forEach((r) => seq.push({ row: r })); return; }
      const c = byKey[groupDefs[depth].key]; const m = new Map();
      rs.forEach((r) => { const v = pins.get(rowKey(r))?.gv?.[depth] ?? gvOf(c, r); if (!m.has(v)) m.set(v, []); m.get(v).push(r); });
      const gd = groupDefs[depth]; const sgn = gd.dir === 'desc' ? -1 : 1;
      const ord = gd.dir === 'custom' ? new Map((gd.order || []).map((v, i) => [v, i])) : null;   // 自己排：按拖好的顺序，没排过的新值跟在后面按字母排
      const keys = [...m.keys()].sort((x, y) => { if (ord) { const a = ord.has(x) ? ord.get(x) : 1e6, b = ord.has(y) ? ord.get(y) : 1e6; if (a !== b) return a - b; }
        return x === '' ? 1 : y === '' ? -1 : sgn * x.localeCompare(y, 'zh-CN', { numeric: true }); });
      keys.forEach((v) => { const id = `${prefix}\u0001${v}`; seq.push({ head: { id, v, depth, rows: m.get(v), col: c, first: seq.length === 0 } }); if (!folded.has(id)) walk(m.get(v), depth + 1, id); });
    };
    walk(allShown, 0, '');
    return seq;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allShown, groupDefs, folded, pins]);
  const shown = useMemo(() => (groupSeq ? groupSeq.filter((x) => x.row).map((x) => x.row) : allShown), [groupSeq, allShown]);
  // 哪些留着的行真的「要走」（不符合筛选了 / 换组了 / 排序位置要变）—— 只有这些才打标
  const leaving = useMemo(() => {
    const out = new Set(); if (!pins.size) return out;
    const live = filters.filter((f) => condReady(f) && byKey[f.key]);
    const words = String(ask ? ask.rest : gf.q || '').trim().toUpperCase().split(/\s+/).filter(Boolean);
    const cols = Object.values(byKey).filter((c) => c.label);
    rows.forEach((r) => { const p = pins.get(rowKey(r)); if (!p) return;
      const ok = (!live.length || (gf.any ? live.some((f) => passes(byKey[f.key], r, f)) : live.every((f) => passes(byKey[f.key], r, f)))) && (!words.length || words.every((w) => cols.some((c) => String(cellValue(c, r) ?? '').toUpperCase().includes(w))));
      if (!ok || groupDefs.some((g, i) => gvOf(byKey[g.key], r) !== p.gv[i]) || (sort && byKey[sort.key] && String(cellValue(byKey[sort.key], r) ?? '') !== p.sv)) out.add(rowKey(r)); });
    return out;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pins, rows, gf, sort, byKey, groupDefs, ask]);
  const shownRef = useRef(shown); shownRef.current = shown;
  const pinRows = (keys) => {
    if (!keys.length || parentOf) return;
    if (!(liveConds.length || String(gf.q || '').trim() || groupDefs.length || sort)) return;
    setPins((old) => { let m = old; const cur = shownRef.current;
      keys.forEach((k) => { if (m.has(k)) return; const i = cur.findIndex((x) => rowKey(x) === k); if (i < 0) return; if (m === old) m = new Map(old);
        m.set(k, { gv: groupDefs.map((g) => gvOf(byKey[g.key], cur[i])), after: i > 0 ? rowKey(cur[i - 1]) : null, sv: sort && byKey[sort.key] ? String(cellValue(byKey[sort.key], cur[i]) ?? '') : '' }); });
      return m; });
  };
  const reselect = useRef(null);
  // 11-22 卡顿: 长表 (物料 2000+ 行) 先画前 200 行, 往下滑到底自动再画 200 行 —— 筛选 / 排序 / 复制 / 全选照样作用在全部行上
  const [lim, setLim] = useState(200);
  const [jump, setJump] = useState(false); const jumpOn = useRef(false);
  const moreRef = useRef(null);
  useEffect(() => {
    const el = moreRef.current; if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setLim((l) => l + 200); }, { rootMargin: '600px' });
    io.observe(el); return () => io.disconnect();
  });
  // 每个组头插在哪一行前面 (收起的组没有行 → 挂到后面第一行前; 最后剩下的挂在表尾)
  const groupHeads = useMemo(() => {
    if (!groupSeq) return null;
    const before = new Map(); let pend = [];
    groupSeq.forEach((x) => { if (x.head) pend.push(x.head); else if (pend.length) { before.set(rowKey(x.row), pend); pend = []; } });
    return { before, tail: pend };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupSeq]);
  // 只在「筛出来的行」或条件真的变了才通知页面 (按内容比, 不按引用: 页面每次渲染给新数组也不会转圈)
  const shownSig = useRef('');
  useEffect(() => {
    if (!onShown) return;
    const sig = shown.map(rowKey).join('|') + '§' + JSON.stringify(liveConds);
    if (sig === shownSig.current) return;
    shownSig.current = sig; onShown(shown, liveConds, gf.q || '');
  }, [shown, gf]);   // eslint-disable-line react-hooks/exhaustive-deps
  const [dragRow, setDragRow] = useState(null);   // {from, over, block: Set<行号>}
  // 12-04 Frank：先选好几行（点行号 + Shift 连选 / ⌘ 点行号或勾方框挑几行）再拖其中一行 = 这几行一起挪
  const blockOf = (from) => {
    const b = new Set();
    if (range && range.c0 === 0 && range.c1 === vis.length - 1 && range.r0 <= from && from <= range.r1) for (let i = range.r0; i <= range.r1; i++) b.add(i);
    if (selectable?.selected?.size && selectable.selected.has(rowKey(shown[from]))) shown.forEach((x, i) => { if (selectable.selected.has(rowKey(x))) b.add(i); });
    if (!b.has(from)) { b.clear(); b.add(from); }
    return b;
  };
  // 12-04 Frank：拖行要跟拖列一样有过渡 —— 拖着的那几行跟手走，其它行实时让位（.16s，只动 transform，不卡）
  const startRowDrag = (e, from) => {
    const tb = tableRef.current?.querySelector('tbody'); if (!tb) return;
    const trs = [...tb.querySelectorAll('tr[data-row]')]; const tops = [], hs = [];
    const tb0 = tb.getBoundingClientRect().top;
    trs.forEach((tr) => { const i = +tr.dataset.row; const r = tr.getBoundingClientRect(); tops[i] = r.top - tb0; hs[i] = r.height; });
    const y0 = e.clientY - tb0;
    let state = { from, over: from, block: blockOf(from), dy: 0, tops, hs, n: trs.length }; setDragRow(state);
    const es = edgeScroller(tableRef.current?.parentElement);
    const move = (ev) => {
      es.update(ev, { x: false });
      const y = ev.clientY - tb.getBoundingClientRect().top;
      let over = state.over;
      for (let i = 0; i < state.n; i++) if (tops[i] != null && y >= tops[i] && y < tops[i] + hs[i]) { over = i; break; }
      if (y < 0) over = 0; else if (y >= tops[state.n - 1] + hs[state.n - 1]) over = state.n - 1;
      state = { ...state, over, dy: y - y0 }; setDragRow(state);
    };
    const up = () => { es.stop(); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); setDragRow(null); moveRows(state.block, state.from, state.over); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  // 把一组 key 挪到 target 前面 / 后面（target 在这组里 = 不动）
  const shift = (keys, blockKeys, targetKey, after) => {
    if (blockKeys.has(targetKey)) return null;
    const rest = keys.filter((k) => !blockKeys.has(k)); const moving = keys.filter((k) => blockKeys.has(k));
    const t = rest.indexOf(targetKey); if (t < 0) return null;
    rest.splice(after ? t + 1 : t, 0, ...moving); return rest;
  };
  const moveRows = (block, from, to) => {
    if (from === to) return;
    const after = to > from;
    if (onReorder && block.size === 1) { onReorder(from, to, shown); return; }
    let next;
    if (parentOf) {   // 父子表: 只排顶层行, 拖子行 = 拖它的父行; 落点落在别人的子行上 = 落到那个父行
      const top = (i) => { const r = shown[i]; const pk = r && parentOf(r); return pk == null ? rowKey(r) : pk; };
      const tops = shown.filter((r) => parentOf(r) == null).map(rowKey);
      next = shift(tops, new Set([...block].map(top)), top(to), after);
    } else {
      next = shift(shown.map(rowKey), new Set([...block].map((i) => rowKey(shown[i]))), rowKey(shown[to]), after);
    }
    if (!next) return;
    setLayout((l) => ({ ...l, rowOrder: next })); setSort(null);
    // 挪完选区跟着走，方便接着挪
    if (!parentOf && block.size > 1 && range) { const keysNow = next; const ks = new Set([...block].map((i) => rowKey(shown[i]))); const idx = keysNow.map((k, i) => (ks.has(k) ? i : -1)).filter((i) => i >= 0); if (idx.length) setSel({ a: [idx[0], 0], b: [idx[idx.length - 1], vis.length - 1] }); }
    if (navigator.vibrate) navigator.vibrate(8);
  };
  const nFilters = liveConds.length + (String(gf.q || '').trim() ? 1 : 0) + (groupCol ? 1 : 0);
  // 332 (Frank 11-16): 每张表都能导出 Excel —— 导的是「现在看到的」(筛选后的行、没隐藏的列); 主管级以上; 列本来就是按岗位给的, 员工看不到的价格导出里也没有; 留导出记录
  const canExport = ['admin', 'manager', 'sales_manager', 'finance'].includes(app.role) && rows.length > 0;
  const exportXlsx = async (only) => {
    try {
      const cols = vis.filter((c) => c.label && typeof c.label === 'string');
      const out = Array.isArray(only) ? only : (groupCol ? allShown : shown);
      const aoa = [cols.map((c) => c.label), ...out.map((r) => cols.map((c) => { const v = cellValue(c, r); if (v == null) return ''; if (isNumCol(c) && v !== '' && !Number.isNaN(Number(v))) return Number(v); return typeof v === 'object' ? String(renderedText(c, r) ?? '') : v; }))];
      const XLSX = await import('xlsx');
      const ws = XLSX.utils.aoa_to_sheet(aoa); ws['!cols'] = cols.map((c, i) => ({ wch: Math.min(40, Math.max(8, ...aoa.slice(0, 200).map((row) => String(row[i] ?? '').length + 2))) }));
      const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
      const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
      const d = new Date(); const p2 = (n) => String(n).padStart(2, '0');
      const name = `${id || table || 'table'}-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.xlsx`;
      const { saveFile } = await import('../lib/saveFile.js');
      await saveFile(name, new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      const { call } = await import('../db/client.js');
      call(app.role, `select app.log_export($1,$2,$3)`, [app.org, `grid:${id || table || 'table'}`, JSON.stringify({ rows: out.length, cols: cols.length })]).catch(() => {});
      flash(`已导出 ${out.length} 行`);
    } catch (e) { flash('导出失败：' + String(e?.message || e).slice(0, 60)); }
  };
  // 421 (Frank 11-19): 组头一行 = 组名 + 行数 (从第一列开始, 占到第一个有合计的列之前) + 每个有合计的数字列在自己那一列正下方 (右对齐、加粗、小字「合计」);
  // 没有合计的列留空; 第一层的组和组之间空一道 (grp-gap). 组尾不再加合计行 (Frank 定: 只放组头).
  const groupHead = (g) => {
    const off = folded.has(g.id);
    const gkeys = new Set(groupDefs.map((d) => d.key));
    const sumOf = (c) => g.rows.reduce((a, r) => a + (Number(cellValue(c, r)) || 0), 0);
    const hasSum = (c) => !gkeys.has(c.key) && isNumCol(c) && (c.sum === true || (c.sum !== false && footObjKeys.has(c.key)));
    const first = vis.findIndex(hasSum);
    const span = first < 0 ? vis.length : Math.max(1, first);
    const name = g.v === '' ? '（空）' : g.v;
    const toggle = () => setFolded((f) => { const n = new Set(f); n.has(g.id) ? n.delete(g.id) : n.add(g.id); return n; });
    const out = [];
    if (g.depth === 0 && !g.first) out.push(<tr key={`gap:${g.id}`} className="grp-gap" aria-hidden="true"><td colSpan={vis.length + 1} /></tr>);
    out.push(
      <tr key={`grp:${g.id}`} className={`grp-row d${g.depth}`} onClick={toggle}>
        <td className="rowhead"><span className="caret">{off ? '▸' : '▾'}</span><span className="grp-float"><b>{name}</b> · {g.rows.length} 行</span></td>
        <td colSpan={span} title={`${g.col.label}：${name} · ${g.rows.length} 行`}><span className="sticky-left grp-h" style={{ paddingLeft: g.depth * 18 }}>{groupDefs.length > 1 && <span className="small muted">{g.col.label}</span>}<b className="grp-name">{name}</b><span className="pill">{g.rows.length} 行</span></span></td>
        {first >= 0 && vis.slice(span).map((c) => (hasSum(c)
          ? <td key={c.key} className="grp-sum" style={{ textAlign: 'right' }} title={`${name} · ${c.label}合计`}><span className="grp-sum-l">合计</span><b>{sumOf(c).toLocaleString('en-US', { maximumFractionDigits: 2 })}</b></td>
          : <td key={c.key} />))}
      </tr>);
    return out;
  };
  const [, setAlignTick] = useState(0);
  const setAlign = async ({ col, a, head, pad }) => { const cur = gridAlign(); const next = col ? { ...cur, cols: { ...cur.cols, [`${id || 'grid'}:${col}`]: a } } : head ? { ...cur, head } : pad ? { ...cur, pad } : { ...cur, text: a }; try { await saveGridAlign(app.role, app.org, next); setAlignTick((x) => x + 1); app.refresh?.(); } catch (e) { flash('没存上：' + String(e?.message || e).slice(0, 40)); } };
  const [toolsOpen, setToolsOpen] = useState(false);   // 265: 档案里的小表, 工具栏收成一个小图标
  const [panel, setPanel] = useState(null);   // 筛选面板的位置
  const panelBtn = useRef(null);
  const [gpanel, setGpanel] = useState(null); const groupBtn = useRef(null);   // 分组面板
  const openGroup = () => { setPanel(null); setGpanel(anchorAt(groupBtn.current)); };
  const setGroups = (v) => { setFolded(new Set()); setGf((g) => ({ ...g, group: '', groups: v })); };
  // 617：回车 = 认出来的条件变成真正的筛选 / 分组（工具条上的蓝块，能点开改、能 × 掉），剩下的字留在框里按字面找；单号正好一张就直接打开
  const askCommit = () => {
    if (!ask) return;
    const conds = ask.items.filter((x) => x.cond && !askOff.has(x.label)).concat(ask.alts.filter((x) => askOn.has(x.label))).map((x) => ({ id: 'c' + Date.now() + Math.random().toString(36).slice(2, 6), b: '', vals: [], a: '', ...x.cond }));
    const grp = ask.items.filter((x) => x.group && !askOff.has(x.label)).map((x) => x.group);
    if (ask.open && shown.length === 1 && onRowClick) { onRowClick(shown[0]); return; }
    if (!conds.length && !grp.length) { if (ask.rest) { try { const k = 'la9s.ask.miss'; const l = JSON.parse(localStorage.getItem(k) || '[]'); localStorage.setItem(k, JSON.stringify([{ t: String(gf.q).trim().slice(0, 80), d: new Date().toISOString().slice(0, 10), where: id || '' }, ...l.filter((x) => x.t !== String(gf.q).trim())].slice(0, 60))); } catch { /* ignore */ } } return; }
    setFolded(new Set());
    setGf((g) => ({ ...g, conds: [...(g.conds || []).filter((c) => !conds.some((n) => n.key === c.key && n.op === c.op)), ...conds], groups: grp.length ? grp : g.groups, group: grp.length ? '' : g.group, q: ask.rest }));
  };
  // 423: 从列头 ⏷ 打开 → 贴在那一列下面 (左对齐那一列), 那一列排第一个条件; 从工具栏「⏷ 筛选」打开 → 贴在按钮下面
  const anchorAt = (el, fallback) => { const r = (el || fallback)?.getBoundingClientRect(); return r ? { left: r.left, top: r.bottom + 6, above: r.top } : { left: 16, top: 120 }; };
  const openPanel = (preset, from) => {
    const at = anchorAt(from?.closest?.('th') || from, panelBtn.current);
    if (preset) setFilters((cs) => { const mine = cs.find((c) => c.key === preset.key); return [mine || newCond(preset.key, isNumCol(preset)), ...cs.filter((c) => c !== mine && condReady(c))]; });
    else if (!filters.length) setFilters([newCond()]);
    setGpanel(null); setPanel({ ...at, forKey: preset?.key || '' });
  };
  const optionsOf = (c) => { const set = new Set(); for (const r of rows) for (const v of splitVals(cellValue(c, r))) set.add(v); return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true })); };
  const filterCols = vis.concat(layout.order.filter((k) => layout.hidden.includes(k) && byKey[k]).map((k) => byKey[k])).filter((c) => c.label && c.filterable !== false);
  const toggleSort = (k) => setSort((s) => (!s || s.key !== k ? { key: k, dir: 'asc' } : s.dir === 'asc' ? { key: k, dir: 'desc' } : null));
  // 12-04 Frank：表头 ▾ 的小菜单（照飞书：一级选做什么，筛选 / 分组再进二级面板）
  const [colMenu, setColMenu] = useState(null);   // { key, at, th }
  const [rename, setRename] = useState(null); const [colRoles, setColRoles] = useState(null);
  // 616 (Frank 12-12)：表头 ▾ 隐藏一列后 6 秒内能「撤销」；「列设置 ›」打开 ⋯ 里的列设置并定位到这一列
  const [hidUndo, setHidUndo] = useState(null); const hidT = useRef(null); const [menuFocus, setMenuFocus] = useState(null);
  const [more, setMore] = useState(false); const [schemesKey, setSchemesKey] = useState(0); const moreBtn = useRef(null);
  const colPick = (act) => {
    const m = colMenu; const c = byKey[m.key]; setColMenu(null);
    if (act === 'asc' || act === 'desc') setSort({ key: c.key, dir: act });
    else if (act === 'unsort') setSort(null);
    else if (act === 'filter') openPanel(c, m.th);
    else if (act === 'unfilter') setFilters((cs) => cs.filter((x) => x.key !== c.key));
    else if (act === 'group') setGroups([{ key: c.key, dir: 'asc' }, ...groupDefs.filter((g) => g.key !== c.key)].slice(0, GROUP_MAX));
    else if (act === 'groups') { setPanel(null); setGpanel(anchorAt(m.th)); }
    else if (act === 'ungroup') setGroups([]);
    else if (act === 'copy') { const txt = [c.label, ...shown.map((r) => { const v = cellValue(c, r); return v == null ? '' : String(v).replace(/\t|\n/g, ' '); })].join('\n'); copyToClipboard(txt).then((ok) => flash(ok ? `已复制「${c.label}」${shown.length} 行` : '复制不了')); }
    else if (act === 'fit') autoFit({ preventDefault() {}, stopPropagation() {} }, c.key);
    else if (act === 'pin') { choosePin(c.key); setLayout((l) => ({ ...l, order: [c.key, ...l.order.filter((k) => k !== c.key)] })); }   // 电脑上：挪到最左并冻结
    else if (act === 'unpin') { setUserPin(null); try { localStorage.removeItem('la9s.gpin.' + id); } catch { /* ignore */ } }
    else if (act === 'hide') { toggleCol(c.key); setHidUndo(c.key); clearTimeout(hidT.current); hidT.current = setTimeout(() => setHidUndo(null), 6000); }
    else if (act === 'settings') { setMore(false); setMenuFocus(c.key); setMenu(true); }
    else if (act === 'req') saveColReq(app.role, app.org, id, c.key, !isFill(c)).then(() => flash(isFill(c) ? `「${c.label}」不再标必填` : `「${c.label}」标成必填（蓝底）`)).catch((e) => flash(e.message));
    else if (act.startsWith('show:')) toggleCol(act.slice(5));
    else if (act === 'roles') setColRoles({ key: c.key, label: c.label, hide: colLbl[c.key]?.hide || [] });
    else if (act === 'rename') setRename({ key: c.key, orig: c.origLabel || c.label, cur: colLbl[c.key] || null });
  };

  const editFor = (r, ci) => (shown[r] ? vis[ci]?.edit?.(shown[r], r) : undefined);   // 行被外面删掉了 (例: 提交后清空) 时, 选中 / 编辑的格子还指着旧行号
  // ── 格子编辑状态 (11-07): editing = {r, c, draft} ──
  const [editing, setEditing] = useState(null);
  const editRef = useRef(null);
  const openEdit = (r, c, initChar) => {
    const ed = editFor(r, c); if (!ed || ed.disabled) return false;
    const base = ed.type === 'select' ? (ed.value ?? '') : (ed.value ?? '');
    setEditing({ r, c, draft: initChar != null ? initChar : String(base ?? ''), type: ed.type || 'text', typed: initChar != null });
    return true;
  };
  const editingRef = useRef(null); editingRef.current = editing;
  // ── 撤销 / 重做 (Frank 11-07: 一步一步退回到最开始): 记 {rowKey, colKey, prev, next}, 撤销 = 把 prev 再写回去 (照样自动存)
  const [undo, setUndo] = useState([]); const [redo, setRedo] = useState([]);
  const push = (changes) => { if (changes.length) { setUndo((u) => [...u.slice(-99), changes]); setRedo([]); } };
  const applyChange = (ch, dir, meta) => {
    const r = shown.findIndex((x) => rowKey(x) === ch.rowK); const c = vis.findIndex((x) => x.key === ch.colK);
    let ed;
    if (r < 0 || c < 0) { const row = rows.find((x) => rowKey(x) === ch.rowK); const col = byKey[ch.colK]; ed = row && col?.edit?.(row, -1); } else ed = editFor(r, c);
    if (ed && !ed.disabled) ed.onChange(dir === 'undo' ? ch.prev : ch.next, meta);
  };
  const applyAll = (list, dir) => { const n = list.length; pinRows([...new Set(list.map((ch) => ch.rowK))]); list.forEach((ch, i) => applyChange(ch, dir, { batch: n > 1, index: i, total: n, last: i === n - 1 })); };
  const doUndo = () => { const last = undo[undo.length - 1]; if (!last) return; setUndo((u) => u.slice(0, -1)); setRedo((x) => [...x, last]); applyAll([...last].reverse(), 'undo'); flash(`已撤销 ${last.length} 格`); };
  const doRedo = () => { const nxt = redo[redo.length - 1]; if (!nxt) return; setRedo((x) => x.slice(0, -1)); setUndo((u) => [...u, nxt]); applyAll(nxt, 'redo'); flash(`已重做 ${nxt.length} 格`); };
  // 一次批量操作 (粘贴 / 清空 / 填入 / 撤销) = 一步: 先收集要改的格, 再统一写; onChange(v, meta) 的 meta = {batch, index, total, last}, 页面据此只提示一次
  const setCell = (r, c, v, batch) => { const ed = editFor(r, c); if (!ed || ed.disabled) return false; const prev = ed.value ?? ''; if (String(prev) === String(v ?? '')) return false; batch.push({ rowK: rowKey(shown[r]), colK: vis[c].key, prev, next: v, ed }); return true; };
  const flush = (batch) => { const n = batch.length; pinRows([...new Set(batch.map((ch) => ch.rowK))]); batch.forEach((ch, i) => { ch.ed.onChange(ch.next, { batch: n > 1, index: i, total: n, last: i === n - 1 }); delete ch.ed; }); };
  const commitEdit = (value, move) => {
    const e = editingRef.current; if (!e) return;
    editingRef.current = null; setEditing(null);
    const ed = editFor(e.r, e.c);
    const v = value === undefined ? e.draft : value;
    if (ed && !ed.disabled && String(v ?? '') !== String(ed.value ?? '')) { const b = []; setCell(e.r, e.c, v, b); flush(b); push(b); }
    if (move) {
      const nr = e.r + (move === 'down' ? 1 : move === 'up' ? -1 : 0), nc = e.c + (move === 'right' ? 1 : move === 'left' ? -1 : 0);
      if (shown[nr] && vis[nc]) { setSel({ a: [nr, nc], b: [nr, nc] }); anchor.current = [nr, nc]; }
    }
  };
  const cancelEdit = () => { editingRef.current = null; setEditing(null); };
  useEffect(() => { if (editing && !shown[editing.r]) setEditing(null); if (sel && (!shown[sel.a[0]] || !shown[sel.b[0]])) setSel(null); }, [shown.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (editing && editRef.current) { const el = editRef.current; el.focus(); if (window.matchMedia?.('(pointer: coarse)').matches) setTimeout(() => el.scrollIntoView?.({ block: 'center', behavior: 'smooth' }), 300); if (editing.type !== 'select' && editing.type !== 'date') { if (editing.typed) { const n = el.value.length; el.setSelectionRange?.(n, n); } else el.select?.(); } } // eslint-disable-next-line
  }, [editing?.r, editing?.c]);
  // 老式键盘导航 (TEXTAREA / 页面自己渲染的 input 还会用到)
  const onKeyDown = (e) => {
    const t = e.target;
    if (t.dataset.r === undefined) return;
    if (e.key === 'Enter' && t.tagName !== 'TEXTAREA') { e.preventDefault(); commitEdit(undefined, e.shiftKey ? 'up' : 'down'); }
    else if (e.key === 'Tab') { e.preventDefault(); commitEdit(undefined, e.shiftKey ? 'left' : 'right'); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelEdit(); }
  };
  // 粘贴一块 (制表符 / 换行): 只填进选中的区域 (Frank 11-07); 选一格 = 从这格铺整块; 选一片 = 只填这片, 剪贴板不够就重复
  const pasteBlock = (text) => {
    if (!range) return 0;
    const grid = text.replace(/\r/g, '').replace(/\n$/, '').split('\n').map((l) => l.split('\t'));
    const single = range.r0 === range.r1 && range.c0 === range.c1;
    const batch = [];
    const r1 = single ? Math.min(shown.length - 1, range.r0 + grid.length - 1) : range.r1;
    const c1 = single ? Math.min(vis.length - 1, range.c0 + Math.max(...grid.map((g) => g.length)) - 1) : range.c1;
    let n = 0;
    for (let r = range.r0; r <= r1; r++) for (let c = range.c0; c <= c1; c++) {
      const line = grid[(r - range.r0) % grid.length]; const v = line[(c - range.c0) % line.length];
      if (v === undefined) continue;
      const ed = editFor(r, c);
      if (ed && !ed.disabled) { const val = v.trim(); if (ed.type === 'select') { const hit = (ed.options || []).find(([ov, ol]) => ov === val || String(ol) === val); if (!hit) continue; if (setCell(r, c, hit[0], batch)) n++; } else if (setCell(r, c, val, batch)) n++; }
    }
    flush(batch); push(batch);
    if (!single || grid.length > 1 || grid[0].length > 1) setSel({ a: [range.r0, range.c0], b: [r1, c1] });
    flash(`已粘贴 ${n} 格`);
    return n;
  };
  const onPaste = () => {};

  // ── range selection + copy + batch fill ──
  const [sel, setSel] = useState(null); // {a:[r,c], b:[r,c]}
  const anchor = useRef(null);
  // 放行：选到别的行、点表格外面、换了筛选 / 分组 / 排序 → 留着的行按规矩走；选中的格跟着行走，不跟着行号走
  const releasePins = () => setPins((old) => {
    if (!old.size) return old;
    const s = selRef.current; const cur = shownRef.current;
    if (s && cur[s.a[0]] && cur[s.b[0]]) reselect.current = { a: rowKey(cur[s.a[0]]), b: rowKey(cur[s.b[0]]), ac: s.a[1], bc: s.b[1] };
    return new Map(); });
  const selRef = useRef(null); selRef.current = sel;
  useEffect(() => {
    if (!pins.size || editing || !sel) return;
    const r0 = Math.min(sel.a[0], sel.b[0]), r1 = Math.max(sel.a[0], sel.b[0]);
    const inSel = new Set(); for (let i = r0; i <= r1; i++) if (shown[i]) inSel.add(rowKey(shown[i]));
    if ([...pins.keys()].some((k) => !inSel.has(k))) releasePins();
  }, [sel, editing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { releasePins(); }, [gf.conds, gf.q, gf.any, gf.groups, gf.group, sort]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!pins.size) return undefined;
    const down = (e) => { const root = tableRef.current?.closest('.grid-root') || tableRef.current?.parentElement; if (root && !root.contains(e.target) && !e.target.closest?.('.cell-pop, .sugg, .rp-pop, .modal')) releasePins(); };
    document.addEventListener('pointerdown', down, true); return () => document.removeEventListener('pointerdown', down, true);
  }, [pins.size]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const w = reselect.current; if (!w || pins.size) return; reselect.current = null;
    const a = shown.findIndex((x) => rowKey(x) === w.a), b = shown.findIndex((x) => rowKey(x) === w.b);
    if (a >= 0 && b >= 0) { setSel({ a: [a, w.ac], b: [b, w.bc] }); anchor.current = [a, w.ac]; } else setSel(null);
  }, [shown, pins.size]); // eslint-disable-line react-hooks/exhaustive-deps
  const selecting = useRef(false);
  const range = sel && { r0: Math.min(sel.a[0], sel.b[0]), r1: Math.max(sel.a[0], sel.b[0]), c0: Math.min(sel.a[1], sel.b[1]), c1: Math.max(sel.a[1], sel.b[1]) };
  // 375 (Frank 11-18): 内容放不下的格子 —— 悬停出小框看全; 点一下选中时只把这一格放大浮在上面 (行高不变, 别的格子不动), 选别的就收回.
  const [tip, setTip] = useState(null); const tipT = useRef(null); const [zoom, setZoom] = useState(null);
  const truncOf = (td) => { if (!td || td.classList.contains('rowhead')) return null; const el = td.querySelector('.cell-txt') || td; if (el.scrollWidth <= el.clientWidth + 1 && td.scrollWidth <= td.clientWidth + 1) return null; const text = (td.innerText || '').trim(); return text ? text : null; };
  const cellOver = (e) => { const td = e.target.closest?.('td[data-cc]'); clearTimeout(tipT.current); if (!td || td.classList.contains('sel-a') || td.querySelector('.shared')) { setTip(null); return; }
    tipT.current = setTimeout(() => { const text = truncOf(td); if (!text) return setTip(null); const r = td.getBoundingClientRect(); setTip({ text, left: Math.max(8, Math.min(r.left, window.innerWidth - 368)), top: r.bottom + 4 }); }, 80); };
  const cellOut = () => { clearTimeout(tipT.current); setTip(null); };
  useEffect(() => {
    if (!sel || editing || !range || range.r0 !== range.r1 || range.c0 !== range.c1) { setZoom(null); return undefined; }
    const td = tableRef.current?.querySelector(`td[data-cr="${range.r0}"][data-cc="${range.c0}"]`); const text = truncOf(td);
    if (!text) { setZoom(null); return undefined; }
    const r = td.getBoundingClientRect(); setTip(null);
    setZoom({ text, left: Math.max(4, Math.min(r.left, window.innerWidth - Math.max(r.width, 240) - 8)), top: r.top, minWidth: r.width, minHeight: r.height });
    const off = () => setZoom(null); window.addEventListener('scroll', off, true); window.addEventListener('resize', off);
    return () => { window.removeEventListener('scroll', off, true); window.removeEventListener('resize', off); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, editing]);
  const inSel = (r, c) => range && r >= range.r0 && r <= range.r1 && c >= range.c0 && c <= range.c1;
  // 11-26 手机：手指按下不抢滑动（不拖选、不阻止默认），抬起时没怎么动才算「点」：可改的格子点一下直接进编辑
  const tapRef = useRef(null); const proxyRef = useRef(null);
  // 11-26 Frank：手机往右滑时，这一行是谁（名字 / 型号 / 单号）缩成一个小标签钉在左边；点它一下滑回最左
  const pinKey = pinFirst;
  const [slid, setSlid] = useState(false);
  useEffect(() => { const w = twRef.current; if (!w) return undefined; const f = () => setSlid(w.scrollLeft > 12); w.addEventListener('scroll', f, { passive: true }); return () => w.removeEventListener('scroll', f); }, []);
  useEffect(() => { const t = tableRef.current; const th = t?.querySelector('thead th.rowhead'); if (th) t.style.setProperty('--rh', `${th.offsetWidth}px`); });   // 手机钉住第一列时贴着行号那列
  const cellUp = (e, r, c) => {
    const t = tapRef.current; tapRef.current = null;
    if (e.pointerType !== 'touch' || !t || t.r !== r || t.c !== c || Math.hypot(e.clientX - t.x, e.clientY - t.y) > 10) return;
    if (slid && vis[c]?.key === pinKey) { twRef.current?.scrollTo({ left: 0, behavior: 'smooth' }); return; }
    if (e.target.closest('input,select,textarea,button,a,.cell-pop,.dp-pop,.cell-sel,.linkbtn')) return;
    if (editing && (editing.r !== r || editing.c !== c)) commitEdit();
    setSel({ a: [r, c], b: [r, c] }); anchor.current = [r, c];
    const ed = editFor(r, c);
    if (editing && editing.r === r && editing.c === c) return;
    if (onCellOpen || (ed && !ed.disabled)) proxyRef.current?.focus({ preventScroll: true });   // iPhone 只在手指点的那一刻允许弹键盘：先把键盘叫出来，编辑框出来后再把焦点交过去
    if (onCellOpen) onCellOpen(shown[r], vis[c].key); else if (ed && !ed.disabled) openEdit(r, c);
  };
  const cellDown = (e, r, c) => {
    if (e.pointerType === 'touch' && !e.target.closest('input,select,textarea')) { tapRef.current = { x: e.clientX, y: e.clientY, r, c }; return; }
    if (e.target.closest('input,select,textarea')) {
      if (e.shiftKey && anchor.current) { e.preventDefault(); setSel({ a: anchor.current, b: [r, c] }); }
      else anchor.current = [r, c];
      return;
    }
    if (e.target.closest('button,a,.cell-pop,.dp-pop,.cell-sel')) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();   // 拖选格子时不要浏览器自己的「选文字」(会把整张表涂蓝)
    // preventDefault 也拦掉了「点别处 = 输入框失焦」: 表外面的搜索框还拿着焦点, 打字会进搜索框而不是这一格 (11-27 自查, 询单页)
    { const ae = document.activeElement, tb = e.currentTarget.closest('table');
      if (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) && ae !== proxyRef.current && !(tb && tb.contains(ae))) ae.blur(); }
    if (editing && (editing.r !== r || editing.c !== c)) commitEdit();
    // 再点一下已选中的那一格 = 进编辑 (飞书; Frank 11-07); 已经在编辑这一格就不动
    if (!e.shiftKey && sel && sel.a[0] === r && sel.a[1] === c && sel.b[0] === r && sel.b[1] === c) {
      if (editing && editing.r === r && editing.c === c) return;
      if (onCellOpen) onCellOpen(shown[r], vis[c].key); else openEdit(r, c);
      return;
    }
    if (e.shiftKey && sel) setSel({ a: sel.a, b: [r, c] }); else setSel({ a: [r, c], b: [r, c] });
    if (colSel.size) setColSel(new Set());
    anchor.current = [r, c];
    selecting.current = true;
  };
  const cellEnter = (r, c) => { if (selecting.current) setSel((s) => s && { a: s.a, b: [r, c] }); };
  useEffect(() => { const up = () => { selecting.current = false; }; window.addEventListener('pointerup', up); return () => window.removeEventListener('pointerup', up); }, []);
  const [msg, setMsg] = useState('');
  const flash = (m) => { setMsg(m); setTimeout(() => setMsg(''), 1800); };
  const copySel = useCallback(async (withHead) => {
    if (!range) return 0;
    const lines = [];
    if (withHead) lines.push(vis.slice(range.c0, range.c1 + 1).map((c) => c.label).join('\t'));
    for (let r = range.r0; r <= range.r1; r++) {
      const cells = [];
      for (let c = range.c0; c <= range.c1; c++) {
        const ed = editFor(r, c);
        if (ed && !ed.disabled && editing?.r !== r) { cells.push(ed.type === 'select' ? String((ed.options || []).find(([v]) => v === ed.value)?.[1] ?? ed.value ?? '') : String(ed.value ?? '')); continue; }
        const td = tableRef.current.querySelector(`td[data-cr="${r}"][data-cc="${c}"]`);
        const inp = td?.querySelector('input,select');
        cells.push(inp ? (inp.tagName === 'SELECT' ? inp.selectedOptions[0]?.text : inp.value) : (td?.innerText || '').replace(/\s+/g, ' ').trim());
      }
      lines.push(cells.join('\t'));
    }
    // 263 (Frank 11-12): 只要复制就带行号 (贴到 Excel 第一列是序号); 表格里自己粘贴用不带行号的原块, 免得错一列
    const raw = lines.join('\n');
    const out = lines.map((ln, i) => (withHead && i === 0 ? '#' : String(range.r0 + i + (withHead ? 0 : 1))) + '\t' + ln).join('\n');
    if (!(await copyToClipboard(out))) return -1;
    LAST_COPY.out = out; LAST_COPY.raw = raw;
    return range.r1 - range.r0 + 1;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, vis, shown, editing]);
  useEffect(() => {
    const k = async (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c' && sel && !e.target.closest?.('input,textarea')) {
        if (!tableRef.current?.isConnected) return;
        e.preventDefault(); const n = await copySel(false); flash(n < 0 ? '浏览器不让复制' : `已复制 ${n} 行`);
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !editing && undo.length + redo.length > 0 && tableRef.current?.isConnected && !e.target.closest?.('input,textarea,select,[contenteditable]')) {
        e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return;
      }
      if (e.key === 'Escape' && !editing) { setSel(null); setColSel((c) => (c.size ? new Set() : c)); }
      if (!sel || editing || !tableRef.current?.isConnected || e.target.closest?.('input,textarea,select,[contenteditable]')) return;
      if (e.key === 'Enter' || (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey)) {
        const [r, c] = sel.a;
        if (shown[r] && vis[c]) {
          if (onCellOpen) { e.preventDefault(); onCellOpen(shown[r], vis[c].key, e.key === 'Enter' ? null : e.key); }
          else if (editFor(r, c)) { e.preventDefault(); openEdit(r, c, e.key === 'Enter' ? null : e.key); }
        }
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && range) {
        if (onClearSel) { e.preventDefault(); onClearSel(shown.slice(range.r0, range.r1 + 1), vis.slice(range.c0, range.c1 + 1).map((c) => c.key)); }
        else {
          let n = 0; const batch = [];
          for (let r = range.r0; r <= range.r1; r++) for (let c = range.c0; c <= range.c1; c++) { if (setCell(r, c, '', batch)) n++; }
          flush(batch); push(batch);
          if (n) { e.preventDefault(); flash(`已清空 ${n} 格`); }
        }
      }
      // 方向键移动选中格
      const dir = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1] }[e.key];
      if (dir) { const [r, c] = sel.b; const nr = r + dir[0], nc = c + dir[1]; if (shown[nr] && vis[nc]) { e.preventDefault(); if (e.shiftKey) setSel({ a: sel.a, b: [nr, nc] }); else { setSel({ a: [nr, nc], b: [nr, nc] }); anchor.current = [nr, nc]; } } }
    };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, editing, copySel, onCellOpen, onClearSel, shown, vis, range, undo, redo]);
  // 选中格子上 ⌘V: 页面接管 (onPasteSel, LineEntry) 或表格自己只填选中区域
  useEffect(() => {
    const p = (e) => {
      if (!sel || editing || !tableRef.current?.isConnected || e.target.closest?.('input,textarea,select')) return;
      let text = e.clipboardData?.getData('text/plain'); if (!text) return;
      if (LAST_COPY.out && text.replace(/\r/g, '') === LAST_COPY.out) text = LAST_COPY.raw;
      const r = range.r0, c = range.c0;
      if (!shown[r] || !vis[c]) return;
      e.preventDefault();
      if (onPasteSel) onPasteSel(shown[r], vis[c].key, text, shown.slice(range.r0, range.r1 + 1)); else pasteBlock(text);
    };
    window.addEventListener('paste', p); return () => window.removeEventListener('paste', p);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, editing, range, shown, vis, onPasteSel]);
  // 选中范围变了 → 告诉页面 (飞书: 选了格子 = 选了这几行)
  const selKey = range ? `${range.r0}-${range.r1}-${range.c0}-${range.c1}` : '';
  useEffect(() => {
    if (!onSelChange) return;
    onSelChange(range ? shown.slice(range.r0, range.r1 + 1) : [], range ? vis.slice(range.c0, range.c1 + 1).map((c) => c.key) : []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selKey]);
  const fillTargets = range ? (() => {
    const out = [];
    for (let r = range.r0; r <= range.r1; r++) for (let c = range.c0; c <= range.c1; c++) { const ed = editFor(r, c); if (ed && !ed.disabled && ed.type !== 'select') out.push(ed); }
    return out;
  })() : [];
  const [fillVal, setFillVal] = useState('');

  // ── 342 多列选中 (Frank 11-17): 在表头上按住左键横着拖 = 选一片列; Shift 点 = 选到这一列; ⌘/Ctrl 点 = 加 / 减一列.
  //    选中的列: 一起拖 (拖其中任意一列的 ⠿) / 一起隐藏 / ⌘C 一起复制 (连着的列). Esc 或点任意格子取消.
  const [colSel, setColSel] = useState(() => new Set());
  const colAnchor = useRef(null), skipSort = useRef(false);
  const selectCols = (keys) => {
    const set = new Set(keys); setColSel(set);
    const idx = vis.map((c, i) => (set.has(c.key) ? i : -1)).filter((i) => i >= 0);
    const contiguous = idx.length && idx[idx.length - 1] - idx[0] === idx.length - 1;
    if (contiguous && shown.length) { setSel({ a: [0, idx[0]], b: [shown.length - 1, idx[idx.length - 1]] }); anchor.current = [0, idx[0]]; } else setSel(null);
  };
  const headDown = (e, key) => {
    if (e.button !== 0 || e.target.closest('.grip,.funnel,.resizer')) return;
    const keys = vis.map((c) => c.key), i0 = keys.indexOf(key);
    if (e.shiftKey && colAnchor.current && keys.includes(colAnchor.current)) {
      const a = keys.indexOf(colAnchor.current); skipSort.current = true; e.preventDefault();
      selectCols(keys.slice(Math.min(a, i0), Math.max(a, i0) + 1)); return;
    }
    if (e.metaKey || e.ctrlKey) {
      skipSort.current = true; e.preventDefault(); colAnchor.current = key;
      const n = new Set(colSel); if (n.has(key)) n.delete(key); else n.add(key); selectCols([...n]); return;
    }
    if (e.pointerType === 'touch') return;   // 手机上横着划 = 滚动表格, 不选列
    skipSort.current = false;
    let moved = false;
    const move = (ev) => {
      const th = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('th[data-ck]');
      if (!th || !tableRef.current?.contains(th)) return;
      const i1 = keys.indexOf(th.dataset.ck); if (i1 < 0) return;
      if (!moved && i1 === i0) return;
      moved = true; skipSort.current = true; colAnchor.current = key;
      selectCols(keys.slice(Math.min(i0, i1), Math.max(i0, i1) + 1));
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); if (!moved) colAnchor.current = key; setTimeout(() => { skipSort.current = false; }, 0); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const hideCols = () => { const ks = [...colSel]; setLayout((l) => ({ ...l, hidden: [...new Set([...l.hidden, ...ks])] })); setColSel(new Set()); setSel(null); flash(`已隐藏 ${ks.length} 列（在「☷ 列」里可以再打开）`); };

  // ── column drag with live neighbour shifting ──
  const [drag, setDrag] = useState(null);
  const startBlockDrag = (e) => {
    // 一次拖一整块: 选中的列跟着鼠标走, 蓝色竖线 = 放下的位置
    const ths = [...tableRef.current.querySelectorAll('thead th[data-ck]')];
    const rects = ths.map((th) => th.getBoundingClientRect());
    const keys = vis.map((c) => c.key);
    const x0 = e.clientX; const box = tableRef.current.parentElement, sl0 = box.scrollLeft;
    const tLeft = tableRef.current.getBoundingClientRect().left;
    const es = edgeScroller(box);
    let state = { block: true, keys: keys.filter((k) => colSel.has(k)), dx: 0, at: null, x: null };
    setDrag(state);
    const move = (ev) => {
      es.update(ev, { y: false });
      const sc = box.scrollLeft - sl0, px = ev.clientX + sc;
      let at = keys.length;   // 插到第几列前面 (按原来的列序)
      for (let i = 0; i < keys.length; i++) if (px < rects[i].left + rects[i].width / 2) { at = i; break; }
      const edge = at < keys.length ? rects[at].left : rects[keys.length - 1].right;
      state = { ...state, dx: ev.clientX - x0 + sc, at, x: edge - tLeft };
      setDrag(state);
    };
    const up = () => {
      es.stop(); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      if (state.at != null) {
        const blk = state.keys, before = keys.slice(0, state.at).filter((k) => !blk.includes(k)), after = keys.slice(state.at).filter((k) => !blk.includes(k));
        const next = [...before, ...blk, ...after];
        if (next.join() !== keys.join()) { setLayout((l) => ({ ...l, order: [...next, ...l.order.filter((x) => !next.includes(x))] })); if (navigator.vibrate) navigator.vibrate(8); }
      }
      setDrag(null);
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const startDrag = (e, key) => {
    e.preventDefault(); e.stopPropagation();
    if (colSel.size > 1 && colSel.has(key)) return startBlockDrag(e);
    const ths = [...tableRef.current.querySelectorAll('thead th[data-ck]')];
    const widths = ths.map((th) => th.getBoundingClientRect().width);
    const lefts = ths.map((th) => th.getBoundingClientRect().left);
    const from = vis.findIndex((c) => c.key === key);
    const x0 = e.clientX;
    let state = { key, from, to: from, dx: 0, widths, lefts };
    setDrag(state);
    const box = tableRef.current.parentElement, sl0 = box.scrollLeft;
    const es = edgeScroller(box); let last = null;
    const onScroll = () => last && move(last, true);
    box.addEventListener('scroll', onScroll);
    function move(ev, fromScroll) {
      if (!fromScroll) { es.update(ev, { y: false }); last = { clientX: ev.clientX, clientY: ev.clientY }; }
      const dx = ev.clientX - x0 + (box.scrollLeft - sl0);
      const center = lefts[from] + widths[from] / 2 + dx;
      const mid = (i) => lefts[i] + widths[i] / 2;
      let to = from;
      for (let i = from + 1; i < lefts.length; i++) if (center > mid(i)) to = i;
      for (let i = from - 1; i >= 0; i--) if (center < mid(i)) to = i;
      state = { ...state, dx, to };
      setDrag(state);
    }
    const up = () => {
      es.stop(); box.removeEventListener('scroll', onScroll);
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      if (state.to !== state.from) {
        const keys = vis.map((c) => c.key);
        const [k] = keys.splice(state.from, 1); keys.splice(state.to, 0, k);
        setLayout((l) => ({ ...l, order: [...keys, ...l.order.filter((x) => !keys.includes(x))] }));
        if (navigator.vibrate) navigator.vibrate(8);
      }
      setDrag(null);
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const dragCss = useMemo(() => {
    if (!drag) return '';
    if (drag.block) return drag.keys.map((k) => `#${gid} [data-ck="${k}"]{transform:translateX(${drag.dx}px);transition:none;position:relative;z-index:6;background:#e3ecf9!important;opacity:.92}`).join('\n');
    const { from, to, dx, widths } = drag;
    const rules = [`#${gid} [data-ck]{transition:transform .22s cubic-bezier(.2,.8,.2,1)}`];
    vis.forEach((c, i) => {
      let x = 0;
      if (i === from) x = dx;
      else if (from < to && i > from && i <= to) x = -widths[from];
      else if (from > to && i < from && i >= to) x = widths[from];
      if (x) rules.push(`#${gid} [data-ck="${c.key}"]{transform:translateX(${x}px)}`);
    });
    rules.push(`#${gid} [data-ck="${vis[from].key}"]{transition:none;position:relative;z-index:6;background:#e3ecf9!important;box-shadow:0 6px 18px #0f2a5230}`);
    return rules.join('\n');
  }, [drag, vis, gid]);

  const rowDragCss = useMemo(() => {
    if (!dragRow?.tops) return '';
    const { block, from, over, dy, tops, hs, n } = dragRow;
    const idx = [...Array(n).keys()];
    const order = shift(idx, block, over, over > from) || idx;
    const newTop = []; let acc = tops[0] || 0; order.forEach((i) => { newTop[i] = acc; acc += hs[i] || 0; });
    const R = [`#${gid} tbody tr[data-row] > td{transition:transform .16s cubic-bezier(.2,.8,.2,1)}`];
    idx.forEach((i) => {
      if (block.has(i)) R.push(`#${gid} tbody tr[data-row="${i}"] > td{transform:translateY(${dy}px);transition:none;position:relative;z-index:6;background:#e3ecf9!important;box-shadow:0 6px 18px #0f2a5222}`);
      else { const off = (newTop[i] ?? tops[i]) - tops[i]; if (off) R.push(`#${gid} tbody tr[data-row="${i}"] > td{transform:translateY(${off}px)}`); }
    });
    return R.join('\n');
  }, [dragRow, gid]);   // eslint-disable-line react-hooks/exhaustive-deps

  // ── column resize + double-click auto-fit ──
  const startResize = (e, key) => {
    e.preventDefault(); e.stopPropagation();
    const th = e.currentTarget.parentElement;
    const w0 = th.getBoundingClientRect().width, x0 = e.clientX;
    // 12-17 Frank：拖一列只改这一列，别的列一动不动；总宽跟着变（窄了表就窄，宽了右边滑）。所以开拖那一刻把每一列现在的宽都定住。
    const now = frozenNow();
    const move = (ev) => setLayout((l) => ({ ...l, widths: { ...now, ...l.widths, [key]: Math.max(48, Math.round(w0 + ev.clientX - x0)) } }));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const autoFit = (e, key) => {
    e.preventDefault(); e.stopPropagation();
    const cells = [...tableRef.current.querySelectorAll(`[data-ck="${key}"]`)];
    let w = 48;
    for (const el of cells) {
      const inp = el.querySelector('input,select');
      const content = inp ? (inp.value || inp.placeholder || '').length * 9 + 40 : el.scrollWidth;
      const inner = el.firstElementChild?.scrollWidth || 0;
      w = Math.max(w, content, inner + 24);
    }
    const now = frozenNow();
    setLayout((l) => ({ ...l, widths: { ...now, ...l.widths, [key]: Math.min(520, Math.ceil(w)) } }));
  };
  // 每一列现在实际多宽（已经定过的不动）
  const frozenNow = () => {
    const out = {};
    for (const th of tableRef.current?.querySelectorAll('thead th[data-ck]') || []) { const k = th.getAttribute('data-ck'); if (!(k in layout.widths)) out[k] = Math.round(th.getBoundingClientRect().width); }
    return out;
  };

  // ── which fill column is active (glow) ──
  const [activeCol, setActiveCol] = useState(null);

  // ── column menu / filter popover ──
  const [menu, setMenu] = useState(false);
  const menuRef = useOutside(menu, () => setMenu(false));
  const moreWrap = useOutside(more, () => setMore(false));
  const [fpop, setFpop] = useState(null); // key of open filter
  const [fpopAt, setFpopAt] = useState({ left: 0, top: 0 });
  const fRef = useOutside(!!fpop, () => setFpop(null));
  const toggleCol = (k) => setLayout((l) => ({ ...l, hidden: l.hidden.includes(k) ? l.hidden.filter((x) => x !== k) : [...l.hidden, k] }));

  const allSel = selectable && shown.length > 0 && shown.every((r) => selectable.selected.has(rowKey(r)));
  // 删行 (Frank 11-09): 不再有行尾小叉; 勾选的行优先, 否则是点行号 / 拖出来的选区覆盖的行
  // 行操作 (Frank 11-12 「操作按钮不放格子里」): 页面给 rowActions=[{label, tone, when(row), run(row)}], 点中一行 (或只勾一行) → 表格上方出这一行能做的按钮
  const actRow = !rowActions?.length ? null : selectable?.selected?.size === 1 ? shown.find((r) => selectable.selected.has(rowKey(r))) : (range && range.r0 === range.r1 ? shown[range.r0] : null);
  const actList = actRow ? rowActions.filter((a) => !a.danger && (!a.when || a.when(actRow))) : [];
  const dangerActs = (rowActions || []).filter((a) => a.danger);
  const checkedRows = selectable?.selected?.size ? shown.filter((r) => selectable.selected.has(rowKey(r))) : [];
  // 12-03 Frank：勾了行就有操作 —— 复制 / 导出所选 / 删除（只有这张表本来就允许删的才有）/ 取消
  const copyRows = async (rs) => {
    const cols = vis.filter((c) => c.label && typeof c.label === 'string');
    const txt = (c, r) => { const v = cellValue(c, r); return String(v == null ? '' : (typeof v === 'object' || (c.render && v === '')) ? (renderedText(c, r) ?? '') : v).replace(/[\t\n]+/g, ' '); };
    const lines = [cols.map((c) => c.label).join('\t'), ...rs.map((r) => cols.map((c) => txt(c, r)).join('\t'))];
    try { await navigator.clipboard.writeText(lines.join('\n')); flash(`已复制 ${rs.length} 行（含表头），可以直接粘到 Excel`); } catch { flash('浏览器不让复制'); }
  };
  const canDelHere = !!onDelete || dangerActs.length > 0;
  const dangerBtns = dangerActs.map((a) => { const rs = checkedRows.filter((r) => !a.when || a.when(r)); return <button type="button" key={a.label} className="btn sm danger ghost" disabled={!rs.length} title={rs.length ? '' : '先在行号旁勾选要处理的行'} onClick={() => setDangerAsk({ a, rs })}>{a.label}{rs.length ? `（选中的 ${rs.length} 条）` : ''}</button>; });
  const selBar = checkedRows.length > 0 ? (
    <span className="row selbar" style={{ gap: 4 }}>
      <span className="pill blue">已选 {checkedRows.length} 行</span>
      {(selActions || []).map((a) => { const rs = checkedRows.filter((r) => !a.when || a.when(r)); return <button type="button" key={a.label} className="btn sm primary" disabled={!rs.length} title={a.title || ''} onClick={() => a.run(rs)}>{a.label}{rs.length !== checkedRows.length ? `（${rs.length}）` : ''}</button>; })}
      <button type="button" className="btn sm" onClick={() => copyRows(checkedRows)}>复制</button>
      {canExport && <button type="button" className="btn sm hide-m" onClick={() => exportXlsx(checkedRows)}>⇩ 导出所选</button>}
      {dangerBtns}
      {onDelete && <button type="button" className="btn sm danger" title="删掉勾选的行；删错了点「撤销」" onClick={() => { const rs = checkedRows; setSel(null); selectable.onChange(new Set()); onDelete(rs[0], shown.indexOf(rs[0]), rs); }}>🗑 删 {checkedRows.length} 行</button>}
      {!canDelHere && <Info>这张表不能直接删行：这里的数是由单据算出来的（比如库存靠出入库、盘点变动），要改去对应的单据里改，系统会留下记录。</Info>}
      <button type="button" className="btn sm ghost" onClick={() => selectable.onChange(new Set())}>取消选择</button>
    </span>) : dangerBtns;
  const delRows = useMemo(() => {
    if (!onDelete) return [];
    if (selectable?.selected?.size) return shown.filter((r) => selectable.selected.has(rowKey(r)));
    if (sel && range) return shown.slice(range.r0, range.r1 + 1);
    return [];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onDelete, selectable?.selected, sel, shown]);
  const colIdx = Object.fromEntries(vis.map((c, i) => [c.key, i]));
  const footObj0 = typeof foot === 'function' ? foot(shown) : foot;
  // 586 (Frank 12-07)：页面没给合计行、但列标了 sum 的表，底下自动长一行合计（跟着筛选变，和别的合计行一样冻结在屏幕底边）
  const autoFoot = (() => {
    if (footObj0 || shown.length < 2) return null;
    const cs = vis.filter((c) => c.sum === true && isNumCol(c)); if (!cs.length) return null;
    const o = {}; for (const c of cs) o[c.key] = shown.reduce((x, r) => x + (Number(cellValue(c, r)) || 0), 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
    const lead = vis.find((c) => !(c.key in o)); if (lead && vis.indexOf(lead) < vis.findIndex((c) => c.key in o)) o[lead.key] = `合计 · ${shown.length.toLocaleString('en-US')} 行`;
    return o;
  })();
  const footObj = footObj0 || autoFoot;
  const footObjKeys = new Set(Object.keys(footObj || {}).filter((k) => footObj[k] !== "" && footObj[k] != null));
  const isFill0 = (c) => c.fill || (!!c.edit && shown.some((r, i) => { const ed = c.edit(r, i); return ed && !ed.disabled; }));
  // 12-04 Frank：表头 ▾「是否为必填」—— 中方定哪列蓝底（全公司一样）；没定过照原来（能填的列蓝底）
  const isFill = (c) => (colLbl[c.key]?.req != null ? !!colLbl[c.key].req : isFill0(c));
  // 有可编辑列的表: 点格子 = 选格子, 不再整行打开; 打开走行号旁的 ↗ (飞书的「查看」)
  const hasEdit = vis.some((c) => !!c.edit);
  // 11-11 Frank 207 (底层统一): 点格子 = 选中, 永远不整行打开; 打开走单号 / 名字链接或行号旁 ↗
  const rowOpen = null;
  // 页面可以让表格选中某一格 (Excel: 回车后跳到下一行同一列)
  if (api) api.current = { select: (rowK, colK, dr = 0) => { const r = shown.findIndex((x) => rowKey(x) === rowK) + dr; const c = vis.findIndex((x) => x.key === colK); if (r >= 0 && r < shown.length && c >= 0) { setSel({ a: [r, c], b: [r, c] }); anchor.current = [r, c]; } } };
  // Frank 11-09 16:15 定: 鼠标滚轮 = 上下滚页面 (不动表格左右); 按住 Shift 滚轮 = 表格左右滚; 触控板横滑照旧
  const twRef = useRef(null);
  // 12-03 Frank：行号那一格按「⋮⋮ + 勾选框 + 行号位数 + ↗」算宽，四位数行号也不和勾选框叠在一起
  const rhW = narrow ? Math.round(12 + (selectable ? 20 : 0) + Math.max(2, String(shown.length).length) * 8)   // 12-22 手机：行号列瘦一半，点行号 = 看这一行全部
    : Math.round(14 + (selectable ? 20 : 0) + Math.max(2, String(shown.length).length) * 8 + (onRowClick ? 26 : 0) + 8);
  const [rowSheet, setRowSheet] = useState(null);
  // 12-03 Frank：冻结表头 —— 整页往下滑时表头贴在顶栏下面（表格外框要左右滑，CSS sticky 管不到整页，所以按滚动位置把表头往下挪）
  useEffect(() => {
    if (maxHeight) return undefined;
    const t = tableRef.current; if (!t || t.closest('.modal, .drawer, [role=dialog]')) return undefined;
    let raf = 0;
    const upd = () => { raf = 0; const tb = t.tHead; if (!tb) return;
      const bars = [document.querySelector('header.top'), document.querySelector('.content .pagehead')]; let top = 0; for (const b of bars) { if (!b) continue; const cs = getComputedStyle(b); if (cs.position === 'sticky' || cs.position === 'fixed') top = Math.max(top, b.getBoundingClientRect().bottom); }   /* 顶栏 + 钉住的页面标题条，表头贴在它们下面 */
      const r = t.getBoundingClientRect(); const room = r.height - tb.offsetHeight - 36;
      const off = room > 0 ? Math.min(Math.max(0, top - r.top), room) : 0;
      t.style.setProperty('--hy', `${Math.round(off)}px`); t.classList.toggle('head-float', off > 0);
      // 12-05 Frank：合计行也冻结 —— 表格比屏幕长时，合计贴在屏幕底边，滑到表尾就回到原位
      const tf = t.tFoot; if (tf) { const vh = window.innerHeight; const froom = r.height - tb.offsetHeight - tf.offsetHeight - 36;
        const up = froom > 0 && r.top < vh - tf.offsetHeight - tb.offsetHeight ? Math.min(Math.max(0, r.bottom - vh), froom) : 0;
        t.style.setProperty('--fy', `${-Math.round(up)}px`); t.classList.toggle('foot-float', up > 0); } 
      // 586：表比一屏半还长、正在屏幕里 → 右下角出「到顶 / 到底」
      const lg = r.height > window.innerHeight * 1.5 && r.top < window.innerHeight - 120 && r.bottom > 160;
      if (lg !== jumpOn.current) { jumpOn.current = lg; setJump(lg); } };
    // 651（12-23 Frank：往下滑能看到一条缝）：表头是跟着滚动位置算出来的，手指滑的时候永远慢半拍 → 和标题条之间露出一条缝。
    // 滑动当中换成一条真正钉死的复制表头（不用算，不会慢）；停下来 140 毫秒换回真表头，▾ 照样能点
    let fx = null; let idle = 0;
    const barTop = () => { let top = 0; for (const b of [document.querySelector('header.top'), document.querySelector('.content .pagehead')]) { if (!b) continue; const p = getComputedStyle(b).position; if (p === 'sticky' || p === 'fixed') top = Math.max(top, b.getBoundingClientRect().bottom); } return top; };
    const drop = () => { if (fx) { fx.remove(); fx = null; t.classList.remove('head-ghost'); } };
    const ghost = () => {
      const tb = t.tHead; const tw = t.parentElement; if (!tb || !tw) return; const r = t.getBoundingClientRect(); const top = barTop();
      if (r.top >= top - 1 || r.bottom < top + tb.offsetHeight + 36 || document.querySelector('.overlay, .menu, .slot-sheet')) return drop();
      const w = tw.getBoundingClientRect();
      if (!fx) {
        fx = document.createElement('div'); fx.className = 'hf-fix'; fx.setAttribute('aria-hidden', 'true');
        const ct = document.createElement('table'); ct.className = t.className.replace('head-float', '').replace('foot-float', ''); ct.style.cssText = `width:${r.width}px;table-layout:fixed;margin:0`;
        const h = tb.cloneNode(true); const src = tb.querySelectorAll('th'); h.querySelectorAll('th').forEach((c, i) => { c.style.width = c.style.minWidth = c.style.maxWidth = `${src[i].getBoundingClientRect().width}px`; }); h.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id'));
        ct.append(h); fx.append(ct); (tw.parentElement || tw).append(fx); t.classList.add('head-ghost');
      }
      fx.style.cssText = `top:${Math.floor(top) - 1}px;left:${w.left}px;width:${w.width}px`; fx.scrollLeft = tw.scrollLeft;
    };
    const on = (e) => {
      if (e?.type === 'scroll' && (e.target === document || e.target === window)) { ghost(); clearTimeout(idle); idle = setTimeout(() => { upd(); drop(); }, 140); }
      if (!raf) raf = requestAnimationFrame(upd); };
    window.addEventListener('scroll', on, { capture: true, passive: true }); window.addEventListener('resize', on);
    upd();
    return () => { drop(); clearTimeout(idle); window.removeEventListener('scroll', on, { capture: true }); window.removeEventListener('resize', on); if (raf) cancelAnimationFrame(raf); };
  }, [maxHeight, shown.length]);
  const toEnd = useRef(false);
  useEffect(() => { if (!toEnd.current || lim < shown.length) return; toEnd.current = false; tableRef.current?.scrollIntoView({ block: 'end' }); }, [lim, shown.length]);
  const jumpTo = (end) => { const t = tableRef.current; if (!t) return;
    if (end) { toEnd.current = true; if (lim < shown.length) setLim(shown.length); else { toEnd.current = false; t.scrollIntoView({ block: 'end' }); } }
    else window.scrollTo({ top: Math.max(0, window.scrollY + t.getBoundingClientRect().top - 170) }); };
  // 11-26 Frank：有自己上下滚动条的表（maxHeight），点中表格后上下滑才滑表格；点外面就恢复成滑页面
  // 12-15 Frank：ownScroll = 这块明细一打开就算「进到表里」，鼠标在上面滑只滑表、滑到头也不带页面（指标 ☰ 明细用）
  const inDetail = useContext(DetailScroll); const own = ownScroll || inDetail;
  const [twOnS, setTwOn] = useState(false); const twOn = own || twOnS;
  useEffect(() => {
    if (!maxHeight || !twOnS || own) return undefined;
    const off = (e) => { if (!twRef.current?.closest('.grid')?.contains(e.target)) setTwOn(false); };
    const esc = (e) => { if (e.key === 'Escape') setTwOn(false); };
    document.addEventListener('pointerdown', off, true); window.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', off, true); window.removeEventListener('keydown', esc); };
  }, [maxHeight, twOnS, own]);
  useEffect(() => {
    const w = twRef.current; if (!w) return undefined;
    const onWheel = (e) => {
      if (!e.shiftKey) return;                                   // 不按 Shift: 交给浏览器, 照常上下滚
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;       // 系统已经把 Shift 滚轮转成横向 (Mac): 浏览器自己处理
      if (w.scrollWidth <= w.clientWidth + 2) return;
      const before = w.scrollLeft; w.scrollLeft += e.deltaY; if (w.scrollLeft !== before) e.preventDefault();
    };
    w.addEventListener('wheel', onWheel, { passive: false });
    return () => w.removeEventListener('wheel', onWheel);
  }, []);
  // 421: 表格往右滑到组名看不见了 → 组名浮在行号右边 (前提是那里没有合计数字, 免得盖住)
  useEffect(() => {
    const w = twRef.current; if (!w || !groupDefs.length) { w?.classList.remove('grp-past'); return undefined; }
    const upd = () => {
      const lab = w.querySelector('tr.grp-row > td:nth-child(2)'); const rh = w.querySelector('tr.grp-row > td.rowhead');
      if (!lab || !rh) return;
      const edge = rh.getBoundingClientRect().right; const past = lab.getBoundingClientRect().right < edge + 120;
      const blocked = [...w.querySelectorAll('tr.grp-row:not(.grp-gap) td.grp-sum')].slice(0, 12).some((td) => { const b = td.getBoundingClientRect(); return b.right > edge && b.left < edge + 230; });
      w.classList.toggle('grp-past', past && !blocked);
    };
    upd(); w.addEventListener('scroll', upd, { passive: true }); window.addEventListener('resize', upd);
    return () => { w.removeEventListener('scroll', upd); window.removeEventListener('resize', upd); };
  });
  // 430 (Frank 11-19, 全站, 照飞书): 选中两格以上 → 屏幕下方小浮条: 平均值 · 计数 · 求和 (只算数字格; 文字格只计数)
  const selStats = useMemo(() => {
    if (!range || editing) return null;
    if (range.r0 === range.r1 && range.c0 === range.c1) return null;
    let count = 0, nums = 0, sum = 0;
    for (let r = range.r0; r <= range.r1 && r < shown.length; r++) for (let c = range.c0; c <= range.c1 && c < vis.length; c++) {
      const col = vis[c]; if (!col) continue;
      let v = cellValue(col, shown[r]); if (v == null || v === '') continue;
      count += 1;
      if (typeof v === 'string') { const t = v.replace(/[,\s]/g, ''); if (/^-?\d+(\.\d+)?%?$/.test(t)) v = parseFloat(t); }
      if (typeof v === 'number' && Number.isFinite(v)) { nums += 1; sum += v; }
    }
    return count > 1 ? { count, nums, sum } : null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, editing, shown, vis]);
  // 有一列被拖过 → 整张表每列都按定好的宽（没定的用默认宽），表总宽 = 各列相加，不再撑满 100%
  const frozen = Object.keys(layout.widths || {}).length > 0;
  const widthStyle = (c) => { const w = layout.widths[c.key] || (frozen ? c.w || 120 : 0); return w ? { width: w, minWidth: w, maxWidth: w } : { minWidth: c.w, maxWidth: Math.max(c.w * 2.5, 220) }; };

  return (
    <div id={gid} className={`grid ${userPin ? 'has-upin' : ''}`} style={{ '--cell-px': `${PAD_PX[gridAlign().pad] ?? 10}px` }} onKeyDown={onKeyDown} onPaste={onPaste}>
      {jump && createPortal(<div className="grid-jump"><button type="button" title="到表格最上面" onClick={() => jumpTo(false)}>⤒ 到顶</button><button type="button" title={`到表格最下面（共 ${shown.length} 行）`} onClick={() => jumpTo(true)}>⤓ 到底</button></div>, document.body)}
      {selStats && createPortal(<div className="sel-stats" role="status">{selStats.nums > 0 && <><span>平均值 <b>{fmtStat(selStats.sum / selStats.nums)}</b></span><i /></>}<span>计数 <b>{selStats.count}</b></span>{selStats.nums > 0 && <><i /><span>求和 <b>{fmtStat(selStats.sum)}</b></span></>}</div>, document.body)}
      <style>{dragCss}{rowDragCss ? '\n' + rowDragCss : ''}</style>
      {gpanel && <GroupPanel at={gpanel} cols={filterCols} valuesOf={(k) => { const c = byKey[k]; if (!c) return []; return [...new Set(rows.map((r) => gvOf(c, r)))].sort((x, y) => (x === '' ? 1 : y === '' ? -1 : x.localeCompare(y, 'zh-CN', { numeric: true }))); }} groups={Array.isArray(gf.groups) && gf.groups.length ? gf.groups : groupDefs} setGroups={setGroups} onClose={() => setGpanel(null)} />}
      {tip && createPortal(<div className="cell-tip" style={{ left: tip.left, top: tip.top }}>{tip.text}</div>, document.body)}
      {zoom && createPortal(<div className="cell-zoom" style={{ left: zoom.left, top: zoom.top, minWidth: zoom.minWidth, minHeight: zoom.minHeight }}>{zoom.text}</div>, document.body)}
      {dangerAsk && <Modal title={`${dangerAsk.a.label}？`} risk="yellow" onClose={() => { setDangerAsk(null); setDangerCode(''); }} footer={<><button type="button" className="btn" onClick={() => { setDangerAsk(null); setDangerCode(''); }}>不动</button><button type="button" className="btn danger" disabled={dangerAsk.rs.length >= 5 && dangerCode.trim() !== String(dangerAsk.rs.length)} onClick={async () => { const { a, rs } = dangerAsk; setDangerAsk(null); setDangerCode(''); for (const r of rs) await a.run(r); selectable?.onChange?.(new Set()); }}>{dangerAsk.a.label} {dangerAsk.rs.length} 条</button></>}>
        <div className="stack" style={{ gap: 6 }}><div className="small muted">{dangerAsk.a.warn || '这个动作撤不回来。要处理的是下面这几条：'}</div>
          {dangerAsk.rs.slice(0, 12).map((r) => <div key={rowKey(r)} className="small">· {dangerAsk.a.describe ? dangerAsk.a.describe(r) : (r.name || r.biz_no || r.customer_name || r.label || rowKey(r))}</div>)}
          {dangerAsk.rs.length > 12 && <div className="small muted">…还有 {dangerAsk.rs.length - 12} 条</div>}
          {dangerAsk.rs.length >= 5 && <label className="field req" style={{ marginTop: 6 }}><span className="small">一次处理 {dangerAsk.rs.length} 条，防手滑：请输入数字 <b>{dangerAsk.rs.length}</b> 确认</span><input className="in" inputMode="numeric" autoFocus value={dangerCode} onChange={(e) => setDangerCode(e.target.value)} /></label>}</div>
      </Modal>}
      {colMenu && byKey[colMenu.key] && <ColMenu at={colMenu.at} col={byKey[colMenu.key]} sort={sort} filtered={liveConds.some((x) => x.key === colMenu.key)} grouped={groupDefs.length > 0} firstGroup={groupDefs[0]?.key === colMenu.key} pinned={userPin === colMenu.key} hiddenN={layout.hidden.filter((k) => byKey[k]?.label).length} onClose={() => setColMenu(null)} onPick={colPick} />}
      {rename && <RenameCol r={rename} gridId={id} onClose={() => setRename(null)} />}
      {colRoles && <ColRoles r={colRoles} gridId={id} onClose={() => setColRoles(null)} />}
      {panel && <FilterPanel at={panel} cols={filterCols} isNum={isNumCol} optionsOf={optionsOf} conds={filters} setConds={setFilters} any={gf.any} setAny={(v) => setGf((g) => ({ ...g, any: v }))} onClose={() => setPanel(null)} />}
      {optOpen && <TableOptionsModal table={table} opts={tbl.opts} builtin={baseColumns.filter((c) => c.label).map((c) => c.label)} onClose={() => setOptOpen(false)} onSaved={() => { setOptOpen(false); setTblTick((x) => x + 1); }} />}
      {noTools && onDelete && !checkedRows.length && delRows.length > 0 && (
        <div className="grid-tools" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn sm danger" onClick={() => { const rs = delRows; setSel(null); if (selectable?.onChange) selectable.onChange(new Set()); onDelete(rs[0], shown.indexOf(rs[0]), rs); }}>🗑 删 {delRows.length} 行</button>
        </div>)}
      {noTools && !rowActions?.length && checkedRows.length > 0 && <div className="grid-tools">{selBar}</div>}
      {noTools && rowActions?.length > 0 && (
        <div className="grid-tools">{actRow ? (
          <span className="row-acts"><span className="small">第 {shown.indexOf(actRow) + 1} 行：</span>
            {actList.map((a) => <button type="button" key={a.label} className={`btn sm ${a.tone || 'primary'}`} onClick={() => a.run(actRow)}>{a.label}</button>)}
            {!actList.length && <span className="small muted">这一行现在没有要做的</span>}</span>
        ) : <span className="small muted row-acts-hint">点一行来操作<Info>点中表里的一行，这里就会出现这一行能做的事：{rowActions.filter((a) => !a.danger).map((a) => a.label).join('、')}。</Info></span>}{selBar}</div>)}
      {!noTools && compactTools && !toolsOpen && (
        <div className="grid-tools mini">{rowActions?.length > 0 && (actRow ? (
          <span className="row-acts"><span className="small">第 {shown.indexOf(actRow) + 1} 行：</span>
            {actList.map((a) => <button type="button" key={a.label} className={`btn sm ${a.tone || 'primary'}`} onClick={() => a.run(actRow)}>{a.label}</button>)}
            {!actList.length && <span className="small muted">这一行现在没有要做的</span>}</span>
        ) : <span className="small muted row-acts-hint">点一行来操作<Info>点中表里的一行，这里就会出现这一行能做的事：{rowActions.filter((a) => !a.danger).map((a) => a.label).join('、')}。</Info></span>)}{checkedRows.length > 0 && selBar}<span className="grow" />{nFilters > 0 && <span className="pill blue">筛出 {shown.length}/{rows.length} 行</span>}<button type="button" className="btn sm ghost" title="筛选 / 搜索 / 显示哪些列" onClick={() => setToolsOpen(true)}>⏷ ☷</button></div>)}
      {!noTools && (!compactTools || toolsOpen) && (
        <div className={`grid-tools ${asCards ? 'as-cards' : ''}`}>
          {(lineCards || (listCard && narrow)) && rows.length > 0 && <ViewSwitch cards={lineV} onChange={setLineV} />}{tools}
          {/* 减法巡检 A2 (11-17): 订单里的小表 (slimTools) 平时不摆筛选 / 搜索 / 筛选方案, 点右边 ⏷ 才展开; 有筛选在生效时一直显示 */}
          {(!slimTools || toolsOpen || nFilters > 0) && <>
          <span className="gf-askwrap">
          <input className="in sm gf-search" placeholder={narrow ? '⌕ 搜索' : '⌕ 搜这张表 · 日期 / 名字 / 型号 / 状态…'} value={gf.q || ''} onChange={(e) => setGf((g) => ({ ...g, q: e.target.value }))}
            onFocus={() => setAskFocus(true)} onBlur={() => setTimeout(() => setAskFocus(false), 150)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); askCommit(); } else if (e.key === 'Escape' && gf.q) { e.stopPropagation(); setGf((g) => ({ ...g, q: '' })); } }} />
          {askFocus && ask && (ask.items.length > 0 || ask.alts.length > 0 || ask.rest) && <div className="gf-askpop" onMouseDown={(e) => e.preventDefault()}>
            <div className="small muted">我是这么理解的：</div>
            <div className="gf-askchips">
              {ask.items.filter((x) => !askOff.has(x.label)).map((x) => <span key={x.label} className="ask-chip">{x.label}<button type="button" aria-label="去掉" onClick={() => setAskOff(new Set([...askOff, x.label]))}>×</button></span>)}
              {ask.alts.map((x) => <button type="button" key={x.label} className={`ask-chip maybe ${askOn.has(x.label) ? 'on' : ''}`} title={`「${x.from}」是不是这个？点一下${askOn.has(x.label) ? '取消' : '用它'}`} onClick={() => { const n = new Set(askOn); if (n.has(x.label)) n.delete(x.label); else n.add(x.label); setAskOn(n); }}>{x.label} ?</button>)}
              {ask.rest && <span className="ask-chip plain">按字面找「{ask.rest}」</span>}
            </div>
            <div className="small muted">找到 {shown.length} 行 · 回车 = 固定成筛选{ask.open && shown.length === 1 && onRowClick ? '，直接打开这一行' : ''}</div>
          </div>}
          </span>
          <button type="button" ref={panelBtn} className={`btn sm gf-keep ${liveConds.length ? 'primary' : ''}`} onClick={(e) => (panel ? setPanel(null) : openPanel(null, e.currentTarget))} title={panel ? undefined : '筛选：可以叠加多个条件'}>⏷ 筛选{liveConds.length ? ` ${liveConds.length}` : ''}</button>
          {liveConds.map((f) => <span key={f.id} className="pill blue gf-chip gf-keep" onClick={(e) => openPanel(byKey[f.key], e.currentTarget)} title="点开修改">{byKey[f.key].label}{f.op === 'in' ? '：' : f.op === 'not_in' ? ' 不是：' : f.op === 'empty' ? ' 为空' : f.op === 'not_empty' ? ' 不为空' : f.op === 'contains' ? ' 包含 ' : f.op === 'not_contains' ? ' 不包含 ' : { eq: ' = ', ne: ' ≠ ', gt: ' > ', lt: ' < ', between: ' 介于 ', drange: '：' }[f.op] || ' '}{['in', 'not_in'].includes(f.op) ? ((f.vals || []).length > 2 ? `${f.vals.length} 个` : (f.vals || []).join('、')) : ['empty', 'not_empty'].includes(f.op) ? '' : f.op === 'between' ? `${f.a}–${f.b}` : f.op === 'drange' ? (f.a === f.b ? f.a : `${f.a} → ${f.b}`) : f.a}
            <button type="button" className="x-mini" title="去掉这个条件" onClick={(e) => { e.stopPropagation(); setFilters((cs) => cs.filter((c) => c.id !== f.id)); }}>×</button></span>)}
          <button type="button" ref={groupBtn} className={`btn sm gf-keep ${groupDefs.length ? 'primary' : ''}`} onClick={() => (gpanel ? setGpanel(null) : openGroup())}>▤ 分组{groupDefs.length ? `：${groupDefs.map((d) => byKey[d.key].label).join(' › ')}` : ''}</button>
          <Schemes hideButton openKey={schemesKey} anchor={moreBtn} id={id || 'grid'} current={{ ...gf, groups: groupDefs }} onApply={(s2) => { setFolded(new Set()); setGf({ conds: (s2.conds || []).map((c) => ({ ...c })), any: !!s2.any, q: s2.q || '', groups: (s2.groups || []).map((g) => ({ ...g })) }); }} />
          {(nFilters > 0 || sort) && <button type="button" className="btn sm" onClick={() => { setGf({ conds: [], any: false, q: '' }); setSort(null); }}>{nFilters > 0 ? `${shown.length}/${rows.length} 行 · ` : ''}↺ 清空</button>}
          </>}

          {rowActions?.length > 0 && (actRow ? (
            <span className="row-acts"><span className="small">第 {shown.indexOf(actRow) + 1} 行：</span>
              {actList.map((a) => <button type="button" key={a.label} className={`btn sm ${a.tone || 'primary'}`} onClick={() => a.run(actRow)}>{a.label}</button>)}
              {!actList.length && <span className="small muted">这一行现在没有要做的</span>}</span>
          ) : <span className="small muted row-acts-hint">点一行来操作<Info>点中表里的一行，这里就会出现这一行能做的事：{rowActions.filter((a) => !a.danger).map((a) => a.label).join('、')}。</Info></span>)}
          {selBar}
          <span className="grow" />
          {msg && <span className="pill green">{msg}</span>}
          {hidUndo && byKey[hidUndo] && <span className="pill blue hid-undo">已隐藏「{byKey[hidUndo].label}」<button type="button" className="linkbtn" onClick={() => { toggleCol(hidUndo); setHidUndo(null); }}>撤销</button></span>}
          {fillTargets.length > 1 && (
            <span className="row" style={{ gap: 4 }}>
              <span>把选中的 {fillTargets.length} 格填为</span>
              <input className="in" style={{ width: 80, minHeight: 30, padding: '3px 8px' }} value={fillVal} inputMode="numeric" onChange={(e) => setFillVal(e.target.value)} />
              <button type="button" className="btn sm primary" onClick={() => { const b = []; for (let r = range.r0; r <= range.r1; r++) for (let c = range.c0; c <= range.c1; c++) { const ed = editFor(r, c); if (ed && !ed.disabled && ed.type !== 'select') setCell(r, c, fillVal, b); } flush(b); push(b); flash(`已填 ${b.length} 格`); }}>填入</button>
            </span>
          )}
          {(undo.length > 0 || redo.length > 0) && <span className="row" style={{ gap: 4 }}>
            <button type="button" className="btn sm icon-btn" disabled={!undo.length} onClick={doUndo} aria-label="撤销">↶</button>
            <button type="button" className="btn sm icon-btn" disabled={!redo.length} onClick={doRedo} aria-label="重做">↷</button></span>}
          {colSel.size > 0 && <span className="row colsel-bar" style={{ gap: 4 }}>
            <span className="pill blue">选中 {colSel.size} 列</span>
            {colSel.size > 1 && <span className="small muted hide-m">拖其中一列的 ⠿ = 整块一起挪</span>}
            <button type="button" className="btn sm" onClick={hideCols}>隐藏这{colSel.size > 1 ? ' ' + colSel.size + ' ' : ''}列</button>
            <button type="button" className="btn sm ghost" onClick={() => { setColSel(new Set()); setSel(null); }}>取消</button></span>}
          {sel && <button type="button" className="btn sm" onClick={async () => { const n = await copySel(true); flash(n < 0 ? '浏览器不让复制' : `已复制 ${n} 行（含表头）`); }}>复制所选</button>}
          {onDelete && !checkedRows.length && delRows.length > 0 && <button type="button" className="btn sm danger" title="删掉选中的行（勾选的行，或点行号选中的行）；删错了可撤销" onClick={() => { const rs = delRows; setSel(null); if (selectable?.onChange) selectable.onChange(new Set()); onDelete(rs[0], shown.indexOf(rs[0]), rs); }}>🗑 删 {delRows.length} 行</button>}
          {slimTools && !toolsOpen && nFilters === 0 && <button type="button" className="btn sm ghost" title="筛选 / 搜索这张表" aria-label="筛选 / 搜索这张表" onClick={() => setToolsOpen(true)}>⏷</button>}
          <span style={{ position: 'relative' }} ref={menuRef}>
            <span ref={moreWrap}><button type="button" ref={moreBtn} className={`btn sm icon-btn ${more || menu ? 'on' : ''}`} aria-label="更多" onClick={() => { if (menu) setMenu(false); else setMore(!more); }}>⋯</button>
            {more && <div className="menu more-menu grid-more" onClick={(e) => e.stopPropagation()}>
              {(!slimTools || toolsOpen) && <button type="button" className="mi" onClick={() => { setMore(false); setSchemesKey((x) => x + 1); }}>☆ 筛选方案</button>}
              {canExport && <button type="button" className="mi" onClick={() => { setMore(false); exportXlsx(); }}>⇩ 导出 Excel</button>}
              <button type="button" className="mi" onClick={() => { setMore(false); setMenuFocus(null); setMenu(true); }}>☷ 列设置（显示 / 顺序 / 列名 / 岗位）</button>
              {table && app.role === 'admin' && <button type="button" className="mi" onClick={() => { setMore(false); setOptOpen(true); }}>⚙ 加列 / 选项设置</button>}
              <div className="small muted" style={{ padding: '6px 10px 2px', whiteSpace: 'normal', maxWidth: 240, borderTop: '1px solid var(--line-2)', marginTop: 4 }}>像 Excel 一样：⌘V 粘贴整列、⌘D 向下填充、⌘Z 撤销、⌘⇧Z 重做；拖表头边线调宽，双击自适应。</div>
            </div>}</span>
            {menu && (
              <div className="menu cs-menu" style={{ right: 0, top: '110%' }}>
                {/* 616 (Frank 12-12)：一列一行 = 拖顺序 · 我这边显示（只影响自己）· 列名 / 必填 / 哪些岗位能看（只中方，全公司） */}
                <div className="cs-head"><b>列设置</b><span className="grow" /><span className="small muted">☑ = 我这边显示</span>{app.role === 'admin' && <span className="small muted">· 后面几样全公司生效</span>}</div>
                <div className="cs-list">
                <SortList items={layout.order.filter((k) => byKey[k] && byKey[k].label).map((k) => ({ k }))} keyOf={(x) => x.k} gap={2}
                  onChange={(xs) => setLayout((l) => ({ ...l, order: [...xs.map((x) => x.k), ...l.order.filter((k) => !(byKey[k] && byKey[k].label))] }))}
                  render={({ k }) => { const c = byKey[k]; const hideN = (colLbl[k]?.hide || []).length; return (
                  <div className={`col-mi cs-row ${menuFocus === k ? 'focus' : ''}`} ref={menuFocus === k ? (el) => el && el.scrollIntoView({ block: 'nearest' }) : undefined}>
                    <input type="checkbox" aria-label="我这边显示" checked={!layout.hidden.includes(k)} onChange={() => toggleCol(k)} /><span className="grow cs-name">{c.label}</span>
                    {app.role === 'admin' && typeof c.label === 'string' && <>
                      <button type="button" className="btn xs ghost" title="修改列名（全公司）" onClick={() => setRename({ key: k, orig: c.origLabel || c.label, cur: colLbl[k] || null })}>✎</button>
                      {c.edit && <button type="button" className={`btn xs ${isFill(c) ? 'primary' : 'ghost'}`} title="是否为必填（蓝底，全公司）" onClick={() => saveColReq(app.role, app.org, id, k, !isFill(c)).then(() => flash(isFill(c) ? `「${c.label}」不再标必填` : `「${c.label}」标成必填（蓝底）`)).catch((e) => flash(e.message))}>必填</button>}
                      <button type="button" className={`btn xs ${hideN ? 'amber' : 'ghost'}`} title="哪些岗位能看这一列（全公司）" onClick={() => setColRoles({ key: k, label: c.label, hide: colLbl[k]?.hide || [] })}>{hideN ? `${hideN} 岗位看不到` : '岗位'}</button>
                      <span className="al-seg">{[['left', '左'], ['center', '中'], ['right', '右']].map(([a, l]) => <button type="button" key={a} className={alignOf(c) === a ? 'on' : ''} title={`这一列${l}对齐（全公司生效）`} onClick={() => setAlign({ col: k, a })}>{l}</button>)}</span></>}
                  </div>); }} />
                </div>
                {app.role === 'admin' && <div className="col-mi al-all"><span className="grow small muted">所有表的文字列默认</span><span className="al-seg">{[['left', '左'], ['center', '中'], ['right', '右']].map(([a, l]) => <button type="button" key={a} className={(gridAlign().text || 'left') === a ? 'on' : ''} onClick={() => setAlign({ a })}>{l}</button>)}</span></div>}
                {app.role === 'admin' && <div className="col-mi al-all"><span className="grow small muted">所有表的表头</span><span className="al-seg">{[['left', '左'], ['center', '中'], ['right', '右']].map(([a, l]) => <button type="button" key={a} className={headAlign() === a ? 'on' : ''} onClick={() => setAlign({ head: a })}>{l}</button>)}</span></div>}
                {app.role === 'admin' && <div className="col-mi al-all"><span className="grow small muted">格子左右间距</span><span className="al-seg">{[['compact', '紧'], ['normal', '标准'], ['loose', '松']].map(([a, l]) => <button type="button" key={a} className={(gridAlign().pad || 'normal') === a ? 'on' : ''} onClick={() => setAlign({ pad: a })}>{l}</button>)}</span></div>}
                <div className="small muted" style={{ padding: '2px 10px 6px', maxWidth: 260, whiteSpace: 'normal' }}>金额、价格、数量默认右对齐，也可以单独改；改了全公司生效。</div>
                <button type="button" className="mi" onClick={() => setLayout({ order: columns.map((c) => c.key), hidden: columns.filter((c) => c.hidden).map((c) => c.key), widths: {}, rowOrder: [] })}>↺ 恢复默认（列顺序、宽度、行顺序）</button>
              </div>
            )}
          </span>
        </div>
      )}
      {lineCards && noTools && rows.length > 0 && <div className="gc-switch"><ViewSwitch cards={lineV} onChange={setLineV} /></div>}
      {listOn && <ListCardView card={listCard} acts={rowActions} onRowClick={onRowClick} rows={shown} cols={cols0.current} lim={lim} rowKey={rowKey} foot={footObj} empty={rows.length ? '筛选以后没有符合条件的行' : empty} cell={cardCell} />}
      {listOn && shown.length > lim && <div ref={moreRef} className="muted small" style={{ padding: 8 }}>还有 {shown.length - lim} 条，往下滑自动显示…</div>}
      {asCards && <LineCardView acts={rowActions} rows={shown} cols={vis} rowKey={rowKey} rowClass={rowClass} selectable={selectableProp} foot={footObj} empty={rows.length ? '筛选以后没有符合条件的行' : empty}
        cell={cardCell}
        editor={(c, row, r) => { const ed = c.edit?.(row, r); return ed && !ed.disabled ? <CardEdit ed={ed} align={alignOf(c)} onCommit={(v) => { const b = []; setCell(r, vis.indexOf(c), v, b); flush(b); push(b); }} /> : null; }} />}
      {narrow && (cardPref ?? autoCards) && (
        <div className="gcards">
          {allShown.length === 0 && <div className="empty">{rows.length ? '筛选以后没有符合条件的行' : empty}</div>}
          {(shown.length > lim ? shown.slice(0, lim) : shown).map((row, r) => { const k = rowKey(row); const [h, ...rest] = vis; const cell = (c) => { let x = c.render ? c.render(row, r) : c.value ? c.value(row) : row[c.key]; if (x instanceof Date) x = fmtDate(x); else if (x !== null && typeof x === 'object' && !React.isValidElement(x) && !Array.isArray(x)) x = String(x); return x; };
            return (
              <div key={k} className={`gcard ${rowClass?.(row) || ''} ${onRowClick ? 'click' : ''}`} onClick={(e) => { if (e.target.closest('a,button,input,label,.linkbtn')) return; onRowClick?.(row); }}>
                <div className="gc-h">{selectable && <input type="checkbox" checked={selectable.selected.has(k)} onChange={() => { const s2 = new Set(selectable.selected); s2.has(k) ? s2.delete(k) : s2.add(k); selectable.onChange(s2); }} />}<span className="gc-title">{h ? cell(h) : k}</span>{onRowClick && <span className="muted">›</span>}</div>
                <div className="gc-b">{rest.filter((c) => c.label).map((c) => { const ed = c.edit?.(row, r);
                  if (ed && !ed.disabled) return <div key={c.key} className="gc-kv gc-ed"><span>{c.label}</span><CardEdit ed={ed} align={alignOf(c)} onCommit={(v) => { const b = []; setCell(r, vis.indexOf(c), v, b); flush(b); push(b); }} /></div>;   // 11-26 手机卡片里能直接改（数量、单价…）
                  const v = cell(c); return v === '' || v == null || v === false ? null : <div key={c.key} className="gc-kv"><span>{c.label}</span><b style={{ textAlign: alignOf(c) === 'right' ? 'right' : 'left' }}>{v}</b></div>; })}</div>
              </div>); })}
          {shown.length > lim && <div ref={moreRef} className="muted small" style={{ padding: 8 }}>还有 {shown.length - lim} 行，往下滑自动显示…</div>}
          {footObj && shown.length > 0 && <div className="gcard gc-foot">{vis.filter((c) => footObj[c.key] != null && footObj[c.key] !== '').map((c) => <div key={c.key} className="gc-kv"><span>{c.label}</span><b>{footObj[c.key]}</b></div>)}</div>}
        </div>)}
      <input ref={proxyRef} className="kb-proxy" aria-hidden="true" tabIndex={-1} inputMode="decimal" readOnly={false} onChange={() => {}} value="" />
      <div className={`tw ${maxHeight ? (twOn ? 'tw-v tw-on' : 'tw-v') : ''} ${slid ? 'slid' : ''}`} ref={twRef} onPointerDown={maxHeight && !twOn ? () => setTwOn(true) : undefined} style={{ ...(maxHeight ? { maxHeight } : null), ...(asCards || listOn || (narrow && (cardPref ?? autoCards)) ? { display: 'none' } : null) }}>
        {drag?.block && drag.x != null && <i className="col-drop" style={{ left: drag.x }} />}
        <table className={`t${frozen ? ' t-fixw' : ''}`} ref={tableRef} style={{ '--rh': `${rhW}px`, ...(frozen ? { width: rhW + vis.reduce((a, c) => a + (layout.widths[c.key] || c.w || 120), 0) } : null) }} onMouseOver={cellOver} onMouseLeave={cellOut}>
          <thead>
            <tr>
              <th className="rowhead" style={{ width: rhW, minWidth: rhW }}>{selectable ? <label className="selall"><input type="checkbox" checked={allSel} onChange={() => selectable.onChange(allSel ? new Set() : new Set(shown.map(rowKey)))} />{!narrow && '全选'}</label> : <span className="muted">#</span>}</th>
              {vis.map((c) => {
                const fill = isFill(c);
                const f = liveConds.some((x) => x.key === c.key);
                return (
                  <th key={c.key} data-ck={c.key} style={{ ...widthStyle(c), textAlign: headAlign() }}
                    onPointerDown={(e) => headDown(e, c.key)}
                    className={`${fill || c.tint ? 'fill-col' : ''} ${activeCol === c.key ? 'fill-active' : ''} ${colSel.has(c.key) ? 'col-sel' : ''} ${c.key === pinKey ? 'pin' : ''}`}>
                    <span className="th-inner" style={{ justifyContent: headAlign() === 'right' ? 'flex-end' : headAlign() === 'center' ? 'center' : 'flex-start' }}>
                      <span className="grip" onPointerDown={(e) => startDrag(e, c.key)}>⠿</span>
                      <span className="th-label">{c.head || c.label}</span>
                      {c.label && (
                        <button type="button" className={`funnel gf-keep ${f ? 'on' : ''} ${colMenu?.key === c.key ? 'open' : ''}`} onClick={(e) => { e.stopPropagation(); if (colMenu?.key === c.key) setColMenu(null); else { setPanel(null); setGpanel(null); setColMenu({ key: c.key, at: anchorAt(e.currentTarget), th: e.currentTarget.closest('th') }); } }}>⏷</button>
                      )}
                    </span>
                    <span className="resizer" onPointerDown={(e) => startResize(e, c.key)} onDoubleClick={(e) => autoFit(e, c.key)} />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {allShown.length === 0 && <tr><td colSpan={vis.length + 3} className="empty"><span className="sticky-left">{rows.length ? <>筛选以后没有符合条件的行 <button type="button" className="btn sm" onClick={() => setGf({ conds: [], any: false, q: '' })}>清除筛选</button></> : empty}</span></td></tr>}
            {(shown.length > lim ? shown.slice(0, lim) : shown).map((row, r) => {
              const k = rowKey(row);
              return (<React.Fragment key={k}>
                {groupHeads?.before.get(k)?.map(groupHead)}
                <tr data-row={r} className={`${rowClass?.(row) || ''} ${rowOpen ? 'click' : ''} ${dragRow?.block.has(r) ? 'row-lift' : ''} ${leaving.has(k) ? 'row-leaving' : ''}`} onClick={rowOpen ? (e) => !e.target.closest('input,select,button,.shared,.thumb,.rowhead,.cell-pop') && rowOpen(row) : undefined}>
                  <td className={`rowhead ${range && range.r0 <= r && r <= range.r1 ? 'sel' : ''}`} onPointerDown={(e) => { if (e.pointerType === 'touch' || e.target.closest('input,.rgrip,.ropen')) return;   /* 手机：手指按行号是要滑，不选整行（不然会冒出计数条） */ e.preventDefault(); if (editing) commitEdit(); if ((e.metaKey || e.ctrlKey) && selectable) { const s2 = new Set(selectable.selected); if (range && range.c0 === 0 && range.c1 === vis.length - 1 && !s2.size) for (let i = range.r0; i <= range.r1; i++) s2.add(rowKey(shown[i])); s2.has(k) ? s2.delete(k) : s2.add(k); selectable.onChange(s2); return; }   /* ⌘ / Ctrl 点行号 = 挑这一行（勾上方框），挑好几行一起拖 */
                      if (e.shiftKey && sel) setSel({ a: [sel.a[0], 0], b: [r, vis.length - 1] }); else { setSel({ a: [r, 0], b: [r, vis.length - 1] }); anchor.current = [r, 0]; } }}>
                    <span className="rgrip" onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); startRowDrag(e, r); }}>⋮⋮</span>
                    {selectable && <input type="checkbox" checked={selectable.selected.has(k)} onChange={() => { const s = new Set(selectable.selected); s.has(k) ? s.delete(k) : s.add(k); selectable.onChange(s); }} />}
                    {narrow ? <button type="button" className="rnum rnum-btn" onPointerDown={(e) => e.stopPropagation()} aria-label={`看第 ${r + 1} 行全部内容`} onClick={(e) => { e.stopPropagation(); setRowSheet(k); }}>{r + 1}</button> : <span className="rnum">{r + 1}</span>}
                    {leaving.has(k) && <span className="leave-tag" title="这行改完以后已经不符合现在的筛选 / 分组 / 排序了。先留在这里让你接着改；点到别的行，它就按规矩走。">记录将被过滤</span>}
                    {onRowClick && !narrow && <button type="button" className="ropen" title="打开" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onRowClick(row); }}>↗</button>}
                  </td>
                  {vis.map((c, ci) => {
                    const ed = c.edit?.(row, r);
                    let inner;
                    const isEditing = editing && editing.r === r && editing.c === ci;
                    if (ed && !ed.disabled && isEditing) {
                      const type = ed.type || 'text';
                      if (type === 'select') {
                        inner = <><span className="cell-txt">{(ed.options || []).find(([v]) => v === ed.value)?.[1] ?? ed.value ?? ''}</span>
                          <CellSelect options={ed.options || []} value={ed.value} td={() => tableRef.current?.querySelector(`td[data-cr="${r}"][data-cc="${ci}"]`)} onPick={(v) => commitEdit(v)} onClose={cancelEdit} initChar={editing.draft !== String(ed.value ?? '') ? editing.draft : ''} /></>;
                      } else if (type === 'date') {
                        inner = <><span className="cell-txt">{dateChip(ed.value || '')}</span>
                          <CellPop td={() => tableRef.current?.querySelector(`td[data-cr="${r}"][data-cc="${ci}"]`)} onClose={cancelEdit}><DateCalendar value={ed.value || ''} onChange={(v) => commitEdit(v)} onClose={cancelEdit} /></CellPop></>;
                      } else {
                        inner = <input ref={editRef} data-r={r} data-c={ci} className={`cell-in on ${ed.invalid ? 'err' : ''}`} value={editing.draft}
                          onChange={(e) => setEditing((x) => x && { ...x, draft: type === 'number' ? e.target.value.replace(/[^\d.,-]/g, '') : e.target.value })}
                          onBlur={() => commitEdit()} inputMode={type === 'number' ? 'decimal' : undefined} style={{ textAlign: alignOf(c) }} />;
                      }
                    } else if (ed && !ed.disabled) {
                      const shownV = ed.type === 'select' ? ((ed.options || []).find(([v]) => v === ed.value)?.[1] ?? ed.value ?? '') : ed.display ?? (ed.type === 'number' && ed.value !== '' && ed.value != null && kindOf(c) === 'money' ? Number(ed.value).toLocaleString('en-US') : ed.type === 'number' && ed.value !== '' && ed.value != null && isFinite(Number(ed.value)) ? Number(ed.value).toLocaleString('en-US', { maximumFractionDigits: 6 }) : ed.value ?? '');   // 11-27: 数字格不再显示库里的尾零 (22.2600 → 22.26、100.00 → 100), 千分位
                      // 12-07 Frank：选项设置里调的颜色要落到表里 —— 能改的单选格子以前只显示纯文字，把列自己的色块（render）丢了
                      const tagged = (ed.type === 'select' || ed.type === 'text' || !ed.type) && ed.display == null && c.render && shownV !== '' && shownV != null ? c.render(row, r) : null;   // 文本格子同理：电话统一显示成 +225 07 09 64 10 77
                      inner = <span className={`cell-txt ${ed.invalid ? 'err' : ''}`} title={ed.title}>{shownV === '' || shownV == null ? <span className="cell-ph">{ed.placeholder || ''}</span> : tagged != null && tagged !== '' ? tagged : (ed.type === 'date' ? dateChip(String(shownV)) : shownV)}</span>;
                      if (ed.hint) inner = <>{inner}<div className="cell-hint">{ed.hint}</div></>;
                    } else {
                      inner = c.render ? c.render(row, r) : c.value ? c.value(row) : row[c.key];
                      if (inner instanceof Date) inner = fmtDate(inner);
                      else if (inner !== null && typeof inner === 'object' && !React.isValidElement(inner) && !Array.isArray(inner)) inner = String(inner);
                      if (typeof inner === 'string') inner = dateChip(inner);
                    }
                    const fillCell = c.plain ? false : ((ed && !ed.disabled) || c.fill || c.tint);   // tint = 只上底色 (一组金额列同色), plain = 能改也不上色
                    const errMsg = errors?.[k]?.[c.key] || (ed?.invalid ? (ed.title || '有问题') : null);
                    return <td key={c.key} data-ck={c.key} data-cr={r} data-cc={ci} style={{ textAlign: alignOf(c), ...widthStyle(c) }} title={errMsg || undefined}
                      className={`${errMsg ? 'cell-err' : ''} ${inSel(r, ci) ? 'sel' : ''} ${sel && sel.a[0] === r && sel.a[1] === ci && range.r0 === range.r1 && range.c0 === range.c1 ? 'sel-a' : ''} ${isEditing ? 'editing' : ''} ${fillCell ? 'fill-col' : ''} ${fillCell && activeCol === c.key ? 'fill-active' : ''} ${c.key === pinKey ? 'pin' : ''}`}
                      onPointerDown={(e) => cellDown(e, r, ci)} onPointerUp={(e) => cellUp(e, r, ci)} onPointerEnter={() => cellEnter(r, ci)}
                      onDoubleClick={isEditing ? undefined : onCellOpen ? () => onCellOpen(row, c.key) : (ed && !ed.disabled ? () => openEdit(r, ci) : undefined)}>{inner}</td>;
                  })}
                </tr>
              </React.Fragment>);
            })}
            {shown.length > lim && <tr ref={listOn ? undefined : moreRef} className="grid-more"><td colSpan={vis.length + 3}><span className="sticky-left muted small">还有 {shown.length - lim} 行，往下滑自动显示…</span></td></tr>}
            {shown.length <= lim && groupHeads?.tail.map(groupHead)}
          </tbody>
          {footObj && shown.length > 0 && (
            <tfoot><tr>
              <td className="rowhead" />
              {vis.map((c) => <td key={c.key} data-ck={c.key} style={{ textAlign: alignOf(c) }}>{footObj[c.key] ?? ''}</td>)}
            </tr></tfoot>
          )}
        </table>
      </div>
      {narrow && rowSheet != null && (() => {
        // 12-22 手机：屏幕窄，表格一次只看得到两三列 → 点行号，这一行的每一列从底部整张弹出来，能改的直接改，‹ › 看上一行 / 下一行
        const r = shown.findIndex((x) => rowKey(x) === rowSheet); const row = shown[r]; if (!row) return null;
        const cell = (c) => { let x = c.render ? c.render(row, r) : c.value ? c.value(row) : row[c.key]; if (x instanceof Date) x = fmtDate(x); else if (x !== null && typeof x === 'object' && !React.isValidElement(x) && !Array.isArray(x)) x = String(x); return typeof x === 'string' ? dateChip(x) : x; };
        const [h, ...rest] = vis; const step = (d) => { const n = shown[r + d]; if (n) setRowSheet(rowKey(n)); };
        return createPortal(<div className="rsheet-veil" onClick={(e) => { if (e.target === e.currentTarget) setRowSheet(null); }}><div className="rsheet" role="dialog" aria-label="这一行全部内容">
          <div className="rsheet-h"><button type="button" className="btn sm" disabled={r === 0} onClick={() => step(-1)} aria-label="上一行">‹</button><span className="muted small">{r + 1} / {shown.length}</span><button type="button" className="btn sm" disabled={r >= shown.length - 1} onClick={() => step(1)} aria-label="下一行">›</button>
            <span className="grow" />{onRowClick && <button type="button" className="btn sm primary" onClick={() => { setRowSheet(null); onRowClick(row); }}>打开 ›</button>}<button type="button" className="btn sm" onClick={() => setRowSheet(null)} aria-label="关闭">✕</button></div>
          <div className="rsheet-b" onClick={(e) => { if (e.target.closest('a, .deal-link button, .linkbtn')) setTimeout(() => setRowSheet(null), 0); }}>
            {h && <div className="rs-title">{cell(h)}</div>}
            {rest.filter((c) => c.label).map((c) => { const ed = c.edit?.(row, r);
              if (ed && !ed.disabled) return <div key={c.key} className="gc-kv gc-ed"><span>{c.label}</span><CardEdit ed={ed} align={alignOf(c)} onCommit={(v) => { const b = []; setCell(r, vis.indexOf(c), v, b); flush(b); push(b); }} /></div>;
              const v = cell(c); return <div key={c.key} className="gc-kv"><span>{c.label}</span><b>{v === '' || v == null || v === false ? <span className="muted">—</span> : v}</b></div>; })}
          </div></div></div>, document.body); })()}
    </div>
  );
}

function FilterPop({ col, at, value, onChange, onClose }) {
  const ops = isNumCol(col) ? NUM_OPS : TEXT_OPS;
  const [op, setOp] = useState(value?.op || ops[0][0]);
  const [a, setA] = useState(value?.a ?? '');
  const [b, setB] = useState(value?.b ?? '');
  const needs = !['empty', 'not_empty'].includes(op);
  const apply = () => { onChange({ op, a, b }); onClose(); };
  return (
    <div className="menu fpop" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}
      style={{ position: 'fixed', top: at.top, left: Math.max(8, at.left), width: 220, padding: 8, zIndex: 300, maxHeight: `calc(100vh - ${at.top + 12}px)`, overflow: 'auto' }}>
      <div className="small muted" style={{ padding: '2px 6px 6px' }}>筛选「{col.label}」</div>
      {ops.map(([k, l]) => (
        <button type="button" key={k} className={`mi ${op === k ? 'focus' : ''}`} onClick={() => setOp(k)}>{l}{op === k ? ' ✓' : ''}</button>
      ))}
      {needs && (
        <div className="row" style={{ gap: 6, padding: 6 }}>
          <input className="in" autoFocus value={a} onChange={(e) => setA(e.target.value)} inputMode={isNumCol(col) ? 'decimal' : undefined}
            placeholder={op === 'between' ? '从' : '输入值'} onKeyDown={(e) => e.key === 'Enter' && apply()} style={{ flex: 1 }} />
          {op === 'between' && <input className="in" value={b} onChange={(e) => setB(e.target.value)} inputMode="decimal" placeholder="到" onKeyDown={(e) => e.key === 'Enter' && apply()} style={{ flex: 1 }} />}
        </div>
      )}
      <div className="row" style={{ gap: 6, padding: 6, justifyContent: 'flex-end' }}>
        <button type="button" className="btn sm" onClick={() => { onChange(null); onClose(); }}>清除</button>
        <button type="button" className="btn sm primary" onClick={apply}>确定</button>
      </div>
    </div>
  );
}

// 格子浮层: 跟着格子定位 (portal), 点外面关闭
function CellPop({ td, onClose, children, width = 240 }) {
  const ref = useRef();
  const [at, setAt] = useState(null);
  useEffect(() => { const el = td(); if (!el) return; const r = el.getBoundingClientRect(); const left = Math.min(r.left, window.innerWidth - width - 8); const below = window.innerHeight - r.bottom; setAt({ left: Math.max(8, left), top: below > 320 ? r.bottom + 2 : null, bottom: below > 320 ? null : window.innerHeight - r.top + 2 }); // eslint-disable-next-line
  }, []);
  useEffect(() => { const h = (e) => { if (ref.current && !ref.current.contains(e.target)) onClose(); }; const t = setTimeout(() => document.addEventListener('pointerdown', h), 0); return () => { clearTimeout(t); document.removeEventListener('pointerdown', h); }; }, [onClose]);
  if (!at) return null;
  return createPortal(<div ref={ref} className="cell-pop" style={{ position: 'fixed', left: at.left, top: at.top ?? 'auto', bottom: at.bottom ?? 'auto', width, zIndex: 320 }} onPointerDown={(e) => e.stopPropagation()}>{children}</div>, document.body);
}

// 单选列的选择框: 白底黑字、一项一个框 (Frank 11-07), 顶部「查找选项」, 回车选第一项, Esc 关
function CellSelect({ options, value, td, onPick, onClose, initChar }) {
  const [qs, setQs] = useState(initChar || '');
  const [hi, setHi] = useState(0);
  const list = options.filter(([v, l]) => !qs || String(l).toUpperCase().includes(qs.toUpperCase()) || String(v).toUpperCase().includes(qs.toUpperCase()));
  const key = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (list[hi]) onPick(list[hi][0]); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(list.length - 1, h + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
    e.stopPropagation();
  };
  return (
    <CellPop td={td} onClose={onClose}>
      <input className="in cell-sel-q" autoFocus value={qs} placeholder="查找选项" onChange={(e) => { setQs(e.target.value); setHi(0); }} onKeyDown={key} />
      <div className="cell-sel">
        {list.length === 0 && <div className="muted small" style={{ padding: 8 }}>没有匹配的选项</div>}
        {list.map(([v, l], i) => <button type="button" key={String(v)} className={`opt ${i === hi ? 'hi' : ''} ${v === value ? 'on' : ''}`} onMouseEnter={() => setHi(i)} onClick={() => onPick(v)}>{l === '' || l == null ? <span className="muted">（空）</span> : l}{v === value ? <span className="tick">✓</span> : null}</button>)}
      </div>
    </CellPop>
  );
}
