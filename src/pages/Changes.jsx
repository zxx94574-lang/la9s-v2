// 116 (体检第 2 组): 变更记录 + 系统健康 —— 改了哪个设置、谁、什么时候、改前 → 改后; 系统里各类数据多少、最近一次动是什么时候
import React, { useMemo, useState } from 'react';
import { call, SERVER } from '../db/client.js';
import { useApp, useData, Info, Choice, Modal, Pill } from '../components/ui.jsx';
import { friendlyError } from '../lib/format.js';
import Grid from '../components/Grid.jsx';
import { ExportPanel } from '../components/SettingsPanels.jsx';
import { dt, qty } from '../lib/format.js';
import { ITEMS } from '../components/Nav.jsx';

const KEY_NAME = { nav: '侧栏', bin_rooms: '库位布局', directive_jump: '指令跳转', report_rates: '月报汇率', opts: '选项', margin_rules: '毛利规则', price_settings: '汇率与取整', dash_rules: '经营总览规则', directive_rules: '指令规则', late_rules: '迟到规则', perm_matrix: '岗位权限', budget_months: '月度预算', cny_pricing: '人民币主线定价参数', approval_modes: '审批模式', nav_icons: '侧栏图标', doc_header_gs: 'G&S 抬头', bl_suggest: '大单建议打印', price_rules: '价格规则', rep_debt_rules: '员工欠款规则', grid_align: '表格对齐' };
const ACTION_NAME = { set_org_setting: '改设置', reset_setting: '恢复默认', set_org_file: '换文件', import_customers: '导入客户', import_products: '导入物料', import_stock: '导入库存', import_opening_items: '导入期初应收', import_packing_list: '导入箱单', import_purchase_orders: '导入采购单', import_sales_history: '导入历史销量', import_code_unify: '导入编码归一', set_code_unify: '编码归一', recompute_prices: '重算价格', lock_month: '锁月', unlock_month: '解锁月', transfer_customers: '移交客户', upsert_employee: '员工档案', add_employee_file: '员工证件', payroll_confirm: '确认工资', payroll_unconfirm: '撤回工资确认', cash_account: '资金账户', delete_category: '删种类', merge_category: '合并种类', rename_category: '种类改名', rename_model: '型号改名', edit_product_info: '改物料', set_usd_rate: '改美元汇率', set_attendance_rules: '打卡规则', set_work_schedule: '上班时间', set_block_on_debt: '欠款拦单', freeze_stock: '冻结库存', set_brand: '品牌', set_clearance: '清货标记', kd_opening_paste: '粘金蝶应收', kd_opening_clear: '期初差异调平', issue_directive: '下指令', issue_recurring: '定期任务', take_leave: '请假', receipt: '收款', create_prospect: '新潜客', archive_edit: '改档案', kingdee_fill: '回填金蝶单号', save_po: '采购单', set_po_info: '采购单信息', close_po_gap: '关采购差额', save_product_batch: '批次', delete_product_batch: '删批次', set_batch_freight: '批次运费', create_remittance: '汇回', report_issue: '报问题' };
const SETTING = (r) => ['set_org_setting', 'reset_setting', 'set_org_file'].includes(r.action);
// 11-28 页面编辑 / 全站字号：说成人话（哪一页、哪块隐藏了 / 改宽 / 改大小 / 顺序变了）
const TYPE_N = { page: '整体内容', h1: '页面标题', h2: '板块标题', num: '大数字', table: '表格', side: '侧栏菜单' };
const SPAN_N = { 12: '整行', 8: '2/3', 6: '一半', 4: '1/3', 3: '1/4' }; const SIZE_N = { 0.9: '小', 1: '标准', 1.15: '大', 1.3: '特大' };
const blockName = (k) => { const t = String(k).split('>').pop().split('|')[1] || ''; return t.replace(/#\d+$/, '').trim() || '一块'; };
export function layoutDiff(key, o, n) {
  o = o || {}; n = n || {};
  if (key === 'ui_type') { const d = Object.keys(TYPE_N).filter((k) => Number(o[k] || 1) !== Number(n[k] || 1)).map((k) => `${TYPE_N[k]} ${Math.round(Number(o[k] || 1) * 100)}% → ${Math.round(Number(n[k] || 1) * 100)}%`); return d.join('；') || '没变'; }
  const out = [];
  if (JSON.stringify(o.order || []) !== JSON.stringify(n.order || [])) out.push('顺序调了');
  const ks = new Set([...Object.keys(o.blocks || {}), ...Object.keys(n.blocks || {})]);
  ks.forEach((k) => { const a = o.blocks?.[k] || {}; const b = n.blocks?.[k] || {}; const nm = `「${blockName(k)}」`;
    if (!!a.hidden !== !!b.hidden) out.push(`${nm}${b.hidden ? '隐藏' : '显示'}`);
    if ((a.span || 12) !== (b.span || 12)) out.push(`${nm}宽 ${SPAN_N[b.span || 12]}`);
    if ((a.size || 1) !== (b.size || 1)) out.push(`${nm}${SIZE_N[b.size || 1]}`); });
  const sa = new Set(o.split || []); const sb = new Set(n.split || []);
  sb.forEach((k) => { if (!sa.has(k)) out.push(`「${blockName(k)}」拆开`); }); sa.forEach((k) => { if (!sb.has(k)) out.push(`「${blockName(k)}」合起来`); });
  return out.join('；') || '没变';
}
const newText = (r) => (r.action === 'reset_setting' ? '恢复默认' : SETTING(r) ? (isLayout(r.detail?.key) ? layoutDiff(r.detail.key, r.detail.old, r.detail.new) : short(r.detail?.new)) : short(noOB(r.detail)));
const noOB = (d) => { if (!d || typeof d !== 'object' || !('on_behalf' in d)) return d; const { on_behalf: _x, ...rest } = d; return rest; };   // eslint-disable-line no-unused-vars
const oldText = (r) => (SETTING(r) && !isLayout(r.detail?.key) ? short(r.detail?.old) : '');
function isLayout(k) { return k === 'ui_type' || String(k || '').startsWith('layout2:'); }
const whatOf = (r) => { const k = r.detail?.key; if (k === 'ui_type') return '全站字号'; if (k?.startsWith('layout2:')) { const pg = k.slice(8); return `页面编辑 · ${ITEMS[pg]?.[1] || pg}`; } if (k) return k.startsWith('opts:') ? `选项 · ${k.slice(5)}` : k.startsWith('filter_schemes:') ? `筛选方案 · ${k.slice(15)}` : (KEY_NAME[k] || k); return ACTION_NAME[r.action] || ACTION_NAME[r.action.replace(/_\w+$/, '_')] || r.action; };
// 624 ④（0175）：档案改动 —— 字段说成人话
const TBL_N = { customers: '客户', products: '物料', employees: '员工', cash_accounts: '资金账户', categories: '种类' };
const COL_N = { name: '名字', code: '编码', city: '城市', zone: '区', market: '市场', phone: '电话', tier: '档位', status: '状态', address: '地址', contact_name: '负责人', owner_employee_id: '归属销售员', credit_limit: '欠款上限', credit_days: '账期', has_agreement: '有协议', block_on_debt: '有欠款不出货', note: '备注', model: '型号', category_id: '种类', brand: '品牌', variant: '区分', kingdee_name: '金蝶名称', compat: '通用性', short_name: '简称', full_name: '全称', emp_no: '工号', position: '职位', dept: '部门', base_salary: '底薪', allowance: '补贴', sys_role: '系统岗位', active: '在用', deleted_at: '删除', shop_type: '店铺类型', supply: '供货', kind: '类型', kd_in_at: '金蝶录了', device_limit: '可用设备', follow_status: '跟进状态', currency: '币种', is_public: '公户', holder_employee_id: '持有人', linked_org_id: '关联客户账号', incentive_rate: '提成比例', incentive_basis: '提成算法', city_id: '城市', source: '来源', temp_code: '临时编码', monthly_qty: '月拿货量', shop_photo: '店铺照片', portal_opts: '下单端开关' };
const colN = (k) => COL_N[k] || k;
const vtxt = (v) => (v == null || v === '' ? '（空）' : v === '__big__' ? '（照片 / 文件）' : typeof v === 'object' ? JSON.stringify(v) : String(v));
function RevertModal({ title, body, onClose, onOk }) {
  const [why, setWhy] = useState(''); const [busy, setBusy] = useState(false);
  return <Modal title={title} risk="yellow" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={busy || !why.trim()} onClick={async () => { setBusy(true); try { await onOk(why.trim()); } finally { setBusy(false); } }}>退回去</button></>}>
    <div className="stack"><div className="small">{body}</div><div className="field req"><label>为什么退回去（留痕）</label><input className="in" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="例：录错了" /></div></div></Modal>;
}

const short = (v) => { if (v == null) return '（空）'; const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > 80 ? s.slice(0, 80) + '…' : s; };

export function Changes() {
  const { org, role, toast, refresh } = useApp();
  const [rv, setRv] = useState(null);
  const hist = useData(() => call(role, `select * from app.row_history_list($1, 1000)`, [org]).catch(() => []), [org, role]).data || [];
  const { data } = useData(() => call(role, `select * from app.change_log($1, 1000)`, [org]), [org, role]); const rows = useMemo(() => data || [], [data]);
  const [who, setWho] = useState('*'); const [kind, setKind] = useState('set');
  const people = useMemo(() => [...new Set(rows.map((r) => r.who))], [rows]);
  const shown = rows.filter((r) => (who === '*' || r.who === who) && (kind === '*' || (kind === 'set') === SETTING(r)));
  const hshown = hist.filter((r) => who === '*' || r.who === who);
  return (
    <>
      <div className="pagehead"><div><div className="eyebrow">Journal</div><h1>变更记录 <Info>中方改过的设置（规则参数、选项、侧栏、库位布局、汇率…），和客户 / 物料 / 员工 / 资金账户 / 种类档案的每一次改动，都在这里：谁、什么时候、改前 → 改后；每条都能「退回这条」（要写原因）。业务单据（订单 / 出库 / 收款）的改动在各张单的「操作记录」里，用单子自己的撤销 / 作废。</Info></h1></div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><Choice value={kind} onChange={setKind} options={[['set', '设置'], ['hist', '档案改动'], ['op', '导入 / 其他'], ['*', '全部']]} />
          <Choice value={who} onChange={setWho} options={[['*', '所有人'], ...people.map((p) => [p, p])]} /></div></div>
      {kind !== 'hist' && <div className="card"><Grid id="changes" compactTools rows={shown} rowKey={(r) => r.id} empty="还没有改过设置" columns={[
        { key: 'at', label: '时间', w: 140, render: (r) => dt(r.at) }, { key: 'who', label: '谁', w: 120, value: (r) => (r.detail?.acted_by ? `${r.who}（${r.detail.acted_by} 用他的账号）` : r.detail?.on_behalf ? `${r.who}（代 ${r.detail.on_behalf}）` : r.who), render: (r) => <span>{r.who}{r.detail?.on_behalf && <span className="pill blue" style={{ marginLeft: 4 }} title="以别人身份查看时解锁改的，实际是左边这个人改的">代 {r.detail.on_behalf}</span>}</span> },
        { key: 'what', label: '改了什么', w: 160, value: whatOf },
        { key: 'old', label: '改前', w: 260, value: oldText, render: (r) => <span className="small muted" title={JSON.stringify(r.detail?.old ?? '')}>{oldText(r)}</span> },
        { key: 'new', label: '改后 / 内容', w: 300, value: newText, render: (r) => { const v = newText(r); return <span className="small" title={JSON.stringify(SETTING(r) ? r.detail?.new ?? '' : r.detail ?? '')}>{v}</span>; } },
        { key: 'rv', label: '', w: 80, value: () => '', render: (r) => (role === 'admin' && ['set_org_setting', 'reset_setting'].includes(r.action) && r.detail?.key ? <button type="button" className="linkbtn small" onClick={() => setRv({ t: 'set', r })}>退回这条</button> : null) }]} /></div>}
      {kind === 'hist' && <div className="card"><Grid id="changes-hist" compactTools rows={hshown} rowKey={(r) => r.id} empty="还没有档案改动（从 0175 上线那天起记）" columns={[
        { key: 'at', label: '时间', w: 140, render: (r) => dt(r.at) }, { key: 'who', label: '谁', w: 100 },
        { key: 'tbl', label: '哪类', w: 80, value: (r) => TBL_N[r.tbl] || r.tbl },
        { key: 'label', label: '哪一条', w: 180, value: (r) => r.label || '' },
        { key: 'op', label: '怎么改', w: 70, value: (r) => ({ update: '改', insert: '新建', delete: '删除' })[r.op] || r.op },
        { key: 'fields', label: '改了什么', w: 340, value: (r) => (r.op === 'update' ? Object.keys(r.old || {}).map((k) => `${colN(k)}：${vtxt(r.old[k])} → ${vtxt(r.new?.[k])}`).join('；') : ''),
          render: (r) => (r.op === 'update' ? <span className="small">{Object.keys(r.old || {}).map((k) => <div key={k}><b>{colN(k)}</b> <span className="muted">{vtxt(r.old[k])}</span> → {vtxt(r.new?.[k])}</div>)}</span> : <span className="small muted">—</span>) },
        { key: 'state', label: '', w: 110, value: (r) => (r.reverted_by ? '已退回' : r.revert_of ? '退回' : ''), render: (r) => (r.reverted_by ? <Pill tone="gray">已退回</Pill> : r.revert_of ? <span title={r.note || ''}><Pill tone="blue">退回 · {r.note}</Pill></span>
          : r.op === 'update' && role === 'admin' ? <button type="button" className="linkbtn small" onClick={() => setRv({ t: 'row', r })}>退回这条</button> : null) }]} /></div>}
      {rv && <RevertModal title={rv.t === 'row' ? `退回：${TBL_N[rv.r.tbl] || ''} ${rv.r.label || ''}` : `退回设置：${whatOf(rv.r)}`}
        body={rv.t === 'row' ? <>只把这一次改的字段改回去：{Object.keys(rv.r.old || {}).map((k) => `${colN(k)} → ${vtxt(rv.r.old[k])}`).join('；')}。之后又被改过的字段不让退（先退后面那条）。</> : '把这个设置改回这次改之前的样子。之后又被改过就不让退。'}
        onClose={() => setRv(null)} onOk={async (why) => { try { await call(role, rv.t === 'row' ? `select app.row_history_revert($1,$2)` : `select app.setting_revert($1,$2)`, [rv.r.id, why]); toast('退回去了'); setRv(null); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } }} />}
    </>);
}

export function Health() {
  const { org, role } = useApp();
  const h = useData(() => call(role, `select app.system_health($1) as h`, [org]).then((r) => r[0]?.h || {}), [org, role]).data;
  const days = (v) => (v ? Math.floor((Date.now() - new Date(v).getTime()) / 864e5) : null);
  const backup = h?.last_export; const bd = days(backup);
  const Row = ({ k, v, sub, tone }) => <div className="hl-row"><span>{k}</span><b className={tone || ''}>{v}</b><small>{sub}</small></div>;
  return (
    <>
      <div className="pagehead"><div><div className="eyebrow">Santé</div><h1>系统健康 <Info>{SERVER ? '数据在服务器上，服务器每天自动备份一次、留 7 天。「导出整库」是你自己手里再留一份，建议每周导一次存到飞书云盘。' : '上线前数据只在这台电脑的浏览器里，「导出整库」是唯一备份，至少每周一次。上线后这里会显示服务器每天备份的时间。'}</Info></h1></div></div>
      {!h ? <div className="card"><div className="empty">加载中…</div></div> : <div className="card"><div className="card-b hl">
        <Row k="上次导出整库" v={backup ? dt(backup) : '从来没导过'} sub={bd == null ? '设置 → 导出整库' : `${bd} 天前`} tone={bd == null || bd > 7 ? 'red-t2' : ''} />
        <Row k="订单" v={qty(h.deals)} sub={h.last_deal ? `最近 ${dt(h.last_deal)}` : ''} />
        <Row k="出库单" v={qty(h.shipments)} sub={h.last_ship ? `最近 ${dt(h.last_ship)}` : ''} />
        <Row k="收款" v={qty(h.receipts)} sub={h.last_receipt ? `最近 ${dt(h.last_receipt)}` : ''} />
        <Row k="客户 / 物料" v={`${qty(h.customers)} / ${qty(h.products)}`} />
        <Row k="库存流水" v={qty(h.stock_moves)} sub="每一次进出库" />
        <Row k="看板快照" v={h.last_snapshot ? String(h.last_snapshot).slice(0, 10) : '没有'} sub="每天记一次，月报走势用" />
        <Row k="最近一次改设置" v={h.last_change ? dt(h.last_change) : '没有'} sub="见「变更记录」" />
      </div></div>}
      {h && <div className="card"><div className="card-h"><h2>现在就备份</h2></div><div className="card-b"><ExportPanel /></div></div>}
    </>);
}
