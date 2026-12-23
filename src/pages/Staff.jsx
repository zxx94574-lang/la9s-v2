// 员工与工资 (只中方). Frank 10-31:
//  表 1「员工档案」: 全名 / 工作名 / 邮箱 / 电话 / 部门 / 职位 / 入职 / 状态 / 证件照, 能单选的都单选, 日期用日期选择.
//  表 2「工资发放记录」: 每月一张, 列和 8 月 Excel 一样, 能导出同样式的 Excel; 中方批准、中方标记已付, 付了就锁死永久留底.
//  真实员工以飞书 STAFF INF 为准 (真实数据版开局导入), Excel 只是参考模板.
import { PayFrom, usePayFrom } from '../components/CashGaps.jsx';
import PwInput from '../components/PwInput.jsx';
import { kpiPayRows } from '../lib/kpiPay.js';
import { normPhone, fmtPhone } from '../lib/phone.js';
import { ConfirmEdit, HistoryBlock } from '../components/ProductDrawer.jsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import AttCalendar from '../components/AttCalendar.jsx';
import { q, call } from '../db/client.js';
import * as Q from '../db/queries.js';
import { useApp, useData, Pill, Modal, Drawer, DatePicker, MonthPicker, Thumb, FileDrop , PhoneInput, phoneValid, Choice, Info, Assumed, FRow, ConfirmBtn } from '../components/ui.jsx';
import Grid from '../components/Grid.jsx';
import { useOnLeave, OnLeavePill, LongLeaveModal } from '../components/LongLeave.jsx';
import OptionBoard from '../components/OptionBoard.jsx';
import { OptNote } from '../components/Opts.jsx';
import { customerOptions } from '../lib/customerOptions.js';
import { ROLE_LABELS, hasAny } from '../lib/domain.js';
import { staffOptions, optLabel, SYS_ROLES } from '../lib/staffOptions.js';
import { money, today, ymd, dDate, dt, friendlyError } from '../lib/format.js';
import { saveFile } from '../lib/saveFile.js';
import { optTag } from '../lib/tableOptions.js';
import { usePwReveal, PwCell, PwViewers } from '../components/PwReveal.jsx';
import { pwProblem, PW_RULE } from '../lib/pwRule.js';

const N = (v) => Number(v || 0);
const ym = (d) => d.slice(0, 7);
const STATUS = { draft: ['草稿', 'amber'], approved: ['已批准 · 待付', 'blue'], paid: ['已付 · 已锁定', 'green'] };

export default function Staff() {
  const { org, role } = useApp();
  const [tab, setTab] = useState(role === 'country_manager' || role === 'sales_manager' ? 'pay' : 'staff');
  const { data } = useData(async () => {
    const [staff, opt, co] = await Promise.all([q(Q.staffList, [org]), q(`select value from app.org_settings where org_id = $1 and key = 'staff_options'`, [org]), q(`select value from app.org_settings where org_id = $1 and key = 'customer_options'`, [org])]);
    return { staff, opts: { ...staffOptions(opt[0]?.value), cities: customerOptions(co[0]?.value).cities } };   // 11-28：负责城市引用「通用 · 城市」
  }, [org]);
  const payrollOnly = role === 'country_manager' || role === 'sales_manager';   // 罗兰 (国家经理): 只看工资单, 起草 + 初审
  if (role !== 'admin' && !payrollOnly) return <div className="card card-b lock">员工与工资只有中方能看。</div>;
  if (!data) return <div className="empty">加载中…</div>;
  return (
    <>
      <div className="pagehead"><div><div className="eyebrow">Personnel & salaires</div><h1>员工与工资</h1>
        <div className="sub">只有中方能看。员工信息以飞书 STAFF INF 为准；工资每月一张记录，中方批准、中方标记已付，付了就锁定，永久留底。</div></div></div>
      <div className="card">
        <div className="tabs">
          {(payrollOnly ? [['pay', '工资单']] : [['staff', '员工档案'], ['pay', '工资单'], ['opts', '选项设置']]).map(([k, l]) => <button type="button" key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
        </div>
        {tab === 'staff' && <StaffTable staff={data.staff} opts={data.opts} />}
        {tab === 'pay' && <Payroll staff={data.staff} opts={data.opts} />}
        {tab === 'opts' && <div style={{ padding: 14 }}><OptionBoard home="staff" /></div>}
      </div>
    </>
  );
}

// ───────── 表 1 员工档案 (Frank 11-07: 像飞书一样, 点一下选格子、再点进编辑, 改一格存一格; 也能点 ↗ 打开完整档案) ─────────
const daysSince = (d) => (d ? Math.max(0, Math.floor((new Date(today()) - new Date(String(d).slice(0, 10))) / 864e5)) : null);
const DEV_OPTS = [['0', '不限（不用批准）'], ['1', '1 台'], ['2', '2 台'], ['3', '3 台']];
const devLabel = (v) => (Number(v) === 0 ? '不限' : `${v} 台`);
function StaffTable({ staff, opts }) {
  const { org, role, toast, refresh, tick } = useApp();
  const { data: devRows } = useData(() => (role === 'admin' ? call(role, `select * from app.staff_device_limits($1)`, [org]).catch(() => []) : Promise.resolve([])), [org, role, tick]);
  const [show, setShow] = useState('active');
  const onLeave = useOnLeave();   // 581：今天在批准的长假里 = 休假中
  const [edit, setEdit] = useState(null);
  const R = usePwReveal(); const [viewers, setViewers] = useState(false); const [initPw, setInitPw] = useState(false);
  // 12-04 Frank：员工档案能删行（上系统前离职的不追究）。删 = 收起来：老单据里名字照样显示，名下客户进待认领，账号锁住；删错了点「撤销」
  const [delAsk, setDelAsk] = useState(null); const [delWhy, setDelWhy] = useState(''); const [lastDel, setLastDel] = useState(null);
  const doDelete = async () => {
    const ids = delAsk.map((e) => e.id);
    try { const [{ n }] = await call(role, `select app.delete_employees($1,$2::uuid[],$3) as n`, [org, `{${ids.join(',')}}`, delWhy || null]); setLastDel({ ids, names: delAsk.map((e) => e.short_name || e.full_name) }); setDelAsk(null); setDelWhy(''); toast(`已删 ${n} 人`); refresh(); }
    catch (err) { toast(friendlyError(err), 'err'); }
  };
  const undoDelete = async () => {
    try { await call(role, `select app.restore_employees($1,$2::uuid[])`, [org, `{${lastDel.ids.join(',')}}`]); toast(`已撤销，${lastDel.names.join('、')} 回来了`); setLastDel(null); refresh(); }
    catch (err) { toast(friendlyError(err), 'err'); }
  };
  const people = staff.filter((e) => !e.is_account);
  const accounts = staff.filter((e) => e.is_account);
  const rows = people.filter((e) => (show === 'all' ? true : show === 'active' ? e.active : !e.active));
  const orig = (e, k) => (k === 'joined_on' ? (e.joined || '') : k === 'resigned_on' ? (e.resigned || '') : e[k] == null ? '' : String(e[k]));
  const cur = orig;
  // 改一格存一格: 把这一行其他字段原样带上 (upsert_employee 是整行写)
  // 同一批里同一个人改了几格 (比如粘贴一整行): 后面的保存要带上前面刚改的值, 不然互相覆盖
  const pend = useRef({});
  const saveCell = async (e, k, v, meta) => {
    pend.current[e.id] = { ...(pend.current[e.id] || {}), [k]: v };
    const mine = pend.current[e.id];
    const payload = {};
    for (const f of ['emp_no', 'short_name', 'full_name', 'phone', 'email', 'feishu_name', 'city', 'address', 'department', 'position', 'sys_role', 'sales_channel', 'joined_on', 'resigned_on', 'base_salary', 'allowance', 'incentive_rate', 'incentive_per_piece', 'note']) payload[f] = f in mine ? mine[f] : orig(e, f);
    payload.active = e.active;
    if (!meta?.batch || meta.last) setTimeout(() => { pend.current = {}; }, 0);
    try { await call(role, `select app.upsert_employee($1,$2,$3)`, [org, e.id, JSON.stringify(payload)]); if (!meta?.batch || meta.last) { toast(meta?.batch ? `已保存 ${meta.total} 格` : '已保存'); refresh(); } }
    catch (err) { toast(friendlyError(err), 'err'); }
  };
  const setPosCell = (e, v, m) => {
    const p = opts.positions.find((x) => x.v === v);
    pend.current[e.id] = { ...(pend.current[e.id] || {}), ...(p?.role ? { sys_role: p.role } : {}), ...(!cur(e, 'department') && p?.dept ? { department: p.dept } : {}) };
    return saveCell(e, 'position', v, m);
  };
  const txt = (k) => (e) => ({ type: 'text', value: cur(e, k), onChange: (v, m) => saveCell(e, k, v, m) });
  const dev = useMemo(() => Object.fromEntries((devRows || []).map((r) => [r.employee_id, r])), [devRows]);
  const sel = (k, options) => (e) => ({ type: 'select', value: cur(e, k), onChange: (v, m) => saveCell(e, k, v, m), options: [['', '—'], ...options.map((o) => [o.v, o.l]), ...(cur(e, k) && !options.some((o) => o.v === cur(e, k)) ? [[cur(e, k), cur(e, k)]] : [])] });
  // 列照 Frank 11-07 定的顺序: 工号、全称、简称、部门、职位、入职日期、负责城市、电话、邮箱、住址、身份证照片. 拖表头可以调顺序, 定下来就不动.
  const cols = [
    { key: 'emp_no', label: '工号', w: 80, value: (e) => cur(e, 'emp_no'), edit: txt('emp_no') },
    // 12-04 Frank：工号 = 账号；密码列只有能看密码的人（Frank、波哥）才有，默认星号，点小眼睛输二级密码后整列显示，显示时点格子能直接改
    ...(R.can ? [{ key: 'password', label: '密码', w: 160, value: (e) => R.pw?.[e.id]?.password || '', render: (e) => <PwCell R={R} emp={e} />,
      edit: (e) => (R.pw?.[e.id] ? { type: 'text', value: R.pw[e.id].password || '', placeholder: R.pw[e.id].has_password ? '以前设的看不到，点这里重设' : '还没设，点这里设', onChange: async (v) => {
        if (!v || v === R.pw[e.id].password) return;
        try { await call(role, `select app.set_staff_password($1,$2)`, [e.id, v]); toast(`${e.short_name || e.full_name} 的密码改好了，他下次登录要先改成自己的`); R.reload(); } catch (err) { toast(friendlyError(err), 'err'); }
      } } : undefined) }] : []),
    // 12-06 Frank：每个账号能在几台设备上登录（不限 = 不用批准；默认 1 台，第一台自动过、再换要批准）
    ...(role === 'admin' ? [{ key: 'device_limit', label: '可用设备', w: 100, value: (e) => (dev[e.id] ? devLabel(dev[e.id].device_limit) : ''),
      render: (e) => (dev[e.id] ? (Number(dev[e.id].device_limit) === 0 ? <Pill tone="amber">不限</Pill> : <span>{dev[e.id].device_limit} 台<span className="muted small"> · 已用 {dev[e.id].n_ok}</span></span>) : <span className="muted small">没账号</span>),
      edit: (e) => (dev[e.id] ? { type: 'select', value: String(dev[e.id].device_limit), options: DEV_OPTS, onChange: async (v) => {
        try { await call(role, `select app.set_device_limit($1,'staff',$2,$3)`, [org, e.id, Number(v)]); toast(`${e.short_name || e.full_name}：可用设备 = ${devLabel(v)}`); refresh(); } catch (err) { toast(friendlyError(err), 'err'); }
      } } : null) }] : []),
    { key: 'full_name', label: '全称', w: 230, value: (e) => cur(e, 'full_name'), edit: txt('full_name') },
    { key: 'short_name', label: '简称', w: 100, value: (e) => cur(e, 'short_name'), edit: txt('short_name') },
    { key: 'department', label: '部门', w: 120, value: (e) => optLabel(opts.departments, cur(e, 'department')), ...optTag(opts.departments, (e) => cur(e, 'department')), edit: sel('department', opts.departments) },
    // 12-04 Frank：职位选项里定好了属于哪个部门、对应哪个系统岗位 → 表格里改职位，部门（空着时）和系统岗位跟着变，同弹窗里一样
    { key: 'position', label: '职位', w: 130, value: (e) => optLabel(opts.positions, cur(e, 'position')), ...optTag(opts.positions, (e) => cur(e, 'position')), edit: (e) => ({ ...sel('position', opts.positions)(e), onChange: (v, m) => setPosCell(e, v, m) }) },
    { key: 'joined_on', label: '入职日期', w: 110, value: (e) => cur(e, 'joined_on'), edit: (e) => ({ type: 'date', value: cur(e, 'joined_on'), onChange: (v, m) => saveCell(e, 'joined_on', v, m) }) },
    { key: 'tenure', label: '在职天数', w: 90, type: 'number', value: (e) => daysSince(e.active ? e.joined : null) ?? (e.joined && e.resigned ? Math.floor((new Date(e.resigned) - new Date(e.joined)) / 864e5) : null), render: (e) => { const d = e.active ? daysSince(e.joined) : (e.joined && e.resigned ? Math.floor((new Date(e.resigned) - new Date(e.joined)) / 864e5) : null); return d == null ? '' : <span title={e.active ? '从入职日期算到今天' : '入职到离职'}>{d.toLocaleString('en-US')}</span>; } },
    { key: 'city', label: '负责城市', w: 100, value: (e) => optLabel(opts.cities, cur(e, 'city')), ...optTag(opts.cities, (e) => cur(e, 'city')), edit: sel('city', opts.cities) },
    { key: 'phone', label: '电话', w: 150, value: (e) => cur(e, 'phone'), render: (e) => fmtPhone(cur(e, 'phone')), edit: (e) => ({ type: 'text', value: cur(e, 'phone'), onChange: (v, m) => { const n = normPhone(v); if (!n.valid) return toast(`电话位数不对：${v}（+${n.cc} 要 ${n.need} 位）`, 'err'); saveCell(e, 'phone', n.formatted, m); } }) },
    { key: 'email', label: '邮箱', w: 190, value: (e) => cur(e, 'email'), edit: txt('email') },
    { key: 'address', label: '住址', w: 200, value: (e) => cur(e, 'address'), edit: txt('address') },
    { key: 'files', label: '身份证照片', w: 90, value: (e) => N(e.files), render: (e) => (N(e.files) ? <Pill tone="blue">{N(e.files)} 张</Pill> : <span className="muted small">没有</span>) },
    { key: 'active', label: '状态', w: 120, value: (e) => (!e.active ? '离职' : onLeave[e.id] ? '休假中' : '在职'), render: (e) => (e.active ? (onLeave[e.id] ? <OnLeavePill lv={onLeave[e.id]} /> : <Pill tone="green">在职</Pill>) : <Pill>离职{e.resigned ? ` ${e.resigned.slice(5)}` : ''}</Pill>) },
    { key: 'base_salary', label: '底薪', w: 110, hidden: true, type: 'money', value: (e) => N(cur(e, 'base_salary')), edit: (e) => ({ type: 'number', value: cur(e, 'base_salary'), onChange: (v, m) => saveCell(e, 'base_salary', v.replace(/[^\d.]/g, ''), m) }) },
    { key: 'sales_channel', label: '销售渠道', w: 100, hidden: true, value: (e) => optLabel(opts.sales_channels, e.sales_channel), ...optTag(opts.sales_channels, (e) => e.sales_channel) },
    { key: 'sys_role', label: '系统岗位', w: 100, hidden: true, value: (e) => ROLE_LABELS[e.sys_role] || '' },
    { key: 'feishu_name', label: '飞书账号', w: 150, hidden: true },
    { key: 'missing', label: '缺什么', w: 130, value: (e) => [!cur(e, 'emp_no') && '工号', !cur(e, 'department') && '部门', !cur(e, 'position') && '职位', !cur(e, 'joined_on') && '入职日期', !cur(e, 'phone') && '电话'].filter(Boolean).join('、'),
      render: (e) => { const m = [!cur(e, 'emp_no') && '工号', !cur(e, 'department') && '部门', !cur(e, 'position') && '职位', !cur(e, 'joined_on') && '入职日期', !cur(e, 'phone') && '电话'].filter(Boolean); return m.length ? <span className="pill amber">缺 {m.join('、')}</span> : ''; } },
  ];
  return (
    <>
      {lastDel && <div className="banner info row" style={{ gap: 8, margin: '0 14px 8px' }}><span className="grow">已删：{lastDel.names.join('、')}（名下客户进了待认领，老单据里名字照样显示）</span><button type="button" className="btn sm primary" onClick={undoDelete}>撤销</button><button type="button" className="btn sm ghost" onClick={() => setLastDel(null)}>知道了</button></div>}
      <Grid id="staff4" pin="short_name" table="employees" columns={cols} rows={rows} onRowClick={(e) => setEdit(e)} empty="没有员工"
        foot={(rs) => ({ short_name: `${rs.length} 人` })}
        onDelete={role === 'admin' ? (e, i, rs) => setDelAsk((rs || [e]).filter((x) => x.id)) : undefined}
        tools={<>
          <div className="chips">{[['active', `在职 ${people.filter((e) => e.active).length}`], ['inactive', `离职 ${people.filter((e) => !e.active).length}`], ['all', '全部']].map(([k, l]) =>
            <button type="button" key={k} className={`chip ${show === k ? 'on' : ''}`} onClick={() => setShow(k)}>{l}</button>)}</div>
          <button type="button" className="btn sm" onClick={() => setEdit({})}>＋ 新员工</button>
          {R.can && (R.pw ? <button type="button" className="btn sm ghost" onClick={R.hide}>藏起密码</button> : null)}
          {R.can && <button type="button" className="btn sm ghost" onClick={() => setViewers(true)}>谁能看密码</button>}
          {role === 'admin' && <button type="button" className="btn sm ghost" onClick={() => setInitPw(true)}>统一初始密码</button>}
          <Info>怎么改：点一下选中格子，再点一下就能改，改完自动保存。看完整档案（证件照在里面）：点行号旁边的 ↗。</Info></>} />
      {accounts.length > 0 && <div className="small muted" style={{ padding: '8px 14px' }}>另有 {accounts.length} 个系统岗位账号（{accounts.map((a) => a.short_name).join('、')}），只用来右上角切换岗位演示，不算员工。</div>}
      {edit && <EmpModal e={edit} opts={opts} onClose={() => setEdit(null)} />}
      {R.modal}
      {viewers && <PwViewers onClose={() => setViewers(false)} />}
      {initPw && <InitPwModal onClose={() => setInitPw(false)} onDone={() => { R.reload?.(); refresh(); }} />}
      {delAsk && <Modal risk="yellow" title={`删掉 ${delAsk.length} 个员工`} onClose={() => setDelAsk(null)}
        footer={<><button type="button" className="btn" onClick={() => setDelAsk(null)}>先不删</button><button type="button" className="btn danger" onClick={doDelete}>删掉</button></>}>
        <div className="stack">
          <div><b>{delAsk.map((e) => e.short_name || e.full_name).join('、')}</b></div>
          <div className="small">删了以后员工档案里不再显示；他经手过的老单据、打卡、工资里名字照样在；名下客户进「待认领」；账号锁住登不进来。删错了马上能撤销。</div>
          <OptNote optKey="emp_delete" title="删员工的原因" options={['上系统前就离职了', '录错了 / 重复的', '其他']} value={delWhy} onChange={setDelWhy} />
        </div>
      </Modal>}
    </>
  );
}

async function compress(file) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
  const s = Math.min(1, 1000 / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return { data: c.toDataURL('image/jpeg', 0.8).split(',')[1], w: c.width, h: c.height, name: file.name || 'photo.jpg' };
}

function Select({ value, onChange, options, placeholder = '— 选择 —' }) {
  return (
    <Choice value={value || ''} onChange={onChange} options={options.map((o) => [o.v, o.l])} empty={placeholder} flat={false} />
  );
}

export function EmpModal({ e, opts, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const s = (v) => (v == null || v === '' ? '' : String(Number(v)));
  const [f, setF] = useState({
    emp_no: e.emp_no || '', short_name: e.short_name || '', full_name: e.full_name || '', phone: e.phone || '', email: e.email || '', feishu_name: e.feishu_name || '',
    city: e.city || '', address: e.address || '',
    department: e.department || '', position: e.position || '', sys_role: e.sys_role || '', sales_channel: e.sales_channel || '',
    joined_on: e.joined || '', resigned_on: e.resigned || '', active: e.active !== false,
    base_salary: s(e.base_salary), allowance: s(e.allowance), incentive_rate: s(e.incentive_rate), incentive_per_piece: s(e.incentive_per_piece), note: e.note || '',
  });
  const [kind, setKind] = useState('id_front');
  const [queued, setQueued] = useState([]);
  const onLeave = useOnLeave(); const [lv, setLv] = useState(false);   // 581：休假中 + 登记休假
  // 206: 已有员工的档案先锁着, 点「✎ 修改」解锁; 保存前列出改前 → 改后 + 自检, 确认后存并留记录
  const [f0] = useState(() => f);
  const [locked, setLocked] = useState(!!e.id);
  const [confirm, setConfirm] = useState(null);
  const { data: hist } = useData(() => (e.id && role === 'admin' ? call(role, `select * from app.archive_history($1,'employee',$2)`, [org, e.id]) : Promise.resolve([])), [e.id, org]);
  const { data: files } = useData(() => (e.id ? q(Q.employeeFiles, [e.id]) : Promise.resolve([])), [e.id]);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const setPos = (v) => { const p = opts.positions.find((x) => x.v === v); setF((x) => ({ ...x, position: v, sys_role: p?.role || x.sys_role, department: x.department || p?.dept || '', sales_channel: /SALES STAFF/.test(v) ? x.sales_channel : '' })); };
  const posOpts = opts.positions.filter((p) => !f.department || !p.dept || p.dept === f.department || p.v === f.position);
  const inp = (k, l, o = {}) => <div className="field"><label>{l}</label><input className="in" inputMode={o.num ? 'decimal' : o.mode} value={f[k]} placeholder={o.ph}
    onChange={(x) => set(k)(o.num ? x.target.value.replace(/[^\d.]/g, '') : x.target.value)} /></div>;
  const emailBad = f.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email);
  const LABEL = { emp_no: '工号', short_name: '简称', full_name: '全称', phone: '电话', email: '邮箱', feishu_name: '飞书账号', city: '负责城市', address: '住址', department: '部门', position: '职位', sys_role: '系统岗位', sales_channel: '销售类型', joined_on: '入职日期', resigned_on: '离职日期', active: '在职', base_salary: '合同底薪', allowance: '每月补贴', incentive_rate: '奖金 %', incentive_per_piece: '奖金 每件', note: '备注' };
  const review = () => {
    if (!e.id) return go();
    const rows = Object.keys(LABEL).filter((k) => String(f0[k] ?? '') !== String(f[k] ?? '')).map((k) => [LABEL[k], k === 'active' ? (f0[k] ? '在职' : '离职') : (f0[k] || '—'), k === 'active' ? (f[k] ? '在职' : '离职') : (f[k] || '—')]);
    if (!rows.length && !queued.length) { setLocked(true); return toast('没有改动，已锁回'); }
    const checks = [];
    if (f.phone && !phoneValid(f.phone)) return toast(`电话位数不对：${f.phone}，改对了再存`, 'err');
    for (const k of ['base_salary', 'allowance']) {
      const a = Number(f0[k] || 0), b = Number(f[k] || 0);
      if (b < 0) checks.push({ tone: 'red', msg: `${LABEL[k]}不能是负数` });
      else if (a > 0 && Math.abs(b - a) / a > 0.1) checks.push({ tone: 'amber', msg: `${LABEL[k]}从 ${a.toLocaleString('en-US')} 改到 ${b.toLocaleString('en-US')}，变动超过 10%` });
    }
    if (f0.active && !f.active) checks.push({ tone: 'amber', msg: '改成离职：名下客户不会自动换人。保存后去「客户档案 → 按销售员 → ⇄ 移交客户」一次转给接手的人（不选人 = 放进待认领）' });
    setConfirm({ rows: rows.length ? rows : [['证件照', '—', `新加 ${queued.length} 张`]], checks });
  };
  const go = async (reason) => {
    try {
      const [{ id }] = await call(role, `select app.upsert_employee($1,$2,$3) as id`, [org, e.id || null, JSON.stringify(f)]);
      for (const p of queued) await call(role, `select app.add_employee_file($1,$2,$3,$4,'image/jpeg',$5,$6,$7)`, [org, id, p.kind, p.name, p.data, p.w, p.h]);
      if (e.id && confirm) await call(role, `select app.log_archive_edit($1,'employee',$2,$3,$4,$5)`, [org, e.id, JSON.stringify(Object.fromEntries(confirm.rows.map(([l, a, b]) => [l, [a, b]]))), JSON.stringify(confirm.checks.map((c) => `${c.tone === 'red' ? '红' : '黄'}：${c.msg}`)), reason || null]).catch(() => {});
      toast(e.id ? '已保存，档案已锁回' : '已保存'); refresh(); onClose();
    } catch (x) { toast(friendlyError(x), 'err'); }
  };
  const addFile = async (file) => { if (!file?.type?.startsWith('image/')) return toast('请选图片', 'err'); const p = await compress(file); setQueued((x) => [...x, { ...p, kind }]); };
  const removeFile = async (id) => { try { await call(role, `select app.remove_employee_file($1)`, [id]); toast('已移除（记录还在审计里）'); refresh(); } catch (x) { toast(friendlyError(x), 'err'); } };
  const KIND = { id_front: '身份证正面', id_back: '身份证反面', id: '证件', contract: '合同', other: '其他' };
  const all = [...(files || []).map((x) => ({ ...x, src: `data:${x.mime};base64,${x.data}`, saved: true })), ...queued.map((x, i) => ({ ...x, i, src: `data:image/jpeg;base64,${x.data}` }))];
  return (
    <Modal wide title={e.id ? `员工 · ${e.short_name}` : '新员工'} onClose={onClose}
      footer={locked ? <><button type="button" className="btn" onClick={onClose}>关闭</button>{hasAny(role, ['admin', 'sales_manager']) && <button type="button" className="btn primary" onClick={() => setLocked(false)}>✎ 修改</button>}</>
        : <><button type="button" className="btn" onClick={() => (e.id ? (setF(f0), setQueued([]), setLocked(true)) : onClose())}>{e.id ? '取消修改' : '取消'}</button><button type="button" className="btn primary" disabled={!f.short_name.trim() || emailBad} onClick={review}>{e.id ? '保存修改…' : '保存'}</button></>}>
      {locked && <div className="banner info" style={{ marginBottom: 10 }}>档案已锁住，点右下角「✎ 修改」解锁；保存前会列出改了什么并自检，存完自动锁回。</div>}
      {e.id && e.active !== false && (onLeave[e.id] || role === 'admin') && <div className="row" style={{ gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        {onLeave[e.id] ? <OnLeavePill lv={onLeave[e.id]} /> : <span className="muted small">产假、年假这种一段日子的假：</span>}
        {role === 'admin' && <button type="button" className="btn sm" title="填起止日期，到了日子自动显示「休假中」，到期自动变回在职；带薪的照发底薪" onClick={() => setLv(true)}>{onLeave[e.id] ? '再登记一段' : '登记休假'}</button>}
        {onLeave[e.id] && role === 'admin' && <span className="muted small">改结束日期 / 撤销在「打卡 → 我打卡」页下面的「长假 / 产假」里</span>}</div>}
      {lv && <LongLeaveModal emp={{ id: e.id, name: e.short_name || e.full_name }} onClose={() => setLv(false)} />}
      <fieldset className="lockset" disabled={locked}>
      <div className="grid2">
        {inp('emp_no', '工号（S + 三位数字，比如 S001；你自己编，离职不回收）', { ph: 'S001' })}{inp('full_name', '全称（大写，和证件一致）')}{inp('short_name', '简称 *（比如 Grace）')}
        <div className="field"><label>电话</label><PhoneInput value={f.phone} onChange={(v) => setF((x) => ({ ...x, phone: v }))} /></div><div className="field"><label>负责城市</label><Choice flat={false} value={f.city} onChange={(v) => setF((x) => ({ ...x, city: v }))} options={[['', '—'], ...(opts.cities || []).map((c) => [c.v, c.l]), ...(f.city && !(opts.cities || []).some((c) => c.v === f.city) ? [[f.city, f.city]] : [])]} placeholder="选城市…" /></div>{inp('address', '住址')}
        <div className="field"><label>邮箱</label><input className={`in ${emailBad ? 'err' : ''}`} inputMode="email" value={f.email} onChange={(x) => set('email')(x.target.value.trim())} />{emailBad && <span className="small red-t">格式不对</span>}</div>
        <div className="field"><label>部门</label><Select value={f.department} onChange={(v) => setF((x) => ({ ...x, department: v, position: opts.positions.find((p) => p.v === x.position && (!p.dept || p.dept === v)) ? x.position : '' }))} options={opts.departments} /></div>
        <div className="field"><label>职位</label><Select value={f.position} onChange={setPos} options={posOpts} /></div>
        {/SALES STAFF/.test(f.position) && <div className="field"><label>销售类型</label><div className="chips">{opts.sales_channels.map((c) =>
          <button type="button" key={c.v} className={`chip ${f.sales_channel === c.v ? 'on' : ''}`} onClick={() => set('sales_channel')(f.sales_channel === c.v ? '' : c.v)}>{c.l}</button>)}</div></div>}
        <div className="field"><label>系统岗位（登录后能做什么；选职位会自动带出）</label>
          <Select value={f.sys_role} onChange={set('sys_role')} options={SYS_ROLES.map((r) => ({ v: r, l: ROLE_LABELS[r] }))} placeholder="— 不登录系统 —" /></div>
        <div className="field"><label>入职日期</label><DatePicker value={f.joined_on || null} onChange={set('joined_on')} label={f.joined_on ? '' : '选日期'} /></div>
        <div className="field"><label>状态</label><div className="row" style={{ gap: 8 }}>
          <div className="chips">{[[true, '在职'], [false, '离职']].map(([v, l]) => <button type="button" key={l} className={`chip ${f.active === v ? 'on' : ''}`} onClick={() => set('active')(v)}>{l}</button>)}</div>
          {!f.active && <DatePicker value={f.resigned_on || null} onChange={set('resigned_on')} label="离职日期" />}
          {e.id && f.active && <OnLeavePill lv={onLeave[e.id]} />}</div></div>
        {inp('feishu_name', '飞书账号（显示名）')}
        {inp('base_salary', '合同底薪 XOF（满勤）', { num: true })}{inp('allowance', '每月补贴 XOF', { num: true })}
        {inp('incentive_rate', '个人奖金：归属客户出库金额 %（待对规则）', { num: true })}{inp('incentive_per_piece', '个人奖金：每件 XOF（待对规则）', { num: true })}
        {inp('note', '备注')}
      </div>
      </fieldset>
      <div className="stack" style={{ marginTop: 14, gap: 8 }}>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><b>证件照</b><span className="small muted">只有中方能看。存在系统里，不会删除（移除只是隐藏，审计里有记录）。</span><span className="grow" />
          <span className="small">这张是</span><Choice value={kind} onChange={setKind} options={Object.entries(KIND)} size="sm" /></div>
        <FileDrop accept="image/*" multiple compact label="把身份证照片拖到这里，或点击从电脑选" hint="可一次拖多张，按上面选的类型归档；也可以 ⌘V 粘贴截图" onFiles={(fs) => fs.forEach((f) => addFile(f))} />
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          {all.length === 0 && <span className="muted small">还没有照片</span>}
          {all.map((p, i) => (
            <div key={p.id || `q${p.i}`} className="stack" style={{ gap: 4, alignItems: 'center' }}>
              <Thumb src={p.src} size={96} group={all.map((x) => ({ src: x.src, label: KIND[x.kind] }))} label={KIND[p.kind]} />
              <span className="small">{KIND[p.kind] || p.kind}{p.saved ? '' : '（保存后上传）'}</span>
              {p.saved ? <ConfirmBtn className="btn sm ghost" title="移除这份文件？" body={'移除后档案里就看不到了（审计里留着「谁、什么时候移除的」）。'} okText="确认移除" onOk={() => removeFile(p.id)}>移除</ConfirmBtn>
                : <button type="button" className="btn sm ghost" onClick={() => setQueued((x) => x.filter((_, j) => j !== p.i))}>×</button>}
            </div>))}
        </div>
      </div>
      {e.id && role === 'admin' && <AccountBlock empId={e.id} empNo={e.emp_no} active={e.active !== false} />}
      {e.id && role === 'admin' && <div style={{ marginTop: 12 }}><HistoryBlock hist={hist} title="修改记录" /></div>}
      {confirm && <ConfirmEdit c={confirm} title="确认修改员工档案" onBack={() => setConfirm(null)} onSave={(r) => go(r)} />}
    </Modal>
  );
}

// 12-04 Frank：所有员工账号设成同一个初始密码 → 解锁 → 第一次登录必须改成自己的；改完的新密码照样能在密码列看到
function InitPwModal({ onClose, onDone }) {
  const { org, role, toast } = useApp();
  const [pw, setPw] = useState(''); const [show, setShow] = useState(false); const [skip, setSkip] = useState(true);
  const [busy, setBusy] = useState(false); const [res, setRes] = useState(null);
  const err = pw ? pwProblem(pw) : null;
  const go = async () => {
    setBusy(true);
    try { const r = (await call(role, `select app.staff_set_initial_password($1,$2,$3) as r`, [org, pw, skip]))[0]?.r; setRes(r); toast(`已给 ${r?.count || 0} 个账号设好初始密码`); onDone?.(); }
    catch (er) { toast(friendlyError(er), 'err'); } finally { setBusy(false); }
  };
  return (
    <Modal risk="yellow" title="统一初始密码" onClose={onClose}
      footer={res ? <button type="button" className="btn primary" onClick={onClose}>好</button>
        : <><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={busy || !pw || !!err} onClick={go}>设好并解锁</button></>}>
      {res ? <div className="stack" style={{ gap: 8 }}>
        <div>已给 <b>{res.count}</b> 个账号设好：{(res.logins || []).join('、') || '—'}</div>
        <div className="small muted">他们用「工号 + 这个密码」登录，进去第一件事就是改成自己的密码（{PW_RULE}）。{res.days} 天内不改，这个初始密码就失效，要你再设一次。改好的新密码你在密码列能看到。</div>
      </div> : <div className="stack" style={{ gap: 10 }}>
        <div>给所有<b>有工号、在职</b>的员工设同一个密码，并解锁；不含你自己的账号、不含停用的（比如测试账号）。</div>
        <FRow label="初始密码"><PwInput autoComplete="new-password" wrapStyle={{ width: 240 }} value={pw} onChange={setPw} shown={show} onShown={setShow} placeholder={PW_RULE} /></FRow>
        {err && <div className="small" style={{ color: 'var(--red)' }}>{err}</div>}
        <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />跳过已经自己改过密码的人</label>
        <div className="small muted">安全提醒：这个密码大家都一样，谁先登录谁的账号就被他占了设备。所以当面告诉员工，让他们当天就登录、改成自己的；3 天内没改的自动失效。</div>
      </div>}
    </Modal>);
}

// 11-18 (Frank 第 13 点): 工号 = 登录账号. 有工号就自动有账号位置, 默认锁住; 密码中方在这里手动输; 设了才能解锁. 只中方看得到这一块.
const XROLES = ['manager', 'sales_manager', 'hotline', 'sales', 'picker', 'finance', 'country_manager'];
function AccountBlock({ empId, empNo, active }) {
  const { role, toast, refresh, tick } = useApp();
  const [pw, setPw] = useState(''); const [show, setShow] = useState(false); const [busy, setBusy] = useState(false);
  const { data } = useData(() => call(role, `select * from app.v_staff_accounts where employee_id = $1`, [empId]), [empId, tick, role]);
  if (!data) return null;
  const a = data[0];
  const run = async (msg, sql, p) => { setBusy(true); try { await call(role, sql, p); toast(msg); setPw(''); refresh(); } catch (er) { toast(friendlyError(er), 'err'); } finally { setBusy(false); } };
  return (
    <div className="card" style={{ marginTop: 14 }}>
      <div className="card-h"><h2>登录账号</h2>{!a ? <Pill tone="gray">没有工号 = 没有账号</Pill> : a.locked ? <Pill tone="red">锁着</Pill> : <Pill tone="green">已开通</Pill>}
        <Info>工号就是登录账号。填了工号，系统自动留一个账号位置，默认锁着；你在这里设了密码就自动解锁，这个人就登得进来（要拦住他就点「锁住」）。密码只能设 / 重设，存的是加密后的，谁也看不到原文。员工离职（停用）自动锁上。</Info>
<Assumed>服务器版用这里的工号 + 密码登录（工号@staff 自动建好）；你设 / 重设密码后，员工第一次登录必须自己再改一次。浏览器单机版还是右上角切岗位，这里设的先存着。密码规矩：至少 8 位、字母和数字都要有、不能带工号（中方设的和员工自己改的一样）；中方设的密码 3 天内没改就失效，要重设；忘了只能找中方重设。</Assumed></div>
      {a ? <div className="card-b stack" style={{ gap: 10 }}>
        {a.reset_asked_at && <div className="banner info">这个人 {dt(a.reset_asked_at)} 在登录页点了「忘记密码」。在下面输一个新密码点保存，再当面或 WhatsApp 告诉他；他登录后要自己再改一次。</div>}
        <FRow label="账号"><b className="mono">{a.login}</b><span className="small muted">（= 工号，改工号这里跟着变）</span></FRow>
        <FRow label="密码"><PwInput autoComplete="new-password" wrapStyle={{ width: 220 }} placeholder={a.has_password ? '已设（输入新的 = 重设）' : '还没设，输入密码'} value={pw} onChange={setPw} shown={show} onShown={setShow} />
          <button type="button" className="btn sm primary" disabled={busy || !!pwProblem(pw, a.login)} title={pwProblem(pw, a.login) || ''} onClick={() => run(a.has_password ? '密码已重设，账号已解锁' : '密码已设好，账号已解锁', `select app.set_staff_password($1,$2)`, [empId, pw])}>{a.has_password ? '重设密码' : '设密码'}</button>
          {a.pass_set_at && <span className="small muted">上次设：{dt(a.pass_set_at)}</span>}</FRow>
        <FRow label="额外岗位"><div className="permb-chips">{XROLES.map((r) => { const on = (a.extra_roles || []).includes(r); return (
          <button key={r} type="button" className={`pchip ${on ? 'on' : ''}`} aria-pressed={on} disabled={busy} onClick={() => run(on ? '已去掉这个岗位' : '已加上这个岗位', `select app.set_staff_roles($1,$2)`, [empId, on ? (a.extra_roles || []).filter((x) => x !== r) : [...(a.extra_roles || []), r]])}>{on ? '✓ ' : ''}{ROLE_LABELS[r] || r}</button>); })}</div>
          <Info>主岗位在上面档案的「系统岗位」里。这个人还要兼别的岗位，就在这里点亮（点一下变绿，再点取消）；登录后菜单和待办是几个岗位合起来的。</Info></FRow>
        <FRow label="状态">{a.locked
          ? <><span>锁着，登不进来</span><button type="button" className="btn sm" disabled={busy || !a.has_password || !active} title={!a.has_password ? '先设密码' : !active ? '已停用的员工不能解锁' : ''} onClick={() => run('已解锁，可以用工号 + 密码登录', `select app.set_staff_lock($1,false)`, [empId])}>解锁</button></>
          : <><span>已开通{a.last_login_at ? `，上次登录 ${dt(a.last_login_at)}` : ''}{a.must_change ? '，下次登录要先改密码' : ''}</span><button type="button" className="btn sm danger" disabled={busy} onClick={() => run('已锁上', `select app.set_staff_lock($1,true)`, [empId])}>锁上</button></>}</FRow>
      </div> : <div className="card-b small muted">{empNo ? '保存档案后这里会出现账号。' : '先在上面填工号并保存，这里会自动出现一个锁着的账号。'}</div>}
    </div>);
}

// ───────── 表 2 本月工资单 (Frank 11-07 15:35 重做) ─────────
// · 一个月一张单: 月份选年 + 月 → 草稿 (可改) → 「确认发放」(只中方) → 已确认发放 (锁定, 不再改)
// · 不要审批流 (制表 / 主管 / 财务 / 审批人): 罗兰起草和初审, 中方拍板
// · 社保公司承担: 不进实发, 公司成本 = 实发 + 社保; 不再提供开关
// · 列: 工号 / 员工 (全称 + 简称一格) / 部门 / 职位 / 实到工作日 / 合同底薪 / 预计基本工资 / 补贴 / 个人奖金 / 团队奖金 / 社保 / 扣款 / 实发 / 公司成本 / 备注
// · 删行: 选中行后工具栏「从本月去掉」, 不用每行小叉
const STATUS2 = { draft: ['草稿', 'amber'], approved: ['草稿（已初审）', 'amber'], paid: ['已确认发放', 'green'] };
function Payroll({ staff, opts }) {
  const { org, role, toast, refresh } = useApp();
  const [month, setMonth] = useState(today().slice(0, 7));
  const [dept, setDept] = useState('');
  const [history, setHistory] = useState(false);
  const [selRows, setSelRows] = useState([]);
  const [confirm, setConfirm] = useState(false);
  const [unconfirm, setUnconfirm] = useState(false);
  const [profile, setProfile] = useState(null);     // 点名字 → 完整档案
  const [attOf, setAttOf] = useState(null);         // 点打卡情况 → 该员工本月打卡明细
  const [loanAsk, setLoanAsk] = useState(null);     // 584：点「扣借款」那一格 → 填这个月从工资里扣多少
  const { data } = useData(async () => {
    const [months, head, lines, comm, rate, srate, llm, ano, loans] = await Promise.all([q(Q.payrollMonths, [org]), q(Q.payrollHeader, [org, month + '-01']), q(Q.payroll, [org, month + '-01']),
      q(`select employee_id, count(*) filter (where not voided)::int as ok_n, coalesce(sum(pieces) filter (where not voided), 0)::int as ok_pcs, count(*) filter (where voided)::int as void_n, coalesce(sum(pieces) filter (where voided), 0)::int as void_pcs
         from app.v_wh_commission where org_id = $1 and month = $2 group by employee_id`, [org, month]).catch(() => []),
      q(`select value from app.org_settings where org_id = $1 and key = 'wh_commission'`, [org]).catch(() => []),
      q(`select value from app.org_settings where org_id = $1 and key = 'sales_comm'`, [org]).catch(() => []),
      call(role, `select * from app.long_leave_month($1,$2)`, [org, month + '-01']).catch(() => []),
      call(role, `select employee_id, late, missing from app.attendance_anomalies($1,$2,($2::date + interval '1 month - 1 day')::date)`, [org, month + '-01']).catch(() => []),
      // 584：扣借款 —— 每人还欠多少借款、这个月工资里已经扣了多少（只有中方 / 财务读得到；别人这一列是空的）
      call(role, `select l.employee_id, sum(case when l.kind = 'lend' then l.amount else -l.amount end) as bal,
          coalesce(sum(l.amount) filter (where l.kind = 'repay_payroll' and l.payroll_month = date_trunc('month', $2::date)::date), 0) as ded
        from app.staff_loans l where l.org_id = $1 group by l.employee_id`, [org, month + '-01']).catch(() => [])]);
    // 仓库提成 (Frank 11-12): 正确出货每片 N XOF (设置里可调, 默认 5); 出错被记责任的那张单整单提成取消
    return { months, head: head[0] || null, lines, loans: Object.fromEntries((loans || []).map((x) => [x.employee_id, { bal: Number(x.bal || 0), ded: Number(x.ded || 0) }])), ll: Object.fromEntries((llm || []).map((x) => [x.employee_id, x])), ano: Object.fromEntries((ano || []).map((x) => [x.employee_id, x])), comm: Object.fromEntries(comm.map((c) => [c.employee_id, c])), rate: Number(rate[0]?.value?.per_piece ?? 5), srate: Number(srate[0]?.value?.per_piece ?? 17) };
  }, [org, month]);
  const byEmp = useMemo(() => Object.fromEntries(staff.map((e) => [e.id, e])), [staff]);
  // 11-27 自查: 本月草稿的「实到工作日」是建单那天的默认值 (满勤 25), 不点「按打卡重算」就一直是错的, 和灰字说的「按打卡自动算」对不上.
  // 打开本月草稿时自动按打卡算一次 (手改过的行不动, 同那个按钮); 每次打开页面只跑一次.
  const autoRan = useRef('');
  const headSt = data?.head?.status;
  useEffect(() => {
    if (!headSt || headSt === 'paid' || month !== today().slice(0, 7) || !hasAny(role, ['admin', 'country_manager']) || autoRan.current === month) return;
    autoRan.current = month;
    call(role, `select app.payroll_refresh_auto($1,$2)`, [org, month + '-01']).then(() => refresh()).catch(() => {});
  }, [headSt, month, org, role, refresh]);
  if (!data) return <div className="empty">加载中…</div>;
  const h = data.head; const draft = h && h.status !== 'paid'; const admin = role === 'admin';
  const run = async (msg, sql, p) => { try { await call(role, sql, p); toast(msg); refresh(); return true; } catch (e) { toast(friendlyError(e), 'err'); return false; } };
  const fixe = (l) => Math.round(Math.min(N(l.contract_salary), N(l.contract_salary) / (h?.days_base || 25) * N(l.days_worked)));
  const net = (l) => fixe(l) + N(l.allowance) + N(l.incentive) + N(l.prime_team) + N(l.wh_comm) + N(l.sales_comm) + N(l.kpi_pay) - N(l.deduction);
  const cost = (l) => net(l) + N(l.cnps);
  const kpiRecalc = async (force, quiet) => { try { const { rows } = await kpiPayRows(org, month); await call(role, `select app.payroll_kpi_pay($1,$2,$3,$4)`, [org, month + '-01', JSON.stringify(rows.map((r) => ({ employee_id: r.employee_id, amount: r.amount, note: r.note }))), !!force]); if (!quiet) { toast(`时效准确奖扣已重算：${rows.filter((r) => r.amount).length} 人有奖扣（手改过的没动）`); refresh(); } } catch (e) { toast(friendlyError(e), 'err'); } };
  const saveLine = async (emp, patch, meta) => { try { await call(role, `select app.payroll_set_line($1,$2,$3,$4)`, [org, month + '-01', emp, JSON.stringify(patch)]); if (!meta?.batch || meta.last) { toast(meta?.batch ? `已保存 ${meta.total} 格` : '已保存'); refresh(); } } catch (e) { toast(friendlyError(e), 'err'); } };
  const editNum = (k) => (l) => (draft ? { type: 'number', value: String(N(l[k])), onChange: (v, m) => saveLine(l.employee_id, { [k]: v.replace(/[^\d.]/g, '') || '0' }, m) } : null);
  const lines = data.lines.filter((l) => !dept || l.snap_dept === dept);
  const dev = (v, auto) => { if (auto == null) return null; const a = N(auto), x = N(v); if (a === 0 ? x === 0 : Math.abs(x - a) / a <= 0.1) return null; return a; };
  const withDev = (k, autoK, fmt) => (l) => { const a = dev(l[k], l[autoK]); return <span className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>{fmt(l[k])}{a != null && <Pill tone="red" title={`自动算出来是 ${fmt(a)}，手改偏差超过 10%`}>自动 {fmt(a)}</Pill>}</span>; };
  const emp = (l) => byEmp[l.employee_id] || {};
  const loanOf = (l) => data.loans?.[l.employee_id] || { bal: 0, ded: 0 };
  const verdict = (l) => {
    const x = data.ll?.[l.employee_id];
    if (x && x.paid_days > 0) return ['amber', `${x.kinds || '休假'} · 带薪 ${x.paid_days} 天`, `这个月在批准的长假里：带薪 ${x.paid_days} 个工作日已经算进「到岗」，底薪照发${x.unpaid_days ? `；另有不带薪 ${x.unpaid_days} 个工作日不算出勤` : ''}`];
    if (x && x.unpaid_days > 0) return ['amber', `${x.kinds || '休假'} · 不带薪 ${x.unpaid_days} 天`, `这个月在批准的长假里：${x.unpaid_days} 个工作日不算出勤、不发底薪，也不算打卡异常`];
    if (!emp(l).emp_no) return ['red', '没工号 · 打不了卡', '没有工号就没有登录账号，打不了卡，到岗天数算不出来；在员工档案里给他编工号'];
    if (l.days_auto != null && N(l.days_auto) === 0) return ['red', '到岗 0 天', '这个月到今天一次有效打卡都没有，也没有批准的长假'];
    const an = data.ano?.[l.employee_id];
    if (an && N(an.missing) >= 3) return ['red', `没打卡 ${an.missing} 天`, '这个月到今天，该上班的日子里有 3 天以上没打卡（请假、长假、申诉通过的不算）'];
    if (an && N(an.late) >= 3) return ['amber', `迟到 ${an.late} 次`, '这个月迟到 3 次以上（报备过的不算）'];
    return ['green', '正常', '有打卡，没打卡不到 3 天、迟到不到 3 次，没有长假'];
  };
  const cols = [
    { key: 'emp_no', label: '工号', w: 70, value: (l) => emp(l).emp_no || '', render: (l) => <span className="mono">{emp(l).emp_no || ''}</span> },
    { key: 'snap_name', label: '全称', w: 230, value: (l) => l.snap_name, render: (l) => <button type="button" className="linkbtn" style={{ fontWeight: 700 }} title="打开完整档案" onClick={(e) => { e.stopPropagation(); if (emp(l).id) setProfile(emp(l)); }}>{l.snap_name}</button> },
    // 判定（Frank 12-07）：一眼看出谁不是「正常上班」—— 红 = 有问题，黄 = 休假，绿 = 正常
    { key: 'verdict', label: '判定', w: 170, value: (l) => verdict(l)[1], render: (l) => { const [tone, text, tip] = verdict(l); return <Pill tone={tone} title={tip}>{text}</Pill>; } },
    { key: 'short_name', label: '简称', w: 100, value: (l) => l.short_name || '' },
    { key: 'snap_dept', label: '部门', w: 110, value: (l) => optLabel(opts.departments, l.snap_dept), ...optTag(opts.departments, (l) => l.snap_dept) },
    { key: 'snap_position', label: '职位', w: 120, value: (l) => optLabel(opts.positions, l.snap_position), ...optTag(opts.positions, (l) => l.snap_position) },
    { key: 'att', label: '打卡情况', w: 120, value: (l) => N(l.days_auto), render: (l) => <button type="button" className="linkbtn" title="看他这个月每天的打卡时间、地点、迟到、申诉" onClick={(e) => { e.stopPropagation(); setAttOf(l); }}>{l.days_auto == null ? '查看' : `到岗 ${N(l.days_auto)} 天 ›`}</button> },
    { key: 'days_worked', label: '实到工作日', w: 110, type: 'number', value: (l) => N(l.days_worked), edit: editNum('days_worked'), render: withDev('days_worked', 'days_auto', (v) => String(N(v))) },
    { key: 'contract_salary', label: '合同底薪', w: 110, type: 'money', value: (l) => N(l.contract_salary), edit: editNum('contract_salary'), render: (l) => money(l.contract_salary) },
    { key: 'base', label: '预计基本工资', w: 120, type: 'money', value: fixe, render: (l) => money(fixe(l)) },
    { key: 'allowance', label: '补贴', w: 90, type: 'money', value: (l) => N(l.allowance), edit: editNum('allowance'), render: (l) => money(l.allowance) },
    { key: 'incentive', label: '个人奖金', w: 120, type: 'money', value: (l) => N(l.incentive), edit: editNum('incentive'), render: withDev('incentive', 'incentive_auto', money) },
    // 277 (Frank 11-13): 仓库提成 = 自动算 (依据) + 可手改; 进实发和公司成本; 手改和自动差超过 10% 标出来. 明细看「时效与准确率」.
    { key: 'wh_comm', label: '仓库提成', w: 150, type: 'money', value: (l) => N(l.wh_comm),
      edit: (l) => (draft ? { type: 'number', value: String(N(l.wh_comm)), onChange: (v) => run('已保存', `select app.payroll_set_wh_comm($1,$2,$3,$4)`, [org, month + '-01', l.employee_id, Number(String(v).replace(/[^\d.]/g, '') || 0)]) } : null),
      render: (l) => { const c = data.comm[l.employee_id]; const a = dev(l.wh_comm, l.wh_comm_auto);
        return <span className="row" style={{ gap: 6, justifyContent: 'flex-end' }} title={c ? `自动算：正确出货 ${c.ok_n} 张单 ${c.ok_pcs} 片 × ${data.rate} XOF；出错取消 ${c.void_n} 张单 ${c.void_pcs} 片。自动数只是依据，核对「时效与准确率」后可以手改。` : '这个月没有他复检 / 找货的出库'}>
          {N(l.wh_comm) || l.wh_comm_auto != null ? money(l.wh_comm) : ''}{c && <span className="small muted">{c.ok_pcs} 片</span>}{a != null && <Pill tone="amber">自动 {money(a)}</Pill>}</span>; } },
    // 11-18 Frank: 销售提成每片 17 XOF, 整单付清才算; 自动带出 + 可手改 (同仓库提成). 明细看「时效与准确率 → 销售提成」.
    { key: 'sales_comm', label: '销售提成', w: 150, type: 'money', value: (l) => N(l.sales_comm),
      edit: (l) => (draft ? { type: 'number', value: String(N(l.sales_comm)), onChange: (v) => run('已保存', `select app.payroll_set_sales_comm($1,$2,$3,$4)`, [org, month + '-01', l.employee_id, Number(String(v).replace(/[^\d.]/g, '') || 0)]) } : null),
      render: (l) => { const a = dev(l.sales_comm, l.sales_comm_auto);
        return <span className="row" style={{ gap: 6, justifyContent: 'flex-end' }} title={`自动算：这个月整单付清的片数 × ${data.srate} XOF（按订单上的归属销售员；FOB 不算）。自动数只是依据，可以手改。`}>
          {N(l.sales_comm) || N(l.sales_comm_auto) ? money(l.sales_comm) : ''}{N(l.sales_comm_auto) > 0 && <span className="small muted">{Math.round(N(l.sales_comm_auto) / (data.srate || 1))} 片</span>}{a != null && <Pill tone="amber">自动 {money(a)}</Pill>}</span>; } },
    // 11-25 Frank: 时效 / 准确率联动工资 —— 可正可负, 自动带出 (算法 = 时效与准确率页) + 可手改; 依据挂在格子上
    { key: 'kpi_pay', label: '时效准确奖扣', w: 150, type: 'money', value: (l) => N(l.kpi_pay),
      edit: (l) => (draft ? { type: 'number', value: String(N(l.kpi_pay)), onChange: (v) => run('已保存', `select app.payroll_set_kpi_pay($1,$2,$3,$4)`, [org, month + '-01', l.employee_id, Number(String(v).replace(/[^\d.-]/g, '') || 0)]) } : null),
      render: (l) => { const a = dev(l.kpi_pay, l.kpi_pay_auto); const v = N(l.kpi_pay);
        return <span className="row" style={{ gap: 6, justifyContent: 'flex-end' }} title={l.kpi_note ? `自动算：${l.kpi_note}。规则在「规则参数 → 员工」里调；自动数只是依据，可以手改。` : '这个月没有算到他的时效 / 找货段'}>
          {v || l.kpi_pay_auto != null ? <b className={v < 0 ? 'red-t' : ''}>{v > 0 ? '+' : ''}{money(v)}</b> : ''}{a != null && <Pill tone="amber">自动 {money(a)}</Pill>}</span>; } },
    { key: 'prime_team', label: '团队奖金', w: 90, type: 'money', value: (l) => N(l.prime_team), edit: editNum('prime_team'), render: (l) => money(l.prime_team) },
    { key: 'cnps', label: '社保（公司交）', w: 110, type: 'money', value: (l) => N(l.cnps), edit: editNum('cnps'), render: (l) => money(l.cnps) },
    // 584（564 五补）：扣借款单独一列。扣的钱已经算在「扣款」里（实发少这么多），这一列只说明扣款里有多少是还借款；扣款不能改得比它小
    { key: 'loan_ded', label: '扣借款', w: 130, type: 'money', value: (l) => loanOf(l).ded,
      render: (l) => { const x = loanOf(l); if (!x.bal && !x.ded) return '';
        return <span className="row" style={{ gap: 6, justifyContent: 'flex-end', flexWrap: 'nowrap' }}>{x.ded > 0 && <b>{money(x.ded)}</b>}
          {x.bal > 0 ? (admin && draft ? <button type="button" className="linkbtn small" title={`他还欠借款 ${money(x.bal)}，点这里从这个月工资里扣`} onClick={(e) => { e.stopPropagation(); setLoanAsk({ l, amount: '' }); }}>还欠 {money(x.bal)} · 扣</button> : <span className="muted small">还欠 {money(x.bal)}</span>) : <Pill tone="green">还清</Pill>}</span>; } },
    { key: 'deduction', label: '扣款', w: 90, type: 'money', value: (l) => N(l.deduction),
      edit: (l) => (draft ? { type: 'number', value: String(N(l.deduction)), onChange: (v, m) => { const n = v.replace(/[^\d.]/g, '') || '0'; const d = loanOf(l).ded;
        if (N(n) < d) { toast(`扣款里有 ${money(d)} 是这个月扣的借款，不能改得比它小`, 'err'); refresh(); return; } saveLine(l.employee_id, { deduction: n }, m); } } : null),
      render: (l) => { const d = loanOf(l).ded; return <span title={d > 0 ? `其中 ${money(d)} 是扣借款` : undefined}>{money(l.deduction)}{d > 0 && <span className="muted small"> 含借款</span>}</span>; } },
    { key: 'net', label: '实发工资', w: 120, type: 'money', value: net, render: (l) => <b>{money(net(l))}</b> },
    { key: 'cost', label: '公司成本', w: 110, type: 'money', value: cost, render: (l) => money(cost(l)) },
    { key: 'note', label: '备注', w: 160, value: (l) => l.note || '', edit: (l) => (draft ? { type: 'text', value: l.note || '', onChange: (v, m) => saveLine(l.employee_id, { note: v }, m) } : null) },
  ];
  const exportXlsx = async () => {
    try {
      const { payrollWorkbook, payrollFileName } = await import('../lib/payrollXlsx.js');
      const ls = lines.map((l) => ({ ...l, base: fixe(l), net: net(l) }));
      const blob = await payrollWorkbook({ month, header: { ...h, cnps_in_net: false, dept_label: dept || h.dept_label }, lines: ls });
      const r = await saveFile(payrollFileName(month, dept), blob);
      if (r === 'saved') { toast('Excel 已导出'); call(role, `select app.log_export($1,$2,$3)`, [org, 'payroll', JSON.stringify({ month, rows: ls.length })]).catch(() => {}); } else toast('已取消下载');
    } catch (e) { toast(e.message || '导出失败', 'err'); }
  };
  const tot = (f) => lines.reduce((a, l) => a + f(l), 0);
  const dropSel = async () => {
    const ids = [...new Set(selRows.map((l) => l.employee_id))]; if (!ids.length) return;
    try { for (const id of ids) await call(role, `select app.payroll_drop_line($1,$2,$3)`, [org, month + '-01', id]); setSelRows([]); refresh();
      toast(`已从本月去掉 ${ids.length} 人（误删点「加入新员工」会加回来）`); } catch (e) { toast(friendlyError(e), 'err'); }
  };
  const isCur = month === today().slice(0, 7);
  const label = `${month.slice(0, 4)} 年 ${Number(month.slice(5, 7))} 月`;
  return (
    <div className="stack" style={{ padding: 12, gap: 10 }}>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <MonthPicker value={month} onChange={(v) => { setMonth(v); setHistory(false); }} label="工资月份" />
        {h && <Pill tone={STATUS2[h.status][1]}>{STATUS2[h.status][0]}</Pill>}
        {h?.paid_on && <span className="small muted">确认发放：{h.paid_on}</span>}
        {h?.status === 'paid' && admin && <button type="button" className="btn sm ghost" onClick={() => setUnconfirm(true)} title="误点了确认发放？撤回要写原因，会留记录">撤回确认</button>}
        <span className="grow" />
        <button type="button" className={`btn sm ${history ? 'primary' : ''}`} onClick={() => setHistory(!history)}>历史工资发放记录{data.months.length ? ` · ${data.months.length} 个月` : ''}</button>
      </div>
      {history && (
        <div className="card">
          <Grid id="payroll-history" columns={[
            { key: 'month', label: '月份', w: 110, render: (m) => <b>{ym(m.month)}</b> },
            { key: 'status', label: '状态', w: 130, value: (m) => STATUS2[m.status][0], render: (m) => <Pill tone={STATUS2[m.status][1]}>{STATUS2[m.status][0]}</Pill> },
            { key: 'n', label: '人数', w: 80, type: 'number', value: (m) => Number(m.n) },
            { key: 'net', label: '实发合计', w: 140, type: 'money', value: (m) => Number(m.net), render: (m) => <b>{money(m.net)}</b> },
            { key: 'paid_on', label: '确认发放日期', w: 130, value: (m) => m.paid_on || '' },
          ]} rows={data.months} rowKey={(m) => m.month} onRowClick={(m) => { setMonth(ym(m.month)); setHistory(false); }} empty="还没有工资记录"
            tools={<span className="hint hi">已确认发放的月份锁定，只能看和导出；点一行打开。</span>} />
        </div>
      )}
      {!h ? (
        <div className="card card-b row" style={{ gap: 10 }}>{label}还没有工资单。<span className="grow" />
          {(admin || role === 'country_manager' || role === 'sales_manager') && <button type="button" className="btn primary" onClick={async () => { if (await run(`${label}工资单已建好，在职员工都加进来了，提成已按记录带出`, `select app.payroll_open($1,$2)`, [org, month + '-01'])) { try { await call(role, `select app.payroll_wh_comm($1,$2)`, [org, month + '-01']); await call(role, `select app.payroll_sales_comm($1,$2)`, [org, month + '-01']); await kpiRecalc(false, true); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } } }}>建 {label}工资单</button>}</div>
      ) : (
        <>
          {h.reopen_count > 0 && h.status !== 'paid' && <div className="banner warn">⚠ 这个月之前已经「确认发放」过 {h.reopen_count} 次（最近一次 {dDate(h.last_confirmed_at)}，撤回原因：{h.last_reopen_reason}）。再次确认前先核实钱有没有付出去，别发两次。</div>}
          <div className="card card-b row" style={{ gap: 24, flexWrap: 'wrap' }}>
            <div><div className="small muted">人数</div><div style={{ fontSize: 20, fontWeight: 700 }}>{lines.length}</div></div>
            <div><div className="small muted">实发合计</div><div style={{ fontSize: 20, fontWeight: 700 }}>{money(tot(net))}</div></div>
            <div><div className="small muted">社保（公司交保险局）</div><div style={{ fontSize: 20, fontWeight: 700 }}>{money(tot((l) => N(l.cnps)))}</div></div>
            <div><div className="small muted">公司成本</div><div style={{ fontSize: 20, fontWeight: 700 }}>{money(tot(cost))}</div></div>
            <div><div className="small muted">当月工作日（周一至周六）</div><div style={{ fontSize: 20, fontWeight: 700 }}>{h.days_base}</div></div>
            <span className="grow" />
            <div className="small muted" style={{ maxWidth: 420 }}>基本工资 = 月薪 ÷ {h.days_base} × 实到工作日；实到工作日按打卡自动算{isCur ? '（本月还没结束，是到今天为止的）' : ''}，可手改，偏差超 10% 标红。社保公司承担，不进实发。</div>
          </div>
          <Grid id="payroll3" pin="short_name" mFirst={["net", "verdict"]} table="payroll" columns={cols} rows={lines} rowKey={(l) => l.employee_id} empty="这个月没有人" onSelChange={(rs) => setSelRows(rs)}
            foot={(rs) => ({ snap_name: `${rs.length} 人`, base: money(tot(fixe)), net: money(tot(net)), cnps: money(tot((l) => N(l.cnps))), cost: money(tot(cost)), loan_ded: tot((l) => loanOf(l).ded) ? money(tot((l) => loanOf(l).ded)) : '' })}
            tools={<>
              <select className="in" style={{ maxWidth: 160 }} value={dept} onChange={(e) => setDept(e.target.value)}><option value="">全部部门</option>{opts.departments.map((d) => <option key={d.v} value={d.v}>{d.l}</option>)}</select>
              {draft && selRows.length > 0 && <button type="button" className="btn sm" onClick={dropSel}>从本月去掉 {new Set(selRows.map((l) => l.employee_id)).size} 人</button>}
              {draft && <button type="button" className="btn sm" title={`按这个月的出库记录重算仓库提成（正确出货每片 ${data.rate} XOF，出错的单取消）；手改过的不覆盖`} onClick={() => run('仓库提成已按出库记录重算（手改过的没动）', `select app.payroll_wh_comm($1,$2)`, [org, month + '-01'])}>重算仓库提成</button>}
              {draft && <button type="button" className="btn sm" title="按「时效与准确率」同一套算法重算这个月每人的时效 / 找货准确奖扣（规则参数里调线和金额）；手改过的不覆盖" onClick={() => kpiRecalc(false)}>重算时效准确奖扣</button>}
              {draft && <button type="button" className="btn sm" title={`按这个月付清的订单重算销售提成（每片 ${data.srate} XOF，整单付清才算）；手改过的不覆盖`} onClick={() => run('销售提成已按付清的订单重算（手改过的没动）', `select app.payroll_sales_comm($1,$2)`, [org, month + '-01'])}>重算销售提成</button>}
              {draft && <button type="button" className="btn sm" onClick={() => run('已把新入职的人加进来（已有的行不动）', `select app.payroll_open($1,$2)`, [org, month + '-01'])}>加入新员工</button>}
              {draft && (selRows.length > 0
                ? <button type="button" className="btn sm" title="只重算选中的人，按打卡天数覆盖" onClick={() => run(`已按打卡重算选中的 ${new Set(selRows.map((l) => l.employee_id)).size} 人`, `select app.payroll_refresh_auto($1,$2,$3)`, [org, month + '-01', [...new Set(selRows.map((l) => l.employee_id))]])}>按打卡重算（选中 {new Set(selRows.map((l) => l.employee_id)).size} 人）</button>
                : <button type="button" className="btn sm" title="全表按打卡重算；手改过的行不覆盖。想只算某几个人：先点行号选中他们" onClick={() => run('已按打卡重算（手改过的不动）', `select app.payroll_refresh_auto($1,$2)`, [org, month + '-01'])}>按打卡重算（全部）</button>)}
              <button type="button" className="btn sm" onClick={exportXlsx}>⇩ 导出 Excel</button>
              {draft && admin && <button type="button" className="btn sm primary" onClick={() => setConfirm(true)}>✓ 确认发放</button>}
              {draft && !admin && <span className="hint">改好后由中方点「确认发放」</span>}</>} />
        </>)}
      {confirm && h && <PayConfirm h={h} label={label} month={month} n={lines.length} cnps={money(tot((l) => N(l.cnps)))} onClose={() => setConfirm(false)}
        onGo={async (ack2, pays) => { if (await run(`${label}工资已确认发放，流水已出，记录锁定`, `select app.payroll_confirm2($1,$2,null,$3,$4)`, [org, month + '-01', ack2, JSON.stringify(pays)])) { setConfirm(false); exportXlsx(); } }} />}
      {profile && <EmpModal e={profile} opts={opts} onClose={() => setProfile(null)} />}
      {loanAsk && (() => { const x = loanOf(loanAsk.l); const amt = N(loanAsk.amount); const name = loanAsk.l.short_name || loanAsk.l.snap_name; const bad = !(amt > 0) ? '填金额' : amt > x.bal ? `他只欠 ${money(x.bal)}` : amt > net(loanAsk.l) ? `比他这个月实发（${money(net(loanAsk.l))}）还多` : '';
        return (
          <Modal title={`${month} 工资里扣 ${name} 的借款`} risk="yellow" onClose={() => setLoanAsk(null)}
            footer={<><span className="grow" /><button type="button" className="btn" onClick={() => setLoanAsk(null)}>不扣</button>
              <button type="button" className="btn primary" disabled={!!bad} title={bad} onClick={async () => { if (await run(`已从 ${name} 的工资里扣 ${money(amt)}`, `select app.repay_staff_payroll($1,$2,$3,$4,$5)`, [org, month + '-01', loanAsk.l.employee_id, amt, null])) setLoanAsk(null); }}>确认扣 {amt > 0 ? money(amt) : ''}</button></>}>
            <div className="stack">
              <div className="small">他现在欠公司借款 <b>{money(x.bal)}</b>{x.ded > 0 && <>，这个月已经扣过 <b>{money(x.ded)}</b></>}。这个月实发 <b>{money(net(loanAsk.l))}</b>。</div>
              <FRow label="这次扣多少" req><input className="in" inputMode="numeric" autoFocus value={loanAsk.amount} placeholder={`最多 ${money(Math.min(x.bal, Math.max(0, net(loanAsk.l))))}`} onChange={(e) => setLoanAsk({ ...loanAsk, amount: e.target.value.replace(/[^\d]/g, '') })} /></FRow>
              {amt > 0 && !bad && <div className="small" style={{ background: '#fffaf0', border: '1px solid #f0d9a8', borderRadius: 8, padding: '8px 10px' }}>确认后：实发 {money(net(loanAsk.l))} → <b>{money(net(loanAsk.l) - amt)}</b>；他欠的借款 {money(x.bal)} → <b>{money(x.bal - amt)}</b>；公司账户不另记流水（少发的工资就是还的钱）。<b>撤不回</b>，扣错了只能在「资金账户 → 往来」再借给他一笔冲掉。</div>}
              {bad && amt > 0 && <div className="small red-t">{bad}</div>}
            </div>
          </Modal>); })()}
      {attOf && <AttendanceDrawer line={attOf} month={month} draft={draft} onClose={() => setAttOf(null)} onApply={async () => { if (await run(`已按打卡更新 ${attOf.short_name || attOf.snap_name} 的实到工作日`, `select app.payroll_refresh_auto($1,$2,$3)`, [org, month + '-01', [attOf.employee_id]])) setAttOf(null); }} />}
      {unconfirm && h && <UnconfirmModal label={label} onClose={() => setUnconfirm(false)} onGo={(reason) => run(`${label}已撤回确认，可以再改；记录里留了原因`, `select app.payroll_unconfirm($1,$2,$3)`, [org, month + '-01', reason]).then((ok) => ok && setUnconfirm(false))} />}
    </div>
  );
}

// 0177：确认发放 = 同时写工资流水（从哪个账户付的，加起来必须等于实发）
function PayConfirm({ h, label, month, n, cnps, onClose, onGo }) {
  const p = usePayFrom(month); const [ack, setAck] = useState(false); const [busy, setBusy] = useState(false); const again = h.reopen_count > 0;
  return (
    <Modal title={`确认发放 ${label}工资`} onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>再看看</button>
        <button type="button" className="btn primary" disabled={busy || !!p.miss || (again && !ack)} title={p.miss || (again && !ack ? '勾上「没有重复付款」' : '')} onClick={async () => { setBusy(true); await onGo(ack, p.pays); setBusy(false); }}>确认发放并导出 Excel</button></>}>
      <div className="stack">
        <div className="row" style={{ gap: 24, flexWrap: 'wrap' }}>
          <div><div className="small muted">人数</div><b style={{ fontSize: 18 }}>{n}</b></div>
          <div><div className="small muted">实发合计（全公司）</div><b style={{ fontSize: 18 }}>{money(p.net)}</b></div>
          <div><div className="small muted">社保（交保险局）</div><b style={{ fontSize: 18 }}>{cnps}</b></div>
        </div>
        <PayFrom p={p} />
        {again && <label className="banner warn row" style={{ gap: 8, cursor: 'pointer' }}><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />这个月之前确认过 {h.reopen_count} 次（{dDate(h.last_confirmed_at)}）。我已核实上次没有付款 / 这次不会重复付款。</label>}
        <div className="banner info small">确认后这个月锁定，流水同时出。误点可以「撤回确认」：要写原因，这几笔流水一起作废。</div>
      </div>
    </Modal>);
}

// 某员工某月的打卡情况 (Frank 11-07 16:49): 每天的时间 / 地点 / 迟到、申诉, 顶上汇总, 一键用打卡天数更新工资
function AttendanceDrawer({ line, month, draft, onClose, onApply }) {
  const { org } = useApp();
  const { data } = useData(async () => {
    const [rows, aps, [st]] = await Promise.all([q(Q.attendanceOfEmp, [org, line.employee_id, month + '-01']), q(Q.appealsOfEmp, [org, line.employee_id, month + '-01']), q(Q.attendanceRules, [org])]);
    return { rows, aps, st };
  }, [org, line.employee_id, month]);
  if (!data) return <Drawer title="打卡情况" onClose={onClose}><div className="empty">加载中…</div></Drawer>;
  const lateAbsent = data.st?.late_absent_min ?? 120; const start = data.st?.start_time?.slice(0, 5) || '08:30';
  const byDay = {};
  for (const r of data.rows) { const d = byDay[r.day] || (byDay[r.day] = { day: r.day, ins: [], outs: [] }); (r.kind === 'in' ? d.ins : d.outs).push(r); }
  const approved = new Set(data.aps.filter((a) => a.status === 'approved').map((a) => a.day));
  const tooLate = (hm) => { const [h1, m1] = start.split(':').map(Number); const [h2, m2] = hm.split(':').map(Number); return (h2 * 60 + m2) - (h1 * 60 + m1) > lateAbsent; };
  // 本月周一到周六, 到今天 (或月底) 为止
  const y = Number(month.slice(0, 4)), mo = Number(month.slice(5, 7)) - 1; const last = new Date(y, mo + 1, 0); const until = new Date() < last ? new Date() : last;
  const days = []; for (let d = new Date(y, mo, 1); d <= until; d.setDate(d.getDate() + 1)) if (d.getDay() !== 0) days.push(ymd(d));
  const rowsOut = days.map((day) => {
    const d = byDay[day]; const first = d?.ins[0]; const lastOut = d?.outs[d.outs.length - 1];
    const status = approved.has(day) ? '申诉补回' : !first ? '缺勤' : tooLate(first.hm) ? '迟到太久（算旷工）' : first.late ? '迟到' : '到岗';
    return { day, inHm: first?.hm || '', outHm: lastOut?.hm || '', site: first?.site_name || '', named: first?.site_named, lat: first?.lat, lng: first?.lng, status, counted: status === '到岗' || status === '迟到' || status === '申诉补回' };
  });
  const n = (f) => rowsOut.filter(f).length;
  const sum = { counted: n((r) => r.counted), late: n((r) => r.status === '迟到'), absent: n((r) => r.status === '缺勤' || r.status.startsWith('迟到太久')), appeal: n((r) => r.status === '申诉补回') };
  const cols = [
    { key: 'day', label: '日期', w: 100, render: (r) => <b>{r.day.slice(5)}</b> },
    { key: 'inHm', label: '上班打卡', w: 90 }, { key: 'outHm', label: '下班打卡', w: 90 },
    { key: 'site', label: '地点', w: 160, render: (r) => <span className="row" style={{ gap: 4 }}>{r.site || (r.inHm ? '—' : '')}{r.named === false && <Pill tone="amber">待起名</Pill>}{r.lat != null && <a href={`https://www.google.com/maps?q=${Number(r.lat).toFixed(6)},${Number(r.lng).toFixed(6)}`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>地图 ↗</a>}</span> },
    { key: 'status', label: '当天', w: 150, render: (r) => <Pill tone={r.status === '到岗' ? 'green' : r.status === '申诉补回' ? 'blue' : r.status === '迟到' ? 'amber' : 'red'}>{r.status}</Pill> },
  ];
  return (
    <Drawer title={`${line.snap_name} · ${month.slice(0, 4)} 年 ${Number(month.slice(5, 7))} 月打卡`} onClose={onClose}
      actions={draft && <button type="button" className="btn primary" onClick={onApply} title="把工资单里他的实到工作日改成打卡算出来的天数">用打卡天数更新工资（{sum.counted} 天）</button>}>
      <div className="stack" style={{ gap: 12 }}>
        <AttCalendar employeeId={line.employee_id} month={month} compact />
        <div className="row" style={{ gap: 20, flexWrap: 'wrap' }}>
          <div><div className="small muted">到岗</div><b style={{ fontSize: 20 }}>{sum.counted}</b> <span className="small muted">天</span></div>
          <div><div className="small muted">其中迟到</div><b style={{ fontSize: 20 }}>{sum.late}</b></div>
          <div><div className="small muted">缺勤 / 旷工</div><b style={{ fontSize: 20 }}>{sum.absent}</b></div>
          <div><div className="small muted">申诉补回</div><b style={{ fontSize: 20 }}>{sum.appeal}</b></div>
          <div><div className="small muted">工资单上现在</div><b style={{ fontSize: 20 }}>{N(line.days_worked)}</b> <span className="small muted">天</span></div>
        </div>
        <div className="small muted">按周一至周六算到{until.toISOString().slice(0, 10) === ymd(last) ? '月底' : '今天'}；上班时间 {start}，迟到超过 {lateAbsent} 分钟按旷工。</div>
        <Grid id="att-emp" columns={cols} rows={rowsOut} rowKey={(r) => r.day} noTools empty="这个月没有打卡" />
        <div><b>请假</b><div className="small muted">请假记录功能还没做（待改 132）；做了以后请假天自动算进出勤。</div></div>
        {data.aps.length > 0 && <div><b>申诉</b>{data.aps.map((a) => <div key={a.day} className="small">{a.day.slice(5)} · {a.reason} · <Pill tone={{ pending: 'amber', approved: 'green', rejected: 'red' }[a.status]}>{{ pending: '待处理', approved: '已批准', rejected: '不通过' }[a.status]}</Pill>{a.decision_note ? ` · ${a.decision_note}` : ''}</div>)}</div>}
      </div>
    </Drawer>
  );
}

function UnconfirmModal({ label, onClose, onGo }) {
  const [reason, setReason] = useState('');
  return (
    <Modal title={`撤回 ${label}的确认发放`} risk="red" onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={reason.trim().length < 2} onClick={() => onGo(reason.trim())}>撤回确认</button></>}>
      <div className="stack">
        <div className="banner warn small">撤回只是让这个月回到可改状态，<b>钱有没有付出去系统不知道</b>。撤回会留记录，再次确认时会提醒你核实，避免发两次。</div>
        <div className="field req"><label>为什么撤回</label><input className="in" autoFocus value={reason} placeholder="例：误点 / 有人天数算错要改" onChange={(e) => setReason(e.target.value)} /></div>
      </div>
    </Modal>
  );
}

