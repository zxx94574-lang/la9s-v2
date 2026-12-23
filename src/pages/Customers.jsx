// 客户档案 (Frank 2026-10-29): 一个客户一张档案 —— 正式 / 潜客 / 回收 都在这里.
// 欠款上限和账期只预警不拦截 (THOMAS 这类有协议的大客户照常出货); 档位、正式编码、上限、账期只中方改.
import ScopeChip from '../components/ScopeChip.jsx';
import { RuleGear } from '../components/Rules.jsx';
import OptionBoard from '../components/OptionBoard.jsx';
import { TaskModal, CustomerTasks } from '../components/Tasks.jsx';
import { ContactsCard } from '../components/Contacts.jsx';
import { OptChoice } from '../components/Opts.jsx';
import { sumMargin, MarginPill, MarginKpis, useMarginRules } from '../components/Margin.jsx';
import { normPhone, fmtPhone } from '../lib/phone.js';
import { ConfirmEdit, HistoryBlock } from '../components/ProductDrawer.jsx';
import React, { useEffect, useMemo, useState } from 'react';
import { ordersJump } from '../lib/dirWork.js';
import { useShare, SHARE_RANGES, shareRange, ShareNote } from '../components/SalesStats.jsx';
import { q, call } from '../db/client.js';
import * as Q from '../db/queries.js';
import { TierPill, tierOpt, useApp, useData, Pill, Modal, Drawer, Thumb, MonthPicker , PhoneInput, phoneValid, Info, Choice, MoneyIn, Assumed, ConfirmBtn } from '../components/ui.jsx';
import Grid from '../components/Grid.jsx';
import { TabOrderGear, useTabOrder } from '../components/TabOrder.jsx';
import { CallModal, ProspectModal, ResultPill, KIND } from '../components/Crm.jsx';
import { AccountPanel, ACC } from '../components/Account.jsx';
import { can, seesPrice, TIERS, STATUS, hasAny } from '../lib/domain.js';
import { DealLink, EmpLink } from '../components/Archives.jsx';
import { money, qty, dDate, dt, today, friendlyError } from '../lib/format.js';
import { SUPPLY, customerOptions, optLabel, selOpts, zonesOf, marketsOf } from '../lib/customerOptions.js';
import { optTag } from '../lib/tableOptions.js';

// 页签 (Frank 11-08): 全部 / 本地备货客户 / FOB / 潜客回收 / 欠款预警 / 今天跟进 / 按销售员 (+ 中方的「选项设置」)
// 12-03 Frank：回收客户并进来 —— 「潜客」「回收」分开两个页签；「待认领」= 离职员工名下的客户（还没分给别人）
// 12-03 17:24 Frank 定顺序：全部 / 本地备货客户（原来那 100 多个，不含回收）/ FOB / 回收客户（已成交）/ 待认领 / 潜客；后面几个照留；中方 ⚙ 可拖顺序（全公司一样）
const TABS = [['all', '全部'], ['local', '本地备货客户'], ['fob', 'FOB'], ['recycle', '回收客户'], ['unclaimed', '待认领'], ['prospect', '潜客'], ['warn', '欠款预警'], ['follow', '今天跟进'], ['byowner', '按销售员'], ['opts', '选项设置']];
// 是否成交：买过备件（正式客户 / 有订单）或者回收那边成交过
export const dealt = (c) => c.status === 'active' || c.has_deal || Number(c.recycle_orders || 0) > 0;

// 547 (Frank 11-30): 没设账期也没设上限 = 现金客户, 当天结清; 过夜没结清 → 红, 不再出货
export const isCashCust = (c) => Number(c.credit_days || 0) === 0 && c.credit_limit == null;
export function creditWarn(c) {
  const w = [];
  if (isCashCust(c) && Number(c.oldest_days || 0) >= 1) { w.push(`现金客户过夜没结清（最老 ${c.oldest_days} 天）· 停发货`); return w; }
  if (c.over_limit) w.push(`超上限 ${money(c.balance - c.credit_limit)}`);
  if (c.over_days) w.push(`最老一笔 ${c.oldest_days} 天未付（账期 ${c.credit_days} 天）`);
  return w;
}

export default function Customers() {
  const { org, role, toast, refresh } = useApp();
  const tabs = useTabOrder('customers', TABS);
  const [tabSel, setTab] = useState(null);
  // 「选项设置」的入口在最上面那排（HubTabs），这里听它切过来 / 切回去
  useEffect(() => { const f = (e) => { if (e.detail?.page !== 'customers') return; setTab((t) => (e.detail.on ? 'opts' : t === 'opts' ? null : t)); }; window.addEventListener('la9s:hubopt', f); return () => window.removeEventListener('la9s:hubopt', f); }, []);
  const tab = tabSel || tabs[0][0];   // 没点过 = 排第一的页签
  const [open, setOpen] = useState(null);
  const [newP, setNewP] = useState(false);
  const [shareK, setShareK] = useState('month'); const [sf, st] = shareRange(shareK); const share = useShare(sf, st);   // 383 订单占比
  const { data } = useData(async () => {
    const [rows, accs, emps, [optRow]] = await Promise.all([q(Q.customerProfiles, [org]), role === 'admin' ? q(Q.customerAccounts, [org]) : [], q(Q.employees, [org]),
      q(`select value from app.org_settings where org_id = $1 and key = 'customer_options'`, [org])]);
    const by = Object.fromEntries(accs.map((a) => [a.customer_id, a]));
    return { rows: rows.map((c) => ({ ...c, acc: by[c.id] || null })), emps, opts: customerOptions(optRow?.value) };
  }, [org, role]);
  // 格子里直接改 (Frank 11-07): 中方 / 主管改名称、负责人、电话、城市、地址、归属; 档位只中方
  const canEdit = hasAny(role, ['admin', 'manager', 'sales_manager']);
  const saveCell = async (c, k, v, meta) => { try { await call(role, `select app.edit_customer_info($1,$2)`, [c.id, JSON.stringify({ [k]: v })]); if (!meta?.batch || meta.last) { toast(meta?.batch ? `已保存 ${meta.total} 格` : '已保存'); refresh(); } } catch (e) { toast(friendlyError(e), 'err'); } };
  // 账期 / 欠款上限在格子里改：只中方；另一个值、协议、归属照原样带回去（set_customer_terms 是整组写）
  const saveTerms = async (c, ch, meta) => {
    const num = (x) => { const t = String(x ?? '').replace(/[,\s]/g, ''); if (t === '') return null; const n = Number(t); return Number.isFinite(n) && n >= 0 ? Math.round(n) : NaN; };
    const days = 'days' in ch ? num(ch.days) : (c.credit_days ?? null); const limit = 'limit' in ch ? num(ch.limit) : (c.credit_limit != null ? Number(c.credit_limit) : null);
    if (Number.isNaN(days) || Number.isNaN(limit)) return toast('只能填数字', 'err');
    try { await call(role, `select app.set_customer_terms($1,$2,$3,$4,$5)`, [c.id, limit, days === 0 ? null : days, !!c.has_agreement, c.owner_employee_id || null]);
      if (!meta?.batch || meta.last) { toast(meta?.batch ? `已保存 ${meta.total} 格` : `${c.name}：${days ? `账期 ${days} 天` : '没设账期'} · ${limit != null ? `上限 ${money(limit)}` : '没设上限'}${!days && limit == null ? '（现金客户）' : ''}`); refresh(); } }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  const txt = (k) => (c) => (canEdit ? { type: 'text', value: c[k] || '', onChange: (v, m) => saveCell(c, k, v, m) } : null);
  // 单选列: 选项来自「选项设置」; 现值不在列表里也保留显示
  const sel = (k, list) => (c) => (canEdit ? { type: 'select', value: c[k] || '', options: selOpts(list, c[k]), onChange: (v, m) => saveCell(c, k, v, m) } : null);
  const td = today();
  const match = useMemo(() => ({
    all: () => true,
    local: (c) => c.status === 'active' && c.supply !== 'fob' && c.source !== 'recycle',
    fob: (c) => c.supply === 'fob',
    prospect: (c) => c.status === 'prospect',
    recycle: (c) => c.status === 'active' && (c.kind !== 'spare' || c.source === 'recycle'),
    unclaimed: (c) => !c.owner_employee_id && !!c.former_owner,
    opts: () => true,
    warn: (c) => c.over_limit || c.over_days,
    follow: (c) => c.next_follow && dDate(c.next_follow) <= td,
    byowner: () => true,
  }), [td]);
  if (!data) return <div className="empty">加载中…</div>;
  const rows = data.rows.filter(match[tab]);
  const price = seesPrice(role);
  const O = data.opts;
  const kdMark = async (c, yes) => { try { await call(role, `select app.customer_kd_mark($1,$2)`, [c.id, yes]); toast(yes ? `${c.code} ${c.name}：金蝶已录` : `${c.code} ${c.name}：改回金蝶没录`); refresh(); } catch (err) { toast(friendlyError(err), 'err'); } };
  const cols = [
    { key: 'code', label: '编码', w: 90, value: (c) => c.code || c.temp_code, render: (c) => <span className="mono">{c.code || <span className="muted">{c.temp_code}</span>}{!c.code && c.old_code && <span className="muted small" title="这个编码已经放出来给新客户用了"> 原 {c.old_code}</span>}</span> },
    // 12-17 Frank：这个编码金蝶里建了没有。系统新发的号默认「没录」，在金蝶建好同号客户后中方 / 财务点一下确认
    ...(hasAny(role, ['admin', 'finance']) ? [{ key: 'kd_in', label: '金蝶', w: 96, value: (c) => (!c.code ? '' : c.kd_in_at ? '已录' : '没录'),
      render: (c) => (!c.code ? <span className="muted">—</span> : c.kd_in_at
        ? <ConfirmBtn className="pill green kd-in" title={`${c.code} ${c.name}：改回「金蝶没录」？`} body="只有点错了才改回去。改回后录金蝶页会再提醒这位客户。" okText="改回没录" onOk={() => kdMark(c, false)}>已录</ConfirmBtn>
        : <ConfirmBtn className="pill red kd-in" title={`${c.code} ${c.name}：金蝶里建好了？`} body={`确认前先在金蝶「客户」里建好编码 ${c.code} 的客户（名字照系统的）。确认后录金蝶页不再提醒。`} okText="金蝶已建好" onOk={() => kdMark(c, true)}>没录 · 点确认</ConfirmBtn>) }] : []),
    { key: 'name', label: '客户', w: 180, value: (c) => c.name, edit: txt('name'), render: (c) => <b>{c.name}</b> },
    { key: 'supply', label: '供货方式', w: 90, value: (c) => SUPPLY[c.supply] || SUPPLY.local,
      edit: (c) => (canEdit ? { type: 'select', value: c.supply || 'local', options: Object.entries(SUPPLY), onChange: (v, m) => saveCell(c, 'supply', v, m) } : null),
      render: (c) => (c.supply === 'fob' ? <Pill tone="blue">FOB</Pill> : SUPPLY.local) },
    { key: 'city', label: '城市', w: 100, value: (c) => optLabel(O.cities, c.city), ...optTag(O.cities, (c) => c.city), edit: sel('city', O.cities) },
    { key: 'zone', label: '区', w: 100, value: (c) => optLabel(O.zones, c.zone), ...optTag(O.zones, (c) => c.zone),
      edit: (c) => (canEdit ? { type: 'select', value: c.zone || '', options: selOpts(zonesOf(O, c.city), c.zone), onChange: (v, m) => saveCell(c, 'zone', v, m) } : null) },
    { key: 'market', label: '市场', w: 120, value: (c) => optLabel(O.markets, c.market), ...optTag(O.markets, (c) => c.market),
      edit: (c) => (canEdit ? { type: 'select', value: c.market || '', options: selOpts(marketsOf(O, c.zone, c.city), c.market), onChange: (v, m) => saveCell(c, 'market', v, m) } : null) },
    { key: 'shop_type', label: '店铺类型', w: 100, value: (c) => optLabel(O.shop_types, c.shop_type), ...optTag(O.shop_types, (c) => c.shop_type), edit: sel('shop_type', O.shop_types) },
    { key: 'follow_status', label: '跟进状态', w: 100, value: (c) => optLabel(O.follow_statuses, c.follow_status), ...optTag(O.follow_statuses, (c) => c.follow_status), edit: sel('follow_status', O.follow_statuses) },
    { key: 'contact_name', label: '收货人', w: 110, value: (c) => c.contact_name || '', edit: txt('contact_name') },
    { key: 'phone', label: '电话', w: 150, value: (c) => c.phone || '', render: (c) => (c.phone && !normPhone(c.phone).valid ? <span title="位数不对，出库时会卡住，点一下改">{fmtPhone(c.phone)} <span className="pill red">位数不对</span></span> : fmtPhone(c.phone)), edit: (c) => (canEdit ? { type: 'text', value: c.phone || '', onChange: (v, m) => { const n = normPhone(v); if (!n.valid) return toast(`电话位数不对：${v}（+${n.cc} 要 ${n.need} 位）`, 'err'); saveCell(c, 'phone', n.formatted, m); } } : null) },
    { key: 'address', label: '地址', w: 160, hidden: true, value: (c) => c.address || '', edit: txt('address') },
    { key: 'kind', label: '类型', w: 100, value: (c) => KIND[c.kind], render: (c) => (c.kind === 'spare' ? KIND.spare : <Pill tone="blue">{KIND[c.kind]}</Pill>) },
    { key: 'dealt', label: '是否成交', w: 90, value: (c) => (dealt(c) ? '已成交' : '未成交'),
      render: (c) => (dealt(c) ? <Pill tone="green">已成交</Pill> : <Pill tone="gray">未成交</Pill>) },
    { key: 'source', label: '来源', w: 80, value: (c) => (c.source === 'recycle' ? '回收' : ''), render: (c) => (c.source === 'recycle' ? <Pill tone="t-teal">回收</Pill> : '') },
    { key: 'recycle_orders', label: '回收单数', w: 90, type: 'number', hidden: tab !== 'recycle', value: (c) => Number(c.recycle_orders || 0) || null },
    { key: 'recycle_last', label: '最近回收', w: 100, hidden: tab !== 'recycle', value: (c) => c.recycle_last || '', render: (c) => (c.recycle_last ? dDate(c.recycle_last) : '') },
    { key: 'recycle_code', label: '原回收编码', w: 100, hidden: true, value: (c) => c.recycle_code || '' },
    { key: 'tier', label: '档位', w: 130, value: (c) => (c.status === 'prospect' ? '潜客' : TIERS[c.tier]),
      edit: (c) => (role === 'admin' && c.status === 'active' ? { type: 'select', value: c.tier || '', options: Object.entries(TIERS), onChange: (v, m) => saveCell(c, 'tier', v, m) } : null),
      render: (c) => (c.status === 'prospect' ? <Pill tone="gray">潜客</Pill> : <TierPill tier={c.tier} />) },
    // 12-10 Frank：档位后面紧跟 账期 / 欠款上限 / 欠款 / 账龄，他自己按列筛（例：账期 = 现金 且 欠款 > 0）、直接在格子里设
    ...(price ? [
      { key: 'credit_days', label: '账期', w: 100, value: (c) => (Number(c.credit_days) > 0 ? `${c.credit_days} 天` : isCashCust(c) ? '现金' : '没设账期'),
        render: (c) => (Number(c.credit_days) > 0 ? `${c.credit_days} 天` : isCashCust(c) ? <Pill tone="gray">现金</Pill> : <span className="muted">没设账期</span>),
        edit: (c) => (role === 'admin' && c.status === 'active' ? { type: 'number', value: Number(c.credit_days) > 0 ? String(c.credit_days) : '', display: Number(c.credit_days) > 0 ? `${c.credit_days} 天` : undefined, placeholder: isCashCust(c) ? '现金' : '没设账期', title: '填天数；空着 = 没设账期', onChange: (v, m) => saveTerms(c, { days: v }, m) } : null) },
      { key: 'credit_limit', label: '欠款上限 XOF', w: 120, type: 'money', value: (c) => (c.credit_limit != null ? Number(c.credit_limit) : null), render: (c) => (c.credit_limit != null ? money(c.credit_limit) : ''),
        edit: (c) => (role === 'admin' && c.status === 'active' ? { type: 'number', value: c.credit_limit != null ? String(Number(c.credit_limit)) : '', placeholder: '没设', title: '空着 = 没设上限', onChange: (v, m) => saveTerms(c, { limit: v }, m) } : null) },
      { key: 'balance', label: '欠款 XOF', w: 110, type: 'money', value: (c) => Number(c.balance || 0), render: (c) => (Number(c.balance) ? money(c.balance) : '—') },
      { key: 'oldest_days', label: '账龄（最老 天）', w: 120, type: 'number', value: (c) => (Number(c.balance) > 0 && c.oldest_days != null ? Number(c.oldest_days) : null),
        render: (c) => (!(Number(c.balance) > 0) || c.oldest_days == null ? '' : creditWarn(c).length && (c.over_days || isCashCust(c)) ? <Pill tone="red">{c.oldest_days} 天</Pill> : `${c.oldest_days} 天`) },
    ] : []),
    { key: 'owner', label: '归属', w: 120, value: (c) => c.owner || (c.former_owner ? '待认领' : ''), render: (c) => (c.owner || (c.former_owner ? <span title={`原来归 ${c.former_owner}`}><Pill tone="amber">待认领</Pill></span> : <span className="muted">（无归属）</span>)),
      edit: (c) => (canEdit ? { type: 'select', value: c.owner_employee_id || '', options: [['', '（无归属）'], ...data.emps.map((e) => [e.id, e.short_name])], onChange: (v, m) => saveCell(c, 'owner_employee_id', v, m) } : null) },
    ...(role === 'admin' ? [{ key: 'acc', label: '下单账号', w: 150, value: (c) => (c.acc ? `${ACC[c.acc.status][0]} ${c.acc.login}` : '没开账号'),
      render: (c) => (c.acc ? <span className="row" style={{ gap: 4 }}><Pill tone={ACC[c.acc.status][1]}>{ACC[c.acc.status][0]}</Pill><span className="mono small">{c.acc.login}</span>{Number(c.acc.unacked) > 0 && <Pill tone="amber">改了密码</Pill>}</span> : <span className="muted small">没开</span>) }] : []),
    // 12-06 Frank：客户账号能在几台设备上登录（默认 1 台：第一台自动过，再换设备要中方批准）
    ...(role === 'admin' ? [{ key: 'device_limit', label: '可用设备', w: 100, value: (c) => (Number(c.device_limit) === 0 && c.device_limit != null ? '不限' : `${c.device_limit ?? 1} 台`),
      edit: (c) => ({ type: 'select', value: String(c.device_limit ?? 1), options: [['1', '1 台'], ['2', '2 台'], ['3', '3 台'], ['0', '不限（不用批准）']], onChange: async (v) => {
        try { await call(role, `select app.set_device_limit($1,'customer',$2,$3)`, [org, c.id, Number(v)]); toast(`${c.name}：可用设备 = ${Number(v) === 0 ? '不限' : v + ' 台'}`); refresh(); } catch (err) { toast(friendlyError(err), 'err'); }
      } }) }] : []),
    ...(price ? [{ key: 'share_amt', label: `订单占比（${SHARE_RANGES.find((x) => x[0] === shareK)[1]}）`, w: 130, type: 'number', value: (c) => (share[c.id] ? Number(share[c.id].amt_share) * 100 : null), render: (c) => (share[c.id] ? <b>{(Number(share[c.id].amt_share) * 100).toFixed(1)}%</b> : '') },
      { key: 'share_qty', label: '片数占比', w: 90, type: 'number', value: (c) => (share[c.id] ? Number(share[c.id].qty_share) * 100 : null), render: (c) => (share[c.id] ? `${(Number(share[c.id].qty_share) * 100).toFixed(1)}%` : '') }] : []),
    ...(price ? [{ key: 'warn', label: '预警', w: 170, value: (c) => creditWarn(c).join(' / '),
        render: (c) => { const w = creditWarn(c); return w.length ? <span className="row" style={{ gap: 4 }}>{w.map((x) => <Pill key={x} tone="red">{x}</Pill>)}{c.has_agreement && <Pill tone="gray">有协议</Pill>}</span> : c.has_agreement ? <Pill tone="gray">有协议</Pill> : ''; } }] : []),
    ...(price ? [{ key: 'block_on_debt', label: '有欠款不出货', type: 'text', w: 110, value: (c) => (c.block_on_debt ? '是' : ''),
      edit: (c) => (role === 'admin' ? { type: 'select', value: c.block_on_debt ? '1' : '', options: [['', '否（只提醒）'], ['1', '是（报价审批 + 出库拦）']],
        onChange: async (v) => { try { await call(role, `select app.set_block_on_debt($1,$2)`, [c.id, v === '1']); toast(v === '1' ? `${c.name}：有欠款就不出货（报价进审批、出库拦住）` : `${c.name}：改回只提醒`); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } } } : null),
      render: (c) => (c.block_on_debt ? <Pill tone="red">欠款不出货</Pill> : '') }] : []),
    { key: 'last_contact', label: '最近联系', w: 100, value: (c) => c.last_contact || '', render: (c) => (c.last_contact ? dDate(c.last_contact) : <span className="muted">从没联系</span>) },
    { key: 'next_follow', label: '下次跟进', w: 100, value: (c) => c.next_follow || '',
      render: (c) => (c.next_follow ? (dDate(c.next_follow) <= td ? <Pill tone="red">{dDate(c.next_follow)}</Pill> : dDate(c.next_follow)) : '') },
  ];
  const n = (k) => data.rows.filter(match[k]).length;
  return (
    <>
      <div className="pagehead"><div><div className="eyebrow">Fiches clients</div><h1>客户档案 <RuleGear anchor="cust-rules" title="欠款 / 拿货量规则" ids={['credit.on', 'rep.on', 'vol.pct']} /> <ScopeChip kind="cust" /></h1>
        <div className="sub">正式客户、潜客、回收客户都在这里。没设账期的都是现金客户：当天结清，过夜没结清就不再出货。设了上限 / 账期的超了要中方放行；档位、正式编码、上限和账期只有中方能改。</div></div>
        {can(role, 'prospect') && <button type="button" className="btn primary" onClick={() => setNewP(true)}>＋ 新潜客</button>}
      </div>
      <div className="card">
        <div className="tabs">{tabs.filter(([k]) => (price || !['warn', 'byowner'].includes(k)) && k !== 'opts').map(([k, l]) => <button type="button" key={k} className={tab === k ? 'on' : ''} onClick={() => { if (tab === 'opts') window.dispatchEvent(new CustomEvent('la9s:hubopt', { detail: { page: 'customers', on: false } })); setTab(k); }}>{l} {!['byowner', 'opts'].includes(k) && <span className="muted small">{n(k)}</span>}</button>)}<TabOrderGear k="customers" items={tabs} title="调客户档案的页签顺序" /></div>
        {tab === 'byowner' ? <ByOwner /> : tab === 'opts' ? <div className="card-b"><OptionBoard home="customers" /><div className="small muted" style={{ marginTop: 8 }}>城市、联系人身份几块都用，放在「选项设置 → 通用」。</div></div> : <Grid id="customers2" listCard={{ title: 'name', right: ['tier'], tags: ['phone', ['balance', '欠'], 'warn', 'follow_status'], foot: ['code', 'city', 'market', 'owner'], open: (c) => setOpen(c.id) }} table="customers" pin="name" columns={cols} rows={rows} onRowClick={(c) => setOpen(c.id)} empty="这一类没有客户" tools={<>{seesPrice(role) && <><span className="small muted">订单占比看</span><Choice size="sm" flat={false} width={120} value={shareK} onChange={setShareK} options={SHARE_RANGES} /><ShareNote /></>}{canEdit && <Info>点一下选格子，再点一下改，改完自动保存；行号旁 ↗ 打开客户抽屉。城市 / 店铺类型 / 跟进状态等选项在「选项设置」里加，表头漏斗按它筛。账期 / 欠款上限只有中方能改：填数字就是设了，清空 = 没设；两个都空 = 现金客户。</Info>}</>} />}
      </div>
      {open && <CustomerDrawer id={open} onClose={() => setOpen(null)} />}
      {newP && <ProspectModal onClose={() => setNewP(false)} onDone={(c) => setOpen(c.id)} />}
    </>
  );
}

// 343: 档案知道「从哪来」—— 现在开着的是哪张订单 (网址 #/deal/<id>)
export const fromDealId = () => { const m = String(window.location.hash).match(/deal\/([0-9a-f-]{36})/); return m ? m[1] : null; };
// 507 (Frank 11-24): 客户档案里的单 —— 没走完的 (没出库 / 出库了还欠钱) 永远排最上面、不受日期影响; 日期只筛已完结的;
// 「共 N 张」点了跳订单总览、自动带上这个客户; 从某张单点开的 → 那张打「本单」排最前
const CD_RANGE = [['90', '近 3 个月'], ['365', '近一年'], ['all', '全部']];
function CustDeals({ customerId, fromDeal }) {
  const { role, go, openArchive } = useApp();
  const price = seesPrice(role);
  const [rg, setRg] = useState('90'); const [more, setMore] = useState(12);
  const { data } = useData(() => q(`select d.id, d.biz_no, d.status, d.created_at, d.currency, t.shipped_amount, t.due,
      (select coalesce(sum(coalesce(nullif(l.qty_supply, 0), l.qty_req)), 0)::int from app.deal_lines l where l.deal_id = d.id) as qty
    from app.deals d left join app.v_deal_due t on t.deal_id = d.id where d.customer_id = $1 and d.kind <> 'opening' order by d.created_at desc`, [customerId]), [customerId]);
  if (!data?.length) return null;
  const openOf = (d) => d.status !== 'cancelled' && (d.status !== 'shipped' || Number(d.due) > 0);
  const since = rg === 'all' ? 0 : Date.now() - Number(rg) * 864e5;
  const open = data.filter(openOf); const closed = data.filter((d) => !openOf(d) && new Date(d.created_at).getTime() >= since);
  const list = [...data.filter((d) => d.id === fromDeal), ...open.filter((d) => d.id !== fromDeal), ...closed.filter((d) => d.id !== fromDeal)];
  const toOrders = () => ordersJump(go, { cust: customerId }, openArchive);
  const line = (d) => (
    <div key={d.id} className={`todo-line ${d.id === fromDeal ? 'this-doc' : ''}`}>
      {d.id === fromDeal && <span className="pill blue">本单</span>}
      <DealLink id={d.id} no={d.biz_no} /><span className="small muted">{dDate(d.created_at)}</span>
      <span className={`pill ${STATUS[d.status]?.tone || 'gray'}`}>{STATUS[d.status]?.label || d.status}</span>
      <span className="grow" /><span className="small">{qty(d.qty)} 片</span>
      {price && <span className="small">{Number(d.shipped_amount) > 0 ? `出库 ${money(d.shipped_amount, d.currency)}` : ''}{Number(d.due) > 0 ? <b className="red-t2"> · 还欠 {money(d.due, d.currency)}</b> : ''}</span>}
    </div>);
  return (
    <div className="pd-sec">
      <div className="pd-h row" style={{ gap: 8, flexWrap: 'wrap' }}>这个客户的单 <button type="button" className="linkbtn small" data-tip="去订单总览，自动筛这个客户" onClick={toOrders}>共 {data.length} 张 ↗</button>
        <span className="grow" /><span className="seg sm">{CD_RANGE.map(([k, l]) => <button type="button" key={k} className={rg === k ? 'on' : ''} onClick={() => { setRg(k); setMore(12); }}>{l}</button>)}</span></div>
      {open.length > 0 && <div className="small muted" style={{ margin: '2px 0' }}>没走完的 {open.length} 张（一直显示，不受日期影响）</div>}
      {list.slice(0, Math.max(more, open.length + (fromDeal ? 1 : 0))).map(line)}
      {!closed.length && <div className="small muted">{CD_RANGE.find((x) => x[0] === rg)[1]}没有已完结的单{rg !== 'all' ? '，点「全部」看更早的' : ''}</div>}
      {list.length > more && list.length > open.length && <button type="button" className="btn sm ghost" onClick={() => setMore(more + 30)}>再看 {Math.min(30, list.length - more)} 张</button>}
    </div>);
}

export function CustomerDrawer({ id, onClose }) {
  const [taskOpen, setTaskOpen] = useState(false);
  const { org, role, go, toast, refresh } = useApp();
  const [callOpen, setCallOpen] = useState(false);
  const [edit, setEdit] = useState(null);
  const { data } = useData(async () => {
    const [all, contacts, emps] = await Promise.all([q(Q.customerProfiles, [org]), q(Q.customerContacts, [id]), q(Q.employees, [org])]);
    return { c: all.find((x) => x.id === id), contacts, emps };
  }, [org, id]);
  if (!data) return null;
  // 12-11 Frank：点了没反应 —— 客户不在这个账号能看的范围（或已删）时，也要打开说清楚，不能什么都不出
  if (!data.c) return <Drawer title="客户档案" onClose={onClose}><div className="card" style={{ padding: 16 }}><b>看不到这个客户</b><div className="small muted" style={{ marginTop: 6 }}>这个客户不在当前账号能看的范围里，或者已经删掉了。用中方自己的账号再点一次试试。</div></div></Drawer>;
  const { c, contacts } = data;
  const price = seesPrice(role);
  const warn = creditWarn(c);
  const ownerPhone = (data.emps || []).find((e) => e.id === c.owner_employee_id)?.phone;
  const fromDeal = fromDealId();   // 从哪张单点开的 (档案永远是总览, 只是把这张单标出来、排最前)
  return (
    <Drawer title={<span className="arch-title"><span className="mono">{c.code || `${c.temp_code}（临时）`}</span><i>·</i><span>{c.name}</span><i>·</i><TierPill tier={c.tier} empty="档位没定" /></span>} onClose={onClose}
      actions={<>{hasAny(role, ['admin', 'manager', 'sales_manager', 'hotline']) && <button type="button" className="btn sm" onClick={() => setEdit('info')} title="解锁修改：保存前列出改了什么并自检">✎ 修改</button>}{can(role, 'prospect') && <button type="button" className="btn sm" onClick={() => setCallOpen(true)}>☎ 记回访</button>}
        {c.status === 'active' && can(role, 'quote') && <button type="button" className="btn sm" onClick={() => go('quote/new')}>＋ 报价</button>}
        {c.status === 'active' && price && <button type="button" className="btn sm" onClick={() => go('customer/' + c.id)}>总账</button>}
        {role === 'admin' && <button type="button" className="btn sm" onClick={() => setTaskOpen(true)}>派任务</button>}</>}>
      <div className="stack">
        {taskOpen && <TaskModal target={{ kind: 'customer', id: c.id, label: c.code || c.temp_code || c.name, customerName: c.name, ownerId: c.owner_employee_id }} onClose={() => setTaskOpen(false)} />}
        <CustomerTasks customerId={c.id} />
        {warn.length > 0 && <div className="banner warn">{warn.join('；')}{c.has_agreement ? '。有协议客户，照常出货，只提醒。' : '。只提醒，不自动停货；要不要继续给货由中方定。'}</div>}
        {/* 343 (Frank 11-17): 左右对半 —— 左 = 客户自己的信息, 右 = 我们给他定的; 窄屏自动变上下 */}
        <div className="arch-2">
          <div className="arch-col">
            <div className="arch-h">客户自己的信息</div>
            <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
              {c.shop_photo && <Thumb src={c.shop_photo} size={72} label="门店照片" />}
              <dl className="facts grow">
                <dt>城市 / 市场</dt><dd>{[c.city, c.market, c.zone].filter(Boolean).join(' · ') || '—'}</dd>
                <dt>店铺</dt><dd>{[c.shop_type, c.monthly_qty ? `月用量约 ${c.monthly_qty}` : null].filter(Boolean).join(' · ') || '—'}</dd>
                <dt>客户电话</dt><dd>{fmtPhone(c.phone) || '—'}</dd>
                <dt>收货人</dt><dd>{c.contact_name || '—'}</dd>
                <dt>收货地址</dt><dd>{c.address || '—'}</dd>
              </dl>
            </div>
          </div>
          <div className="arch-col">
            <div className="arch-h">我们给他定的</div>
            <dl className="facts">
              <dt>客户类别</dt><dd>{c.status === 'prospect' ? <Pill tone="amber">潜客</Pill> : c.status === 'active' ? <Pill tone="green">正式</Pill> : <Pill>停用</Pill>} {SUPPLY[c.supply] || SUPPLY.local} · {KIND[c.kind]}{c.recycle_type ? ` · ${c.recycle_type}` : ''}</dd>
              {(Number(c.recycle_orders) > 0 || c.recycle_code || c.source === 'recycle') && <><dt>回收</dt><dd>{Number(c.recycle_orders) > 0 ? <>成交 {c.recycle_orders} 单 · {qty(c.recycle_qty)} 件 · {dDate(c.recycle_first)} → {dDate(c.recycle_last)}</> : '还没成交'}{c.recycle_code ? <span className="muted small"> · 原回收编码 {c.recycle_code}</span> : ''}{c.source === 'recycle' && <> <Pill tone="t-teal">来源：回收</Pill></>}</dd></>}
              {!c.owner_employee_id && c.former_owner && <><dt>归属</dt><dd><Pill tone="amber">待认领</Pill> <span className="muted small">原来归 {c.former_owner}</span></dd></>}
              <dt>归属销售员</dt><dd>{c.owner_employee_id ? <EmpLink id={c.owner_employee_id} name={c.owner} /> : '—（待认领）'}{ownerPhone ? <span className="muted small">　{fmtPhone(ownerPhone)}</span> : null}</dd>
              {price && <><dt>欠款</dt><dd><b className={Number(c.balance) > 0 ? 'red-t2' : ''}>{Number(c.balance) < 0 ? `预付 ${money(-c.balance)}` : money(c.balance || 0)}</b>{c.oldest_days ? <span className="muted small">　最老一笔 {c.oldest_days} 天</span> : null}</dd>
                <dt>上限 / 账期</dt><dd>{isCashCust(c) ? <Pill tone="gray">现金客户 · 当天结清</Pill> : <>{c.credit_limit != null ? money(c.credit_limit) : '没设上限'} / {Number(c.credit_days) > 0 ? `${c.credit_days} 天` : '没设账期'}</>}{c.has_agreement && <> <Pill tone="gray">有协议</Pill></>}{c.block_on_debt && <> <Pill tone="red">有欠款不出货</Pill></>}
                  {c.credit_limit != null && Number(c.credit_limit) > 0 && <LimitBar label="欠款 / 上限" v={Math.max(0, Number(c.balance || 0))} max={Number(c.credit_limit)} fmt={(x) => money(x)} />}
                  {c.credit_days != null && Number(c.credit_days) > 0 && <LimitBar label="最老一笔 / 账期" v={Number(c.oldest_days || 0)} max={Number(c.credit_days)} fmt={(x) => `${x} 天`} />}</dd></>}
              <dt>备注</dt><dd>{c.note || '—'}</dd>
            </dl>
          </div>
        </div>
        <CustDeals customerId={c.id} fromDeal={fromDeal} />
        {can(role, 'customer_terms') && (
          <div className="row" style={{ gap: 8 }}>
            {c.status === 'prospect' && <button type="button" className="btn primary sm" onClick={() => setEdit('activate')}>转正式客户（给编码 + 档位）</button>}
            <button type="button" className="btn sm" onClick={() => setEdit('terms')}>欠款上限 / 账期 / 归属</button>
            {role === 'admin' && c.code && <button type="button" className="btn sm" title="这位客户不做了：把编码放出来，下一个新客户接着用这个号" onClick={() => setEdit('release')}>放出编码</button>}
            {role === 'admin' && !c.code && c.status === 'inactive' && <ConfirmBtn className="btn sm" title={`${c.name}：拿回原来的编码？`} body="只有那个编码还没被别的客户用上才拿得回来。拿回后这位客户恢复成正式客户，「金蝶」列要重新确认一次。" okText="拿回编码"
              onOk={async () => { try { await call(role, `select app.customer_code_takeback((select f.id from app.customer_code_free f where f.from_customer = $1 and f.used_by is null order by f.freed_at desc limit 1))`, [c.id]); toast('编码拿回来了'); refresh(); } catch (e) { toast(/NOT_FOUND/.test(e.message) ? '这位客户没有放出过编码，或者那个编码已经给别人用了' : friendlyError(e), 'err'); } }}>拿回原编码</ConfirmBtn>}
            <button type="button" className="btn sm" onClick={() => setEdit('info')}>✎ 修改档案（收货人 / 电话 / 城市 / 地址{role === 'admin' ? ' / 档位' : ''}）</button>
          </div>)}
        <AccountPanel customer={c} />
        <ContactsCard customerId={c.id} />
        <OwnerLog customerId={c.id} />
        <CustSincerity customerId={c.id} />
        {role === 'admin' && c.status === 'active' && <CustMargin customerId={c.id} />}
        {role === 'admin' && <CustHistory c={c} />}
        <h3 style={{ margin: '8px 0 0' }}>联系记录 <span className="muted small">{contacts.length} 次</span></h3>
        {contacts.length === 0 ? <div className="empty">还没有回访或拜访记录</div> : (
          <ul className="timeline">{contacts.map((x) => (
            <li key={x.id} className={x.src}>
              <div className="row" style={{ gap: 6 }}><b>{dt(x.at)}</b><span className="muted small">{x.src === 'visit' ? '上门拜访' : x.channel === 'whatsapp' ? 'WhatsApp' : '电话'}{x.line === 'recycle' ? ' · 回收' : ''} · {x.staff || '—'}</span>
                <ResultPill v={x.result} visit={x.src === 'visit'} />{x.photo && <Thumb src={x.photo} size={28} label="门店照片" />}</div>
              {x.note && <div className="small">{x.note}</div>}
              {x.next_follow_on && <div className="small muted">下次跟进 {dDate(x.next_follow_on)}</div>}
            </li>))}</ul>)}
      </div>
      {callOpen && <CallModal customer={c} onClose={() => setCallOpen(false)} />}
      {edit === 'activate' && <ActivateModal c={c} emps={data.emps} onClose={() => setEdit(null)} />}
      {edit === 'release' && <ReleaseCodeModal c={c} onClose={() => setEdit(null)} />}
      {edit === 'terms' && <TermsModal c={c} emps={data.emps} onClose={() => setEdit(null)} />}
      {edit === 'info' && <InfoModal c={c} onClose={() => setEdit(null)} />}
    </Drawer>
  );
}

function ActivateModal({ c, emps, onClose }) {
  const { role, toast, refresh } = useApp();
  const [code, setCode] = useState('');
  const [tier, setTier] = useState('');
  const [owner, setOwner] = useState(c.owner_employee_id || '');
  const go = async () => {
    try { await call(role, `select app.activate_customer($1,$2,$3,$4)`, [c.id, code, tier, owner || null]); toast(code.trim() ? `${c.name} 已转正式：${code.toUpperCase()} · ${TIERS[tier]}` : `${c.name} 档位定为 ${TIERS[tier]}；第一次出库时自动发编码、转成正式客户`); refresh(); onClose(); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <Modal title={`转正式 · ${c.name}`} onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!tier} onClick={go}>转正式</button></>}>
      <div className="stack">
        {/* 614 (Frank 12-12)：编码一般不用填 —— 第一次出库时系统按顺序发下一个号，出库前取消就不占号 */}
        <div className="field"><label>正式编码<Info>一般空着：先定档位，这位客户第一次出库时系统自动给下一个号（按国家，CI0703 这样接着排）并转成正式客户。出库前单子取消了就不占号，编码不会跳。只有金蝶里已经建好了号，才在这里填那个号（填了马上转正式）。</Info></label>
          <input className="in mono" value={code} placeholder={c.code || '空着 = 第一次出库时自动给'} onChange={(e) => setCode(e.target.value.toUpperCase())} style={{ maxWidth: 240 }} /></div>
        <div className="field req"><label>档位（决定价格）</label><Choice value={tier} onChange={(k) => setTier(k)} options={Object.entries(TIERS)} renderOpt={tierOpt} /></div>
        <div className="field"><label>归属销售（算激励用）</label><OptChoice optKey="emp_list" title="员工名单" data value={owner} onChange={setOwner} options={emps.map((e) => [e.id, e.short_name, e.department || ''])} empty="—" flat={false} style={{ width: 220 }} /></div>
      </div>
    </Modal>
  );
}

function TermsModal({ c, emps, onClose }) {
  const { role, toast, refresh } = useApp();
  const [f, setF] = useState({ limit: c.credit_limit != null ? String(Number(c.credit_limit)) : '', days: c.credit_days != null ? String(c.credit_days) : '',
    agreement: !!c.has_agreement, owner: c.owner_employee_id || '' });
  const num = (k) => (e) => setF({ ...f, [k]: e.target.value.replace(/[^\d]/g, '') });
  const go = async () => {
    try { await call(role, `select app.set_customer_terms($1,$2,$3,$4,$5)`, [c.id, f.limit === '' ? null : Number(f.limit), f.days === '' ? null : Number(f.days), f.agreement, f.owner || null]);
      toast('已保存'); refresh(); onClose(); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <Modal title={`欠款上限 / 账期 · ${c.name}`} onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" onClick={go}>保存</button></>}>
      <div className="stack">
        <div className="hint hi"><b>两个都空着 = 现金客户</b>：当天出的货当天结清，过夜没结清（差 1 块也算）就标红、不再出货，中方也不能放行。设了账期 / 上限：超了出库会被拦，中方可以在订单上放行。</div>
        <div className="grid2">
          <div className="field"><label>欠款上限 XOF</label><MoneyIn className="in" inputMode="numeric" value={f.limit} onChange={num('limit')} placeholder="不限" /></div>
          <div className="field"><label>账期（天）</label><div className="row" style={{ gap: 6 }}><MoneyIn className="in" inputMode="numeric" value={f.days} onChange={num('days')} placeholder="不限" style={{ maxWidth: 90 }} />
            <div className="chips">{['7', '15', '30'].map((d) => <button type="button" key={d} className={`chip ${f.days === d ? 'on' : ''}`} onClick={() => setF({ ...f, days: d })}>{d}</button>)}</div></div></div>
        </div>
        <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={f.agreement} onChange={(e) => setF({ ...f, agreement: e.target.checked })} />有协议的大客户（例 THOMAS）</label>
        <div className="field"><label>归属销售</label><OptChoice optKey="emp_list" title="员工名单" data value={f.owner} onChange={(v) => setF({ ...f, owner: v })} options={emps.map((e) => [e.id, e.short_name, e.department || ''])} empty="—" flat={false} style={{ width: 220 }} /></div>
      </div>
    </Modal>
  );
}

// 客户基本资料 (Frank 11-07: 电话 / 负责人 / 城市要进客户表, BL 从这里取)
function InfoModal({ c, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const init = { name: c.name || '', contact_name: c.contact_name || '', phone: c.phone || '', city: c.city || '', address: c.address || '', ...(role === 'admin' && c.status === 'active' ? { tier: c.tier || '' } : {}) };
  const [f, setF] = useState(init);
  const [confirm, setConfirm] = useState(null);
  const inp = (k, l, ph) => <div className="field"><label>{l}</label><input className="in" value={f[k]} placeholder={ph} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></div>;
  const LABEL = { name: '客户名称', contact_name: '收货人', phone: '电话', city: '城市', address: '地址', tier: '档位' };
  // 206: 保存前列出改前 → 改后 + 自检 (电话位数红 / 和别的客户重号黄 / 改档位黄)
  const review = async () => {
    const rows = Object.keys(f).filter((k) => String(init[k] ?? '') !== String(f[k] ?? '')).map((k) => [LABEL[k], k === 'tier' ? (TIERS[init[k]] || '—') : (init[k] || '—'), k === 'tier' ? (TIERS[f[k]] || '—') : (f[k] || '—')]);
    if (!rows.length) { toast('没有改动'); return onClose(); }
    const checks = [];
    if (f.phone && !phoneValid(f.phone)) return toast(`电话位数不对：${f.phone}，改对了再存`, 'err');
    const digits = String(f.phone || '').replace(/\D/g, '').slice(-10);
    if (digits.length >= 8 && f.phone !== init.phone) {
      const dup = await q(`select name from app.customers where org_id = $1 and id <> $2 and right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $3 limit 3`, [org, c.id, digits]).catch(() => []);
      if (dup.length) checks.push({ tone: 'amber', msg: `这个电话别的客户也在用：${dup.map((d) => d.name).join('、')}` });
    }
    if (f.tier && f.tier !== init.tier) checks.push({ tone: 'amber', msg: `档位从 ${TIERS[init.tier] || '—'} 改成 ${TIERS[f.tier]}：以后新报价按新档位带价，已报的单不变` });
    setConfirm({ rows, checks });
  };
  const go = async (reason) => {
    try {
      const patch = Object.fromEntries(Object.keys(f).filter((k) => String(init[k] ?? '') !== String(f[k] ?? '')).map((k) => [k, f[k]]));
      await call(role, `select app.edit_customer_info($1,$2)`, [c.id, JSON.stringify(patch)]);
      await call(role, `select app.log_archive_edit($1,'customer',$2,$3,$4,$5)`, [org, c.id, JSON.stringify(Object.fromEntries(confirm.rows.map(([l, a, b]) => [l, [a, b]]))), JSON.stringify(confirm.checks.map((x) => `${x.tone === 'red' ? '红' : '黄'}：${x.msg}`)), reason || null]).catch(() => {});
      toast('客户档案已保存'); refresh(); onClose();
    } catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <Modal title={`修改档案 · ${c.name}`} onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>取消修改</button><button type="button" className="btn primary" disabled={!f.name.trim()} onClick={review}>保存修改…</button></>}>
      <div className="grid2">
        {inp('name', '客户名称（大写）')}{inp('contact_name', '收货人（客户那边接货的人，BL 上的 Responsable）', 'M. Moumouni')}
        <div className="field"><label>电话（BL 上要印）</label><PhoneInput value={f.phone} onChange={(v) => setF((x) => ({ ...x, phone: v }))} /></div>{inp('city', '城市（BL 上的 Ville）', 'Yamoussoukro')}
        {inp('address', '地址')}
        {'tier' in f && <div className="field"><label>客户档位（只中方）</label><Choice value={f.tier} onChange={(k) => setF({ ...f, tier: k })} options={Object.entries(TIERS)} renderOpt={tierOpt} /></div>}
      </div>
      {confirm && <ConfirmEdit c={confirm} title="确认修改客户档案" onBack={() => setConfirm(null)} onSave={go} />}
    </Modal>
  );
}

// 392: 归属历史 —— 这个客户先后由谁负责 (提成按出库那一刻的归属人算, 不受后来移交影响)
function OwnerLog({ customerId }) {
  const { tick } = useApp();
  const { data } = useData(() => q(`select l.at, l.note, f.short_name as from_name, t.short_name as to_name from app.customer_owner_log l left join app.employees f on f.id = l.from_employee_id left join app.employees t on t.id = l.to_employee_id where l.customer_id = $1 order by l.at desc limit 20`, [customerId]), [customerId, tick]);
  if (!data?.length) return null;
  return (<div className="pd-sec"><div className="pd-h">归属历史</div>
    {data.map((l, i) => <div key={i} className="small">· {dt(l.at)}：{l.from_name || '没有归属'} → <b>{l.to_name || '待认领'}</b>{l.note ? <span className="muted">（{l.note}）</span> : null}</div>)}</div>);
}

// 392: 一键移交 —— 把某个销售名下的客户 (全部 / 勾选的) 转给另一个人; 不选接手人 = 放进「待认领」
function TransferModal({ emps, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [note, setNote] = useState(''); const [sel, setSel] = useState(new Set()); const [all, setAll] = useState(true);
  const { data: list } = useData(() => (from ? q(`select c.id, coalesce(c.code, c.temp_code) as code, c.name, c.city, c.tier, c.status from app.customers c where c.org_id = $1 and c.owner_employee_id = $2 order by c.code`, [org, from]) : Promise.resolve([])), [org, from]);
  const n = all ? (list || []).length : sel.size;
  const go = async () => {
    if (!from) return toast('选从谁名下移交', 'err');
    if (!n) return toast('没有要移交的客户', 'err');
    try { const [{ n: done }] = await call(role, `select app.transfer_customers($1,$2,$3,$4,$5) as n`, [org, from, to || null, all ? null : [...sel], note || null]); toast(`已移交 ${done} 个客户`); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); }
  };
  const opts = (emps || []).filter((e) => e.active !== false).map((e) => [e.id, e.short_name, e.emp_no || '']);
  return (
    <Modal wide title="移交客户" risk="yellow" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><span className="grow" /><button type="button" className="btn primary" onClick={go}>移交 {n} 个客户</button></>}>
      <div className="stack" style={{ minHeight: 380 }}>
        <div className="row" style={{ gap: 14, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div className="field req"><label>从谁名下</label><OptChoice optKey="emp_list" title="员工名单" data value={from} onChange={(v) => { setFrom(v); setSel(new Set()); }} options={(emps || []).map((e) => [e.id, `${e.short_name}${e.active === false ? '（已停用）' : ''}`, e.emp_no || ''])} flat={false} placeholder="选员工…" width={200} /></div>
          <div className="field"><label>交给谁</label><OptChoice optKey="emp_list" title="员工名单" data value={to} onChange={setTo} options={opts.filter(([id]) => id !== from)} flat={false} empty="先不给人（放进待认领）" width={230} /></div>
          <div className="field grow"><label>说明</label><input className="in" value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如 Koffi 离职 / 调去负责 Yopougon" /></div>
        </div>
        {from && <><div className="row" style={{ gap: 8 }}><Choice value={all ? 'all' : 'pick'} onChange={(v) => setAll(v === 'all')} options={[['all', `名下全部（${(list || []).length} 个）`], ['pick', '只移交勾选的']]} /></div>
          <Grid id="transfer-list" noTools rows={list || []} maxHeight={300} empty="他名下没有客户" selectable={all ? undefined : { selected: sel, onChange: setSel }} columns={[
            { key: 'code', label: '编码', w: 90, mono: true }, { key: 'name', label: '客户', w: 200 }, { key: 'city', label: '城市', w: 110 }, { key: 'tier', label: '档位', w: 110 }, { key: 'status', label: '状态', w: 80, value: (c) => (c.status === 'active' ? '正式' : '潜客') }]} /></>}
        <div className="hint hi">移交以后：客户的归属销售换人，没结束的询单跟着走；<b>已经出库的单提成不变</b>（按出库那一刻的归属人算）。每个客户的档案里会留一条归属历史。</div>
      </div>
    </Modal>);
}

// 按销售员月汇总: 归属按出库当时的单据归属 (激励口径, 不随后来调换变)
function ByOwner() {
  const { org, role } = useApp();
  const [xfer, setXfer] = useState(false);
  const { data: emps } = useData(() => q(`select id, short_name, emp_no, active from app.employees where org_id = $1 order by active desc, (emp_no is null), emp_no, short_name`, [org]), [org]);
  const [month, setMonth] = useState(today().slice(0, 7));
  const { data } = useData(() => q(Q.salesByOwner, [org, month + '-01']), [org, month]);
  const cols = [
    { key: 'owner', label: '销售员', w: 140, render: (r) => <b>{r.owner}</b> },
    { key: 'emp_no', label: '工号', w: 70 },
    { key: 'customers', label: '成交客户数', w: 100, type: 'number', value: (r) => Number(r.customers) },
    { key: 'shipments', label: '出库单数', w: 90, type: 'number', value: (r) => Number(r.shipments) },
    { key: 'qty', label: '件数', w: 90, type: 'number', value: (r) => Number(r.qty) },
    { key: 'amount', label: '金额 XOF', w: 130, type: 'money', value: (r) => Number(r.amount), render: (r) => <b>{money(r.amount)}</b> },
    { key: 'customer_names', label: '客户', w: 420 },
  ];
  return <Grid id="salesByOwner" columns={cols} rows={data || []} empty="这个月还没有出库"
    foot={(rs) => ({ owner: `${rs.length} 人`, qty: rs.reduce((a, r) => a + Number(r.qty || 0), 0), amount: money(rs.reduce((a, r) => a + Number(r.amount || 0), 0)) })}
    tools={<><MonthPicker value={month} onChange={setMonth} label="月份" />
      {role === 'admin' && <button type="button" className="btn sm" onClick={() => setXfer(true)}>⇄ 移交客户</button>}
      <span className="hint hi">归属按出库当时的单据归属算（激励口径），后来把客户划给别人不影响历史。</span>
      {xfer && <TransferModal emps={emps} onClose={() => setXfer(false)} />}</>} />;
}

// 客户资料的选项 (Frank 11-08): 城市 / 市场 / 店铺类型 / 跟进状态 的可选项, 以及中方自己加的列 (例「种类」) —— 保存后客户表自动多一列单选, 表头漏斗能按它筛
function CustHistory({ c }) {
  const { org, role, tick } = useApp();
  const { data } = useData(() => call(role, `select * from app.archive_history($1,'customer',$2)`, [org, c.id]).catch(() => []), [org, role, c.id, tick]);
  return <HistoryBlock hist={data || []} title="修改记录" />;
}

// 396 (Frank 11-18): 下单诚意 —— 凡是「客户不要了」的动作都汇在这里: 作废的单 (原因)、拆出去以后没再要的、确认后又改少的、退货. 和实际成交放一起看.
function CustSincerity({ customerId }) {
  const { tick, org } = useApp();
  const [months, setMonths] = useState(3);
  const { data } = useData(async () => {
    const since = new Date(); since.setMonth(since.getMonth() - months); const from = since.toISOString().slice(0, 10);
    const [x] = await q(`select
        count(*) filter (where d.kind = 'normal')::int as n_all,
        count(*) filter (where d.status = 'cancelled')::int as n_cancel,
        count(*) filter (where d.status = 'cancelled' and d.split_from is not null)::int as n_split_cancel,
        count(*) filter (where d.status in ('ordered','confirmed','reviewed','partial','shipped'))::int as n_done,
        coalesce(sum((select sum(l.qty_req) from app.deal_lines l where l.deal_id = d.id)) filter (where d.status = 'cancelled'), 0)::int as q_cancel,
        coalesce(sum((select sum(l.qty_req * l.unit_price) from app.deal_lines l where l.deal_id = d.id)) filter (where d.status = 'cancelled'), 0) as amt_cancel
      from app.deals d where d.customer_id = $1 and d.created_at >= $2::date`, [customerId, from]);
    const why = await q(`select coalesce(nullif(e.detail->>'reason', ''), '没写原因') as reason, count(*)::int as n from app.deal_events e join app.deals d on d.id = e.deal_id
      where d.customer_id = $1 and e.action = 'cancelled' and e.at >= $2::date and d.status = 'cancelled' group by 1 order by 2 desc`, [customerId, from]);
    const [y] = await q(`select count(*) filter (where e.action = 'qty_changed' and (e.detail->>'to')::numeric < (e.detail->>'from')::numeric)::int as n_less,
        (select count(*) from app.returns r join app.deals d2 on d2.id = r.deal_id where d2.customer_id = $1 and r.requested_at >= $2::date)::int as n_ret
      from app.deal_events e join app.deals d on d.id = e.deal_id where d.customer_id = $1 and e.at >= $2::date`, [customerId, from]);
    const [r] = await q(`select value from app.org_settings where org_id = $1 and key = 'sincerity_rules'`, [org]);
    return { ...x, ...y, why, warn: Number(r?.value?.warn_pct ?? 30), bad: Number(r?.value?.bad_pct ?? 50) };
  }, [customerId, months, tick, org]);
  if (!data) return null;
  const pct = data.n_all ? Math.round((data.n_cancel / data.n_all) * 100) : 0;
  const tone = data.n_all >= 3 && pct >= data.bad ? 'red' : data.n_all >= 3 && pct >= data.warn ? 'amber' : 'green';
  return (
    <div className="pd-sec">
      <div className="pd-h">下单诚意 <span className="small muted" style={{ fontWeight: 400 }}>他下的单里有多少最后没要</span>
        <Assumed>作废率到 30% 标黄、到 50% 标红（下了 3 张单以上才标）；这两条线以后可以放进规则参数里调。只是给你判断用，不自动限制他下单。</Assumed>
        <span className="grow" /><Choice size="sm" value={months} onChange={setMonths} options={[[1, '近 1 个月'], [3, '近 3 个月'], [12, '近 1 年']]} /></div>
      <div className="kv-row">
        <span>下单 <b>{data.n_all}</b> 张</span><span>成了 <b>{data.n_done}</b> 张</span>
        <span>作废 <b>{data.n_cancel}</b> 张{data.n_cancel > 0 ? `（${qty(data.q_cancel)} 片 · ${money(data.amt_cancel)}）` : ''}</span>
        <span className={`pill ${tone}`}>作废率 {pct}%</span>
        {data.n_split_cancel > 0 && <span>拆单后没再要 <b>{data.n_split_cancel}</b> 张</span>}
        {data.n_less > 0 && <span>确认后又改少 <b>{data.n_less}</b> 次</span>}
        {data.n_ret > 0 && <span>退货 <b>{data.n_ret}</b> 次</span>}
      </div>
      {data.why.length > 0 && <div className="small muted" style={{ marginTop: 4 }}>作废原因：{data.why.map((w) => `${w.reason} ×${w.n}`).join('、')}</div>}
    </div>);
}

// 328: 这个客户的毛利 (只中方): 全部 + 按种类
function CustMargin({ customerId }) {
  const { org, role } = useApp();
  const { lowPct } = useMarginRules();
  const { data } = useData(() => call(role, `select * from app.margin_rows($1) where customer_id = $2`, [org, customerId]), [org, role, customerId]);
  if (!data?.length) return null;
  const by = {}; for (const r of data) (by[r.category || '（没种类）'] ||= []).push(r);
  const rows = Object.entries(by).map(([k, v]) => ({ id: k, category: k, ...sumMargin(v) })).sort((a, b) => b.revenue - a.revenue);
  return (
    <div className="pd-sec">
      <div className="pd-h">毛利（已出货） <span className="pill gray">只中方</span> <Info>出库时锁定的成本，退货 / 调整 / 运费 / 手续费已扣；毛利率 = 利润 ÷ 销售额，加权。细看去侧栏「毛利分析」</Info></div>
      <MarginKpis t={sumMargin(data)} lowPct={lowPct} compact />
      <Grid id="cust-margin" compactTools rows={rows} columns={[
        { key: 'category', label: '种类', w: 110 },
        { key: 'qty', label: '数量', w: 80, type: 'number', render: (r) => qty(r.qty) },
        { key: 'revenue', label: '销售额', w: 110, type: 'number', render: (r) => money(Math.round(r.revenue)) },
        { key: 'profit', label: '利润', w: 110, type: 'number', render: (r) => money(Math.round(r.profit)) },
        { key: 'pct', label: '毛利率', w: 90, type: 'number', render: (r) => <MarginPill pct={r.pct} lowPct={lowPct} missing={!r.revKnown} /> },
      ]} />
    </div>
  );
}

// 475 ④ (Frank 11-20): 欠款 / 上限、最老一笔 / 账期 画成门槛条 —— 上限、账期就是红线; 到 70% 变黄 (Claude 先定的)
function LimitBar({ label, v, max, fmt }) {
  const p = max ? (v / max) * 100 : 0; const tone = p >= 100 ? 'red' : p >= 70 ? 'amber' : 'green';
  const hi = Math.max(120, p * 1.05); const pos = (x) => `${Math.min(100, (x / hi) * 100)}%`;
  return (
    <div className={`lim-bar t-${tone}`} title={`${label}：${fmt(v)} / ${fmt(max)}（${p.toFixed(0)}%）。到 70% 变黄，到上限变红。`}>
      <span className="small muted">{label}</span><b>{p.toFixed(0)}%</b>
      <span className="mt-band" style={{ background: `linear-gradient(90deg, #dcfce7 0 ${pos(70)}, #fef3c7 ${pos(70)} ${pos(100)}, #fee2e2 ${pos(100)})` }}><i style={{ left: pos(Math.min(p, hi)) }} /></span>
    </div>);
}

// 12-17 Frank：客户不做了，编码放出来给下一个新客户用（先用空出来的最小号，没有才往后排）
function ReleaseCodeModal({ c, onClose }) {
  const { role, toast, refresh } = useApp(); const [why, setWhy] = useState(''); const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); try { await call(role, `select app.customer_code_release($1,$2)`, [c.id, why.trim()]); toast(`${c.code} 已放出，下一个新客户会用这个号`); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); } };
  return (
    <Modal title={`放出编码 · ${c.code} ${c.name}`} risk="yellow" onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={busy || !why.trim()} title={why.trim() ? '' : '还差：原因'} onClick={go}>放出 {c.code}</button></>}>
      <div className="small" style={{ display: 'grid', gap: 6, marginBottom: 10 }}>
        <div>· <b>{c.name}</b> 转成「停用」，档案和老单据都留着，只是没有编码了（显示「原 {c.code}」）。</div>
        <div>· 下一个新客户第一次出库时，系统先给 <b>{c.code}</b>，不往后排新号。</div>
        <div>· 金蝶里 {c.code} 还是老名字：新客户用上以后，客户档案「金蝶」列是红色「没录」，在金蝶把 {c.code} 改成新客户再点确认。</div>
        <div className="amber-t2">· 金蝶 / 飞书历史单据里 {c.code} 名下的老记录，以后会算到接手这个号的新客户头上（对账、「成交过」的判断）。介意就不要放，让新客户排新号。</div>
        <div>· 账上还有欠款 / 预付、还有单没走完的放不了。放错了、还没人用之前可以拿回。</div>
      </div>
      <div className="field req"><label>为什么放出</label><input className="in" autoFocus value={why} placeholder="比如：不做这个生意了" onChange={(e) => setWhy(e.target.value)} /></div>
    </Modal>);
}
