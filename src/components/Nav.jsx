// 左侧任务栏 (Frank 2026-10-29「要可调整，我要结合实际情况调」):
// 中方点「调整侧栏」→ 改分组名、分组顺序、每一项的名字 / 顺序 / 放在哪个分组 / 给哪些岗位看 / 隐藏; 存在数据库, 全员生效.
// 侧栏宽度每个人自己拖 (存本浏览器). 新功能上线时, 配置里没有的项自动出现在它默认的分组里, 不会丢.
import React, { useState, useEffect } from 'react';
import { call } from '../db/client.js';
import { resetPeriods, useApp, Modal, SortList } from './ui.jsx';
import { ROLES, hasAny, can } from '../lib/domain.js';
import { t } from '../lib/i18n.js';
import { useModTodo } from './ModTodo.jsx';
import { friendlyError } from '../lib/format.js';
import { TabOrderGear, orderBy } from './TabOrder.jsx';

const STAFF = ['admin', 'manager', 'sales_manager', 'hotline', 'picker', 'finance', 'sales', 'country_manager'];

// route → [图标, 默认名字, 默认分组, 默认能看的岗位 (空 = 全员)]
export const ITEMS = {
  // 11-26 Frank 配权限：中方全部；国家经理 = 本地岗位能看的都能看（Nav 里靠 roleSet 展开，不用每行写）；成本 / 利润 / 定价 / 规则只中方
  dashboard: ['◫', '经营总览', 'work', ['admin', 'manager', 'sales_manager', 'hotline', 'finance']],   // 库管员、销售员首页 = 我的待办
  todo: ['◉', '我的待办', 'work', []],
  sop: ['▣', '培训与 SOP', 'work', []],
  attendance: ['⏱', '打卡', 'work', STAFF],
  kpi: ['⏲', '时效与准确率', 'work', ['admin', 'country_manager']],
  report: ['▤', '月报', 'cn', ['admin']],
  life: ['¥', '生活费', 'cn', ['admin']],   // 653：只中方
  poprofit: ['¥', '按采购单利润', 'cn', ['admin']],   // 11-25 Frank   // 11-25: 从经营总览挪出来, 单独一页
  margin: ['％', '毛利分析', 'cn', ['admin']],
  rules: ['⚙', '规则参数', 'cn', ['admin']],   // 350
  options: ['◈', '选项设置', 'cn', ['admin']],   // 11-28 飞书式选项表
  changes: ['≣', '变更记录', 'cn', ['admin']],   // 116
  decisions: ['✓', '审批', 'cn', ['admin']],   // 345
  health: ['♡', '系统健康', 'cn', ['admin']],   // 116
  codes: ['⧉', '编码甄别', 'cn', ['admin']],   // 11-18 Frank 第 9 点: 同型号多编码, 一组一组定是不是同一种货
  //   // 350 (Frank 11-17): 所有阈值 / 开关单独一页
  // 11-09 Frank 第 8 条: 「新建询单 / 报价」「销售询单」不再是独立页; 建单 = 订单总览「＋ 新订单」, 询单审批 = 订单总览页签
  orders: ['≡', '订单总览', 'sales', []],
  inquiry: ['？', '询单', 'sales', ['admin', 'manager', 'sales_manager', 'hotline', 'sales', 'recycler', 'recycle_manager']],   // 391: 没有定价权的人的前门
  fob: ['◷', 'FOB 项目', 'sales', ['admin', 'manager', 'hotline', 'sales', 'finance']],
  accounts: ['◎', '账号管理', 'cn', ['admin']],   // 11-28：中方 / 员工 / 客户 · 门店 的账号一页
  customers: ['♧', '客户档案', 'cust', ['admin', 'manager', 'hotline', 'sales', 'finance', 'recycler', 'recycle_manager']],
  hotline: ['☎', '热线回访', 'cust', ['admin', 'manager', 'hotline', 'sales']],
  visits: ['⌖', '客户拜访', 'cust', ['admin', 'hotline', 'sales', 'sales_manager', 'recycler', 'recycle_manager']],
  stores: ['⌂', '客户门店', 'cust', ['admin', 'hotline', 'sales']],
  receipts: ['↙', '收款与冲账', 'fin', ['admin', 'finance', 'manager']],
  balances: ['₣', '客户总账 Balance', 'fin', ['admin', 'finance', 'manager', 'hotline', 'sales']],
  ar: ['⚑', '应收与催账', 'fin', ['admin', 'finance', 'manager', 'sales_manager', 'hotline', 'sales']],   // 11-30 应收制度：看板 / 催账 / 备案 / 交接 / 扣款测算
  cash: ['⇄', '资金账户', 'fin', ['admin', 'finance', 'hotline', 'manager', 'sales']],
  kingdee: ['⇆', '金蝶同步', 'fin', ['admin', 'finance', 'manager']],
  stock: ['▦', '库存（实存/预占/可售）', 'wh', []],
  bins: ['▤', '库位与盘点', 'wh', STAFF],   // 510 / 513: 库位图 + 待上架 + 盘点 一页 (大家拿手机盘)
  po: ['⇵', '采购单与到货', 'wh', ['admin', 'manager', 'cn_support', 'cn_finance', 'finance', 'picker']],
  arrivals: ['⇲', '到货', 'wh', ['admin', 'manager', 'finance', 'picker', 'sales_manager', 'cn_support']],   // 647：派人提货 → 送货单 → 收货 → 付运费 → 入库 → 箱单
  replenish: ['⇡', '备货看板', 'wh', ['admin', 'manager', 'picker', 'sales_manager']],
  unmet: ['◇', '未满足需求', 'wh', ['admin', 'manager', 'sales_manager', 'hotline', 'picker', 'finance', 'sales']],
  purchase: ['⇣', '采购与物资申请', 'wh', [...STAFF, 'cn_support', 'cn_business']],
  cnfin: ['¥', '国内财务', 'wh', ['admin', 'cn_finance']],
  pricing: ['¥', '物料与定价', 'cn', ['admin']],
  materials: ['✎', '物料名称管理（中方）', 'cn', ['admin']],
  staff: ['♙', '员工与工资', 'cn', ['admin', 'country_manager']],   // 罗兰：工资单起草 + 初审
  import: ['⇩', '数据导入', 'cn', ['admin']],
  // 客户下单端 (客户老板 / 门店店员)
  'p/pos': ['¤', '收银', 'portal', ['boss', 'clerk']],
  'p/stock': ['▦', '店里库存', 'portal', ['boss', 'clerk']],
  'p/shop': ['＋', '下单', 'portal', ['boss', 'clerk']],
  'p/orders': ['≡', '我的订单', 'portal', ['boss', 'clerk']],
  'p/balance': ['₣', '我的对账', 'portal', ['boss']],
  'p/stores': ['⌂', '我的门店', 'portal', ['boss']],
};
// 11-25 Frank「能合并的就直接合并」: 同一件事的几页并成一个侧栏入口, 进去上面一排页签切换 (原来的地址照样能打开)
export const HUBS = {
  orders: [['orders', '订单'], ['inquiry', '询单']],   // 12-15 Frank：询单并进「订单」入口
  stock: [['stock', '库存'], ['bins', '库位与盘点']],
  replenish: [['replenish', '备货看板'], ['unmet', '未满足需求'], ['purchase', '物资申请'], ['po', '采购单'], ['arrivals', '到货']],
  customers: [['customers', '客户档案'], ['stores', '门店']],
  hotline: [['hotline', '热线回访'], ['visits', '客户拜访']],
  receipts: [['receipts', '收款与冲账'], ['balances', '客户总账'], ['ar', '应收与催账'], ['cash', '资金账户']],
  pricing: [['pricing', '物料与定价'], ['materials', '物料名称'], ['codes', '编码甄别']],
  report: [['report', '月报'], ['margin', '毛利分析'], ['poprofit', '按采购单利润'], ['kpi', '时效与准确率']],
  rules: [['rules', '规则参数'], ['options', '选项设置'], ['accounts', '账号管理'], ['decisions', '审批'], ['changes', '变更记录'], ['health', '系统健康']],
};
export const HUB_LABEL = { orders: '订单', stock: '库存与库位', replenish: '备货与采购', customers: '客户档案', hotline: '热线与拜访', receipts: '收款与总账', pricing: '物料与定价', report: '报告', rules: '规则与系统' };
const HUB_CHILD = Object.fromEntries(Object.entries(HUBS).flatMap(([h, xs]) => xs.filter(([r]) => r !== h).map(([r]) => [r, h])));
export const hubOf = (route) => (HUBS[route] ? route : HUB_CHILD[route] || null);
// 12-03 Frank：合并入口里的页签顺序中方可拖（nav.tabOrder['hub:客户档案…']），侧栏点进去先到排第一的那页
export const hubTabsOf = (h, cfg) => orderBy(HUBS[h] || [], cfg?.tabOrder?.['hub:' + h]);

export const DEFAULT_GROUPS = [
  { id: 'work', label: '工作台' }, { id: 'sales', label: '销售主链' }, { id: 'cust', label: '客户' }, { id: 'fin', label: '财务' },
  { id: 'wh', label: '仓库' }, { id: 'cn', label: '中方' }, { id: 'portal', label: '客户下单端' },
];

// 配置 + 默认 → 当前岗位看到的侧栏 [{id, label, items:[{route, ico, label}]}]
export function buildNav(cfg, role) {
  const groups = (cfg?.groups?.length ? cfg.groups : DEFAULT_GROUPS.map((g) => ({ ...g, items: null })))
    .map((g) => ({ id: g.id, label: g.label, items: [...(g.items || Object.keys(ITEMS).filter((r) => ITEMS[r][2] === g.id))] }));
  const placed = new Set(groups.flatMap((g) => g.items));
  for (const r of Object.keys(ITEMS)) {               // 新功能: 放进默认分组 (分组被删了就放最后一组)
    if (placed.has(r)) continue;
    (groups.find((g) => g.id === ITEMS[r][2]) || groups[groups.length - 1]).items.push(r);
  }
  // 12-04 Frank：「对员工隐藏」= 除中方外谁都看不到（连入口都没有、地址也打不开）；中方自己照样看。
  // 「我这边不显示」= 只收起我自己这台设备上的侧栏，不影响别人，页面照样能从搜索 / 链接打开
  const hidden = new Set(role === 'admin' ? myNavHide() : (cfg?.hidden || []));
  return groups.map((g) => ({
    ...g,
    // 合并进别的入口的页不单独出现; 入口本身: 里面有一页能看就显示, 点了去能看的第一页
    items: g.items.filter((r) => ITEMS[r] && !hidden.has(r) && !HUB_CHILD[r] && (HUBS[r] ? HUBS[r].some(([x]) => ITEMS[x] && visibleTo(x, role, cfg)) : visibleTo(r, role, cfg)))
      .map((r) => ({ route: HUBS[r] ? hubTabsOf(r, cfg).find(([x]) => ITEMS[x] && visibleTo(x, role, cfg))[0] : r, hub: HUBS[r] ? r : null, ico: ITEMS[r][0], label: cfg?.labels?.[r] || HUB_LABEL[r] || ITEMS[r][1] })),
  })).filter((g) => g.items.length);
}
export const myNavHide = () => { try { return JSON.parse(localStorage.getItem('la9s.nav.mine') || '[]'); } catch { return []; } };
export function visibleTo(route, role, cfg) {
  if (route === 'bins' && !can(role, 'see_stock_qty')) return false;   // 库位图 / 盘点全是片数：不能看片数的岗位没有这一页
  if (role !== 'admin' && (cfg?.hidden || []).includes(route)) return false;
  const roles = cfg?.roles?.[route] || ITEMS[route][3];
  const portal = route.startsWith('p/');
  if (['boss', 'clerk'].includes(role)) return portal && (!roles.length || roles.includes(role));
  if (portal) return role === 'admin';   // 12-04 Frank：中方自己也看得到客户下单端（预览）
  // 中国支持: 只看明确给了它的页面 + 待办 / SOP / 库存 (看不到订单、客户、钱)
  if (['cn_support', 'cn_business', 'cn_finance'].includes(role)) return roles.includes(role) || ['todo', 'sop', ...(role === 'cn_finance' ? [] : ['stock'])].includes(route);
  return !roles.length || hasAny(role, roles);
}

export function NavEditor({ cfg, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const init = () => {
    const base = buildNavAll(cfg);
    return { groups: base, labels: { ...(cfg?.labels || {}) }, hidden: [...(cfg?.hidden || [])], roles: { ...(cfg?.roles || {}) } };
  };
  const [d, setD] = useState(init);
  const [mine, setMine] = useState(myNavHide);
  const [open, setOpen] = useState(null);   // route whose role chips are open
  const mut = (f) => setD((x) => { const y = structuredClone(x); f(y); return y; });
  const move = (arr, i, j) => { if (j < 0 || j >= arr.length) return; const [v] = arr.splice(i, 1); arr.splice(j, 0, v); };
  const save = async (value) => {
    try { localStorage.setItem('la9s.nav.mine', JSON.stringify(value == null ? [] : mine)); } catch { /* 存不了就算了 */ }
    try { await call(role, `select app.set_org_setting($1,'nav',$2)`, [org, value == null ? null : JSON.stringify(value)]); toast(value ? '侧栏已保存，所有人刷新后生效' : '侧栏已恢复默认'); refresh(); onClose(); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  const staffGroups = d.groups.filter((g) => g.id !== 'portal');
  return (
    <Modal wide title="调整侧栏（只中方，全员生效）" onClose={onClose}
      footer={<><button type="button" className="btn" onClick={() => save(null)}>恢复默认</button><span className="grow" />
        <button type="button" className="btn" onClick={onClose}>取消</button>
        <button type="button" className="btn primary" onClick={() => save({ groups: d.groups.map((g) => ({ id: g.id, label: g.label, items: g.items })), labels: d.labels, hidden: d.hidden, roles: d.roles })}>保存</button></>}>
      <div className="stack">
        <div className="hint hi">改名字直接在框里改；按住空白处上下拖调顺序（分组整块拖、组里的项单独拖）；「放到」换分组；「谁能看」选岗位（中方永远都能看）；「对员工隐藏」= 除了中方谁都看不到这一项，连入口都没有，你自己照样看得到；「我这边不显示」= 只把你自己侧栏上不常用的收起来，不影响别人。宽度在侧栏右边缘拖。</div>
        <SortList items={d.groups} keyOf={(g) => g.id} gap={10} onChange={(n) => mut((y) => { const by = Object.fromEntries(y.groups.map((g) => [g.id, g])); y.groups = n.map((g) => by[g.id]); })} render={(g) => { const gi = d.groups.indexOf(g); return (
          <div className="navedit-group" style={{ flex: 1, minWidth: 0 }}>
            <div className="row" style={{ gap: 6 }}>
              <input className="in" value={g.label} onChange={(e) => mut((y) => { y.groups[gi].label = e.target.value; })} style={{ maxWidth: 200, fontWeight: 700 }} />
              {g.items.length === 0 && <button type="button" className="btn sm" onClick={() => mut((y) => { y.groups.splice(gi, 1); })}>删除空分组</button>}
              {g.id === 'portal' && <span className="small muted">客户老板 / 门店店员看到的</span>}
            </div>
            <SortList items={g.items} keyOf={(r) => r} gap={4} onChange={(n) => mut((y) => { y.groups[gi].items = n; })} render={(r) => { const ii = g.items.indexOf(r);
              const roles = d.roles[r] || ITEMS[r][3]; const hid = d.hidden.includes(r); const portal = r.startsWith('p/');
              const opts = portal ? ['boss', 'clerk'] : [...STAFF.filter((x) => x !== 'admin'), 'cn_support', 'cn_business', 'cn_finance'];
              return (
                <div key={r} className={`navedit-item ${hid ? 'hid' : ''}`}>
                  <span className="ico">{ITEMS[r][0]}</span>
                  <input className="in" value={d.labels[r] ?? ITEMS[r][1]} onChange={(e) => mut((y) => { y.labels[r] = e.target.value; })} />
                  {!portal && <select className="in" value={g.id} style={{ maxWidth: 120 }} onChange={(e) => mut((y) => { y.groups[gi].items.splice(ii, 1); y.groups.find((x) => x.id === e.target.value).items.push(r); })}>
                    {staffGroups.map((x) => <option key={x.id} value={x.id}>放到：{x.label}</option>)}</select>}
                  <button type="button" className="btn sm" onClick={() => setOpen(open === r ? null : r)}>谁能看：{roles.length ? roles.map((x) => ROLES[x]?.label || (x === 'boss' ? '客户老板' : '门店店员')).join('、') : '全员'}</button>
                  <label className="small row" style={{ gap: 4 }}><input type="checkbox" checked={hid} onChange={() => mut((y) => { y.hidden = hid ? y.hidden.filter((x) => x !== r) : [...y.hidden, r]; })} />对员工隐藏</label>
                  {!portal && <label className="small row" style={{ gap: 4 }}><input type="checkbox" checked={mine.includes(r)} onChange={() => setMine(mine.includes(r) ? mine.filter((x) => x !== r) : [...mine, r])} />我这边不显示</label>}
                  {open === r && (
                    <div className="chips" style={{ flexBasis: '100%', paddingLeft: 28 }}>
                      {!portal && <button type="button" className={`chip ${!roles.length ? 'on' : ''}`} onClick={() => mut((y) => { y.roles[r] = []; })}>全员</button>}
                      {opts.map((x) => (
                        <button type="button" key={x} className={`chip ${roles.includes(x) ? 'on' : ''}`}
                          onClick={() => mut((y) => { const cur = y.roles[r] || ITEMS[r][3]; y.roles[r] = cur.includes(x) ? cur.filter((z) => z !== x) : [...cur, x]; })}>
                          {ROLES[x]?.label || (x === 'boss' ? '客户老板' : '门店店员')}</button>))}
                    </div>)}
                </div>);
            }} />
          </div>); }} />
        <div><button type="button" className="btn sm" onClick={() => mut((y) => { y.groups.splice(y.groups.length - 1, 0, { id: 'g' + Date.now().toString(36), label: '新分组', items: [] }); })}>＋ 新分组</button></div>
      </div>
    </Modal>
  );
}
// 编辑器里要看到全部项 (包括隐藏的), 不按岗位过滤
function buildNavAll(cfg) {
  const groups = (cfg?.groups?.length ? cfg.groups : DEFAULT_GROUPS.map((g) => ({ ...g, items: null })))
    .map((g) => ({ id: g.id, label: g.label, items: [...(g.items || Object.keys(ITEMS).filter((r) => ITEMS[r][2] === g.id))].filter((r) => ITEMS[r]) }));
  const placed = new Set(groups.flatMap((g) => g.items));
  for (const r of Object.keys(ITEMS)) if (!placed.has(r)) (groups.find((g) => g.id === ITEMS[r][2]) || groups[groups.length - 1]).items.push(r);
  return groups;
}
export const navLabel = (s) => t(s);

// 合并入口的页签 (放在页面最上面)
export const HUB_OPT_PAGES = ['customers'];
export function HubTabs({ page, role, cfg, go, counts = {} }) {
  const { byPage } = useModTodo();   // 650：哪个页签里有事，哪个页签标红数字；做完一起消
  const [optOn, setOptOn] = useState(false);
  useEffect(() => { setOptOn(false); }, [page]);
  useEffect(() => { const f = (e) => setOptOn(!!e.detail?.on); window.addEventListener('la9s:hubopt', f); return () => window.removeEventListener('la9s:hubopt', f); }, []);
  const h = hubOf(page); if (!h) return null;
  const tabs = hubTabsOf(h, cfg).filter(([r]) => ITEMS[r] && visibleTo(r, role, cfg));
  if (tabs.length < 2) return null;
  const cur = page === 'count' ? 'bins' : page;
  // 12-07 Frank：「选项设置」统一放在最上面这一排（照员工与工资），不放在页面里下面那排页签。页面自己听 la9s:hubopt 切过去
  const hasOpt = HUB_OPT_PAGES.includes(page) && role === 'admin';
  const setOpt = (on) => window.dispatchEvent(new CustomEvent('la9s:hubopt', { detail: { page, on } }));
  return <div className="hub-tabs" ref={(el) => { const b = el?.querySelector('button.on'); if (el && b && el.scrollWidth > el.clientWidth) el.scrollLeft = b.offsetLeft - (el.clientWidth - b.offsetWidth) / 2; }}>{tabs.map(([r, l]) => <button type="button" key={r} className={cur === r && !(hasOpt && optOn) ? 'on' : ''} onClick={() => { resetPeriods(); if (hasOpt) setOpt(false); go(r); }}>{l}{(byPage[r] || 0) + (counts[r] || 0) > 0 && <span className="tab-n">{(byPage[r] || 0) + (counts[r] || 0)}</span>}</button>)}{hasOpt && <button type="button" className={optOn ? 'on' : ''} onClick={() => setOpt(true)}>选项设置</button>}<TabOrderGear k={'hub:' + h} items={hubTabsOf(h, cfg)} title={`调「${HUB_LABEL[h] || h}」里几页的顺序`} /></div>;
}
