// 647（Frank 12-21）：到货一条链（备货与采购 → 到货）
//   中方派人提货（选哪几批 + 提货信息：消息 / 附件 / 只是电话通知）
//   → 提货人（Roland）在物流公司：对接人、日期；他垫付的运费 / 搬运费当场记（记在他公户上，核对后从他欠公司的钱里减）
//   → 下推送货单：什么车、司机电话、Yango 上要付多少 + 截图、每批装了几箱（推送给收货人）
//   → 收货人（Joseph）：每批实收几箱 + 一张照片 + 放在哪（提几批拍几张）
//   → 付运费（Frank / 王振宇 / 汪波，从公司账户）：每付一笔自动生成流水，分类按「自动记账规则」，旁边「看流水 ›」
//   → 运费都付完 → 入库（必须先有标准箱单）→ 入库单「确认成本」：每片总物流成本中方手填（系统算的只当参考）
//   → 到货箱单：一键复制发给仓管 / 打印；货自动进「待上架」
// FOB 的批：运费是替客户垫的（记到 FOB 项目的运费账上，向客户收回），不摊进成本；FOB 借过本地的货，到货先还。
import React, { useEffect, useMemo, useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Modal, Drawer, Info, Pill, Choice, PhotoInput, LazyThumb, Thumb, DatePicker, ConfirmBtn, MoneyIn } from '../components/ui.jsx';
import { OptChoice } from '../components/Opts.jsx';
import Grid from '../components/Grid.jsx';
import SumBar from '../components/SumBar.jsx';
import { MoveLink, PostRulesButton } from '../components/PostRules.jsx';
import { BoxEntryModal, ArrivalSheetModal } from '../components/BoxSheet.jsx';
import { GrnCostModal } from '../components/GrnCost.jsx';
import { hasAny } from '../lib/domain.js';
import { money, qty, dDate, dt, today, friendlyError } from '../lib/format.js';

const N = (v) => Number(v || 0);
export const ARR_STEPS = [['assigned', '派单'], ['picking', '提货'], ['dispatched', '在路上'], ['received', '已收货'], ['paid', '运费付完'], ['stocked', '已入库']];
const ST = { assigned: ['等提货', 'amber'], picking: ['在物流公司', 'amber'], dispatched: ['在路上', 'blue'], received: ['等付运费', 'amber'], paid: ['等入库', 'amber'], stocked: ['已入库', 'green'], cancelled: ['作废', 'red'] };
const KIND = { intl: '国际物流费', local: '本地物流费（车）', handling: '搬运 / 帮忙费' };
const PURPOSE = { local: ['本地备货', 'blue'], fob: ['FOB', 'amber'], mixed: ['混装', 'amber'], supplies: ['物资', 'gray'], unknown: ['待定', 'gray'] };
const VEHICLES = ['Yango 摩托', 'Yango 小车', 'Yango 货车', '其他车', '自己带回'];
const isSelf = (v) => /(自己|自有|带回)/.test(v || '');

export const arrListSql = `
select a.id, a.no, a.status, a.picker_emp, a.receiver_emp, a.pickup_info, a.pickup_by_phone, jsonb_array_length(a.pickup_files) as n_files,
  a.contact, a.contact_phone, a.picked_on, a.vehicle, a.driver_phone, a.vehicle_amount, a.vehicle_payer, a.dispatched_at, a.received_at, a.fees_done_at, a.fees_note, a.stocked_at,
  a.note, a.cancel_note, a.created_at, pe.short_name as picker, re.short_name as receiver,
  (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'po_id', l.po_id, 'po_no', po.po_no, 'purpose', po.purpose, 'batch', po.batch_name, 'fob_project_id', po.fob_project_id,
      'fob_customer', (select c.name from app.fob_projects f join app.customers c on c.id = f.customer_id where f.id = po.fob_project_id),
      'boxes_expected', l.boxes_expected, 'pcs_expected', l.pcs_expected, 'boxes_loaded', l.boxes_loaded, 'boxes_got', l.boxes_got, 'has_photo', l.photo is not null,
      'bin_hint', l.bin_hint, 'got_at', l.got_at, 'receipt_id', l.receipt_id, 'grn_no', (select g.grn_no from app.po_receipts g where g.id = l.receipt_id),
      'transit_boxes', (select count(distinct b.box_no) from app.po_boxes b where b.po_id = l.po_id and b.status = 'transit'),
      'transit_pcs', (select coalesce(sum(b.qty), 0) from app.po_boxes b where b.po_id = l.po_id and b.status = 'transit')) order by l.sort), '[]')
   from app.arrival_lots l join app.purchase_orders po on po.id = l.po_id where l.arrival_id = a.id) as lots
from app.arrivals a left join app.employees pe on pe.id = a.picker_emp left join app.employees re on re.id = a.receiver_emp
where a.org_id = $1 order by a.created_at desc limit 300`;

function useMe() {
  const { org, role } = useApp();
  return useData(() => call(role, `select app.current_employee($1) as e`, [org]).then((r) => r[0]?.e || null).catch(() => null), [org]).data;
}
function useStaff() {
  const { org } = useApp();
  return useData(() => q(`select id, short_name, sys_role from app.employees where org_id = $1 and deleted_at is null and coalesce(active, true) order by short_name`, [org]).catch(() => []), [org]).data || [];
}

export default function Arrivals() {
  const { org, role, tick } = useApp();
  const me = useMe();
  const { data } = useData(() => q(arrListSql, [org]), [org, tick]);
  const [open, setOpen] = useState(() => { try { const x = sessionStorage.getItem('la9s.arr.open'); sessionStorage.removeItem('la9s.arr.open'); return x; } catch { return null; } });
  const [mk, setMk] = useState(() => { try { const x = sessionStorage.getItem('la9s.arr.new'); sessionStorage.removeItem('la9s.arr.new'); return x ? JSON.parse(x) : null; } catch { return null; } });
  const [f, setF] = useState('live');
  useEffect(() => { const h = () => { try { const x = sessionStorage.getItem('la9s.arr.open'); if (x) { sessionStorage.removeItem('la9s.arr.open'); setOpen(x); } } catch { /* */ } }; window.addEventListener('la9s:arr', h); return () => window.removeEventListener('la9s:arr', h); }, []);
  const rows = data || [];
  const boss = hasAny(role, ['admin', 'manager']);
  const mine = (a) => a.picker_emp === me || a.receiver_emp === me;
  const live = rows.filter((a) => !['stocked', 'cancelled'].includes(a.status));
  const shown = f === 'live' ? live : f === 'mine' ? rows.filter(mine) : f === 'all' ? rows : rows.filter((a) => a.status === f);
  const cnt = (s) => rows.filter((a) => a.status === s).length;
  const cols = [
    { key: 'no', label: '到货单', w: 150, render: (a) => <button type="button" className="linkbtn mono" onClick={() => setOpen(a.id)}>{a.no}</button> },
    { key: 'status', label: '到哪一步', w: 110, value: (a) => ST[a.status]?.[0], render: (a) => <Pill tone={ST[a.status]?.[1]}>{ST[a.status]?.[0]}</Pill> },
    { key: 'lots', label: '哪几批', w: 260, value: (a) => a.lots.map((l) => l.po_no).join(' / '),
      render: (a) => <span className="cell2"><span className="cell2-a">{a.lots.map((l) => l.po_no).join(' / ')}</span><span className="cell2-b">{a.lots.map((l) => (l.purpose === 'fob' ? `FOB·${l.fob_customer || '?'}` : PURPOSE[l.purpose]?.[0] || '本地')).join(' / ')}</span></span> },
    { key: 'boxes', label: '箱数 应到 / 装车 / 实收', w: 170, value: (a) => a.lots.reduce((t, l) => t + N(l.boxes_expected), 0),
      render: (a) => { const e = a.lots.reduce((t, l) => t + N(l.boxes_expected), 0), ld = a.lots.some((l) => l.boxes_loaded != null) ? a.lots.reduce((t, l) => t + N(l.boxes_loaded), 0) : null, g = a.lots.some((l) => l.boxes_got != null) ? a.lots.reduce((t, l) => t + N(l.boxes_got), 0) : null;
        return <span>{e || '—'} / {ld ?? '—'} / {g == null ? '—' : <b className={g !== (ld ?? e) ? 'red-t2' : ''}>{g}</b>}</span>; } },
    { key: 'picker', label: '提货人', w: 90 },
    { key: 'receiver', label: '收货人', w: 90 },
    { key: 'vehicle', label: '车', w: 150, value: (a) => [a.vehicle, a.driver_phone].filter(Boolean).join(' · ') },
    { key: 'created_at', label: '派单时间', w: 130, value: (a) => dt(a.created_at) },
  ];
  return (
    <div>
      <div className="pagehead"><h1>到货 <Info>派人提货 → 提货人下推送货单 → 收货人点箱数拍照 → 付运费（自动记流水）→ 入库（先录箱单）→ 确认成本 → 箱单发仓管。每一步谁做、做完通知谁，系统自己推。</Info></h1>
        <div className="row" style={{ gap: 6 }}>{role === 'admin' && <PostRulesButton />}{boss && <button type="button" className="btn primary" onClick={() => setMk({})}>＋ 派人提货</button>}</div></div>
      <SumBar items={[
        { k: '进行中', v: live.length, onClick: () => setF('live'), on: f === 'live' },
        me && { k: '我的', v: rows.filter((a) => mine(a) && !['stocked', 'cancelled'].includes(a.status)).length, onClick: () => setF(f === 'mine' ? 'live' : 'mine'), on: f === 'mine' },
        { k: '等提货', v: cnt('assigned') + cnt('picking'), tone: cnt('assigned') + cnt('picking') ? 'amber' : undefined, onClick: () => setF(f === 'assigned' ? 'live' : 'assigned'), on: f === 'assigned' },
        { k: '在路上', v: cnt('dispatched'), onClick: () => setF(f === 'dispatched' ? 'live' : 'dispatched'), on: f === 'dispatched' },
        { k: '等付运费', v: cnt('received'), tone: cnt('received') ? 'amber' : undefined, onClick: () => setF(f === 'received' ? 'live' : 'received'), on: f === 'received' },
        { k: '等入库', v: cnt('paid'), tone: cnt('paid') ? 'amber' : undefined, onClick: () => setF(f === 'paid' ? 'live' : 'paid'), on: f === 'paid' },
        { k: '全部', v: rows.length, onClick: () => setF(f === 'all' ? 'live' : 'all'), on: f === 'all' }]} />
      {!data ? <div className="empty">加载中…</div> : <div className="card"><Grid id="arrivals" rows={shown} columns={cols} onRowClick={(a) => setOpen(a.id)} empty={f === 'live' ? '没有在进行的到货。货到港了：点右上角「＋ 派人提货」' : '没有'} /></div>}
      {mk && <ArrivalNew preset={mk} onClose={() => setMk(null)} onDone={(id) => { setMk(null); setOpen(id); }} />}
      {open && <ArrivalDrawer id={open} me={me} onClose={() => setOpen(null)} />}
    </div>);
}

// ───────── 派人提货 ─────────
export function ArrivalNew({ preset, onClose, onDone }) {
  const { org, role, toast, refresh } = useApp();
  const staff = useStaff();
  const { data } = useData(async () => {
    const [pos, [fl]] = await Promise.all([
      q(`select p.id, p.po_no, p.purpose, p.batch_name, p.eta, p.arrived_on, p.boxes, p.forwarder, p.warehouse_nos,
          (select sum(greatest(l.qty - l.qty_received - l.closed_qty, 0)) from app.po_lines l where l.po_id = p.id) as left_pcs,
          (select count(distinct b.box_no) from app.po_boxes b where b.po_id = p.id and b.status = 'transit') as transit_boxes,
          (select c.name from app.fob_projects f join app.customers c on c.id = f.customer_id where f.id = p.fob_project_id) as fob_customer,
          exists (select 1 from app.arrival_lots l join app.arrivals a on a.id = l.arrival_id where l.po_id = p.id and l.receipt_id is null and a.status not in ('stocked', 'cancelled')) as busy
        from app.purchase_orders p where p.org_id = $1 and p.status = 'open' order by coalesce(p.arrived_on, p.eta, p.ordered_on) desc nulls last`, [org]),
      q(`select value from app.org_settings where org_id = $1 and key = 'arrival_flow'`, [org])]);
    return { pos: pos.filter((p) => N(p.left_pcs) > 0), flow: fl?.value || {} };
  }, [org]);
  const [sel, setSel] = useState(() => new Set(preset?.po ? [preset.po] : []));
  const [boxes, setBoxes] = useState({});
  const [pk, setPk] = useState(''); const [rc, setRc] = useState('');
  const [info, setInfo] = useState(''); const [files, setFiles] = useState([]); const [phone, setPhone] = useState(false); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  const [qs, setQs] = useState('');
  useEffect(() => { if (data?.flow) { setPk((x) => x || data.flow.picker || ''); setRc((x) => x || data.flow.receiver || ''); } }, [data]);
  if (!data) return <Modal title="派人提货" onClose={onClose}><div className="muted small">读取中…</div></Modal>;
  const list = data.pos.filter((p) => !qs || `${p.po_no} ${p.batch_name || ''} ${(p.warehouse_nos || []).join(' ')} ${p.fob_customer || ''}`.toLowerCase().includes(qs.toLowerCase()));
  const pick = [...sel].map((id) => data.pos.find((p) => p.id === id)).filter(Boolean);
  const go = async () => {
    setBusy(true);
    try {
      const [{ id }] = await call(role, `select app.arrival_create($1,$2) as id`, [org, JSON.stringify({ picker_emp: pk, receiver_emp: rc || null, info, files, by_phone: phone, note,
        pos: pick.map((p) => ({ po_id: p.id, boxes: boxes[p.id] || '' })) })]);
      if (pk !== data.flow.picker || rc !== data.flow.receiver) call(role, `select app.set_org_setting($1,'arrival_flow',$2)`, [org, JSON.stringify({ picker: pk, receiver: rc })]).catch(() => {});
      toast('提货任务派出去了，提货人手机上会收到提醒'); refresh(); onDone(id);
    } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  const miss = [!pick.length && '提哪几批', !pk && '谁去提', !info.trim() && !files.length && !phone && '提货信息'].filter(Boolean);
  return (
    <Modal wide title="派人提货" onClose={onClose} footer={<>{miss.length > 0 && <span className="why">还差：{miss.join('、')}</span>}<span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button>
      <button type="button" className="btn primary" disabled={busy || miss.length > 0} onClick={go}>派出去</button></>}>
      <div className="stack">
        <div className="field req"><label>提哪几批（采购单）<Info>只列还没收完的采购单。已经在别的到货单里、还没入库的灰着。一车拉几批就勾几批。</Info></label>
          <input className="in" placeholder="搜单号 / 批次 / 入仓号 / FOB 客户" value={qs} onChange={(e) => setQs(e.target.value)} style={{ marginBottom: 6 }} />
          <div className="tscroll" style={{ maxHeight: 260 }}><table className="t"><thead><tr><th style={{ width: 30 }} /><th>采购单</th><th>用途</th><th>到港 / 预计</th><th style={{ textAlign: 'right' }}>还没到</th><th style={{ width: 90 }}>这次几箱</th></tr></thead>
            <tbody>{list.map((p) => <tr key={p.id} className={p.busy ? 'muted' : ''}>
              <td><input type="checkbox" disabled={p.busy} checked={sel.has(p.id)} onChange={() => { const s = new Set(sel); s.has(p.id) ? s.delete(p.id) : s.add(p.id); setSel(s); }} /></td>
              <td><b className="mono">{p.po_no}</b>{p.batch_name && <span className="small muted"> · {p.batch_name}</span>}{p.busy && <Pill tone="gray">已在别的到货单</Pill>}</td>
              <td>{p.purpose === 'fob' ? <Pill tone="amber">FOB · {p.fob_customer || '没挂客户'}</Pill> : <Pill tone={PURPOSE[p.purpose]?.[1]}>{PURPOSE[p.purpose]?.[0] || '待定'}</Pill>}</td>
              <td className="small">{p.arrived_on ? `${dDate(p.arrived_on)} 到港` : p.eta ? `预计 ${dDate(p.eta)}` : '—'}</td>
              <td style={{ textAlign: 'right' }}>{qty(p.left_pcs)} 片{N(p.transit_boxes) ? ` · ${p.transit_boxes} 箱` : p.boxes ? ` · ${p.boxes} 箱` : ''}</td>
              <td>{sel.has(p.id) && <input className="in" inputMode="numeric" style={{ width: 70 }} placeholder={String(N(p.transit_boxes) || p.boxes || '')} value={boxes[p.id] || ''} onChange={(e) => setBoxes({ ...boxes, [p.id]: e.target.value.replace(/\D/g, '') })} />}</td></tr>)}
              {!list.length && <tr><td colSpan={6} className="empty">没有还没收完的采购单</td></tr>}</tbody></table></div></div>
        <div className="grid2">
          <div className="field req"><label>谁去提货</label><OptChoice optKey="emp_list" title="员工名单" data value={pk} onChange={setPk} options={staff.map((e) => [e.id, e.short_name])} /></div>
          <div className="field"><label>谁收货（推送给他）</label><OptChoice optKey="emp_list" title="员工名单" data value={rc} onChange={setRc} options={staff.map((e) => [e.id, e.short_name])} placeholder="不选 = 仓库的人都能收" /></div>
        </div>
        <div className="field req"><label>提货信息 <Info>物流公司发的消息直接粘进来；有提货单 / 截图就传附件；物流公司只是打电话说的，勾「电话通知」再写两句。三样至少给一样。</Info></label>
          <textarea className="in" rows={4} value={info} onChange={(e) => setInfo(e.target.value)} placeholder="把物流公司发的提货消息粘在这里（地址、入仓号、联系人、要带什么…）" />
          <div className="row" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {files.map((x, i) => <span key={i} className="row" style={{ gap: 2 }}><Thumb src={x} size={36} label="提货附件" /><button type="button" className="close-x" onClick={() => setFiles(files.filter((_, j) => j !== i))}>×</button></span>)}
            <PhotoInput value="" onChange={(v) => v && setFiles([...files, v])} label="＋ 附件 / 截图" camera={false} />
            <label className="row small" style={{ gap: 4 }}><input type="checkbox" checked={phone} onChange={(e) => setPhone(e.target.checked)} />物流公司电话通知的</label></div></div>
        <div className="field"><label>备注</label><input className="in" value={note} onChange={(e) => setNote(e.target.value)} placeholder="例：今天下午 3 点前去" /></div>
      </div>
    </Modal>);
}

// ───────── 一张到货单 ─────────
function ArrivalDrawer({ id, me, onClose }) {
  const { org, role, toast, refresh, tick } = useApp();
  const { data } = useData(async () => {
    const [list, fees, files] = await Promise.all([
      q(arrListSql.replace('where a.org_id = $1 order by a.created_at desc limit 300', 'where a.id = $1'), [id]),
      q(`select f.id, f.lot_id, f.kind, f.amount, f.currency, f.amount_xof, f.payer, f.status, f.payee, f.note, f.on_date, f.move_id, f.created_at, (f.proof is not null) as has_proof,
            he.short_name as holder, pe.short_name as paid_by, ac.name as account
          from app.arrival_fees f left join app.employees he on he.id = f.holder_emp left join app.employees pe on pe.id = f.paid_by_emp left join app.cash_accounts ac on ac.id = f.account_id
          where f.arrival_id = $1 order by f.created_at`, [id]).catch(() => []),
      q(`select pickup_files from app.arrivals where id = $1`, [id]).then((r) => r[0]?.pickup_files || []).catch(() => [])]);
    return { a: list[0], fees, files };
  }, [id, tick]);
  const [m, setM] = useState(null);
  if (!data) return <Drawer title="到货单" onClose={onClose}><div className="muted small">读取中…</div></Drawer>;
  const { a, fees, files } = data;
  if (!a) return <Drawer title="到货单" onClose={onClose}><div className="empty">这张到货单不在了</div></Drawer>;
  const boss = hasAny(role, ['admin', 'manager']); const fin = hasAny(role, ['admin', 'finance']);
  const iPick = a.picker_emp === me || boss; const iRecv = a.receiver_emp === me || hasAny(role, ['admin', 'manager', 'picker']);
  const cur = ARR_STEPS.findIndex(([k]) => k === a.status);
  const act = async (msg, sql, p) => { try { await call(role, sql, p); toast(msg); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  const live = fees.filter((f) => f.status !== 'void');
  const toPay = live.filter((f) => f.status === 'to_pay');
  const totXof = live.filter((f) => f.status === 'paid').reduce((t, f) => t + N(f.amount_xof), 0);
  const lotName = (lid) => (lid ? a.lots.find((l) => l.id === lid)?.po_no || '?' : '整车');
  return (
    <Drawer title={<span className="row" style={{ gap: 8 }}>到货单 <span className="mono">{a.no}</span><Pill tone={ST[a.status]?.[1]}>{ST[a.status]?.[0]}</Pill></span>} onClose={onClose}
      actions={<>{a.lots.some((l) => l.receipt_id || N(l.transit_boxes)) && <button type="button" className="btn sm" style={{ whiteSpace: 'nowrap' }} onClick={() => setM({ t: 'sheet' })}>箱单</button>}
        {role === 'admin' && !['stocked', 'cancelled'].includes(a.status) && <button type="button" className="btn sm ghost" onClick={() => setM({ t: 'cancel' })}>作废</button>}</>}>
      {a.status !== 'cancelled' && <div className="flowline" style={{ marginBottom: 12 }}>{ARR_STEPS.map(([k, l], i) => <span key={k} className={`fl ${i <= cur ? 'done' : i === cur + 1 ? 'cur' : ''}`}>{i <= cur ? '✓ ' : `${i + 1} `}{l}</span>)}</div>}
      {a.status === 'cancelled' && <div className="banner warn">作废了：{a.cancel_note}</div>}

      {/* 1 提货信息 + 提货人 */}
      <section className="card card-b" style={{ marginBottom: 12 }}>
        <div className="row between"><h3 style={{ margin: 0 }}>① 提货</h3><span className="small muted">提货人 <b>{a.picker || '—'}</b> · 收货人 <b>{a.receiver || '仓库的人'}</b>
          {boss && !['stocked', 'cancelled'].includes(a.status) && <button type="button" className="linkbtn small" onClick={() => setM({ t: 'people' })}> 换人</button>}</span></div>
        <div className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 6 }}>{a.pickup_info || (a.pickup_by_phone ? '物流公司电话通知的' : '—')}{a.pickup_by_phone && a.pickup_info && <Pill tone="gray">也有电话通知</Pill>}</div>
        {files.length > 0 && <div className="row" style={{ gap: 6, marginTop: 6 }}>{files.map((x, i) => <Thumb key={i} src={x} size={44} label="提货附件" group={`arrf-${a.id}`} />)}</div>}
        {a.contact && <div className="small" style={{ marginTop: 6 }}>物流公司对接人：<b>{a.contact}</b>{a.contact_phone && ` · ${a.contact_phone}`}{a.picked_on && ` · ${dDate(a.picked_on)} 提货`}</div>}
        {['assigned', 'picking'].includes(a.status) && iPick && <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn sm" onClick={() => setM({ t: 'pickup' })}>{a.contact ? '改对接人 / 日期' : '到了物流公司：填对接人'}</button>
          <button type="button" className="btn sm" onClick={() => setM({ t: 'fee', holder: true })}>＋ 我垫付了一笔（搬运 / 帮忙 / 车费）</button>
          <button type="button" className="btn sm primary" disabled={!a.contact} title={!a.contact ? '先填物流公司对接人' : ''} onClick={() => setM({ t: 'dispatch' })}>装好车了 → 下推送货单</button></div>}
      </section>

      {/* 2 送货单 */}
      {a.dispatched_at && <section className="card card-b" style={{ marginBottom: 12 }}>
        <h3 style={{ margin: 0 }}>② 送货单</h3>
        <div className="small" style={{ marginTop: 6 }}>{a.vehicle}{a.driver_phone && <> · 司机 <a href={`tel:${a.driver_phone}`}>{a.driver_phone}</a></>}{N(a.vehicle_amount) > 0 && <> · 车费 <b>{money(a.vehicle_amount)}</b>（{a.vehicle_payer === 'holder' ? `${a.picker} 已付` : '到了公司付'}）</>} · {dt(a.dispatched_at)} 出发</div>
      </section>}

      {/* 3 收货：每批一张卡 */}
      <section className="card card-b" style={{ marginBottom: 12 }}>
        <h3 style={{ margin: 0 }}>③ 收货（每批：实收几箱 · 一张照片 · 放在哪）</h3>
        <div className="stack" style={{ marginTop: 8 }}>{a.lots.map((l) => <LotCard key={l.id} a={a} l={l} canRecv={iRecv && ['dispatched', 'received'].includes(a.status) && !l.receipt_id} />)}</div>
      </section>

      {/* 4 运费 */}
      {(fin || live.some((f) => f.holder)) && <section className="card card-b" style={{ marginBottom: 12 }}>
        <div className="row between"><h3 style={{ margin: 0 }}>④ 运费 <span className="small muted">已付 {money(totXof)} XOF{toPay.length ? ` · 还有 ${toPay.length} 笔应付没付` : ''}</span></h3>
          {fin && !['stocked', 'cancelled'].includes(a.status) && <button type="button" className="btn sm" onClick={() => setM({ t: 'fee' })}>＋ 记一笔运费</button>}</div>
        <div className="tscroll" style={{ marginTop: 6 }}><table className="t"><thead><tr><th>哪种</th><th>哪批</th><th style={{ textAlign: 'right' }}>金额</th><th>谁付的</th><th>状态</th><th /></tr></thead>
          <tbody>{fees.map((f) => <tr key={f.id} className={f.status === 'void' ? 'muted' : ''}>
            <td>{KIND[f.kind]}{f.payee && <div className="small muted">{f.payee}{f.note ? ` · ${f.note}` : ''}</div>}</td><td>{lotName(f.lot_id)}</td>
            <td style={{ textAlign: 'right' }}><b>{money(f.amount, f.currency)}</b> {f.currency}{f.currency !== 'XOF' && <div className="small muted">≈ {money(f.amount_xof)} XOF</div>}</td>
            <td className="small">{f.payer === 'holder' ? `${f.holder} 垫付` : f.status === 'to_pay' ? '公司（还没付）' : `${f.paid_by || ''} · ${f.account || ''}`}</td>
            <td>{f.status === 'void' ? <Pill tone="red">作废</Pill> : f.status === 'to_pay' ? <Pill tone="amber">应付没付</Pill> : <Pill tone="green">已付</Pill>}</td>
            <td><div className="row" style={{ gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>{f.status === 'to_pay' && fin && <button type="button" className="btn sm primary" onClick={() => setM({ t: 'pay', f })}>付掉</button>}
              <MoveLink id={f.move_id} />
              {f.status !== 'void' && role === 'admin' && a.status !== 'stocked' && <button type="button" className="linkbtn small" onClick={() => setM({ t: 'void', f })}>作废</button>}</div></td></tr>)}
            {!fees.length && <tr><td colSpan={6} className="empty">还没有运费</td></tr>}</tbody></table></div>
        {a.status === 'received' && fin && <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn primary" disabled={toPay.length > 0} title={toPay.length ? '还有应付没付的，先付掉' : ''} onClick={() => setM({ t: 'done' })}>运费都付完了 → 可以入库</button>
          <span className="small muted">国际物流费、提货车费、搬运费都记在这里；这车没有运费也点，写一句原因。</span></div>}
        {a.fees_done_at && <div className="small muted" style={{ marginTop: 6 }}>✓ {dt(a.fees_done_at)} 确认运费付完{a.fees_note ? `（${a.fees_note}）` : ''}</div>}
      </section>}

      {/* 5 入库 */}
      {['paid', 'stocked'].includes(a.status) && <section className="card card-b" style={{ marginBottom: 12 }}>
        <h3 style={{ margin: 0 }}>⑤ 入库 → 确认成本</h3>
        <div className="stack" style={{ marginTop: 8 }}>{a.lots.map((l) => <div key={l.id} className="row between" style={{ gap: 8, flexWrap: 'wrap', borderBottom: '1px solid var(--line, #eef0f4)', paddingBottom: 6 }}>
          <span><b className="mono">{l.po_no}</b> {l.purpose === 'fob' ? <Pill tone="amber">FOB · {l.fob_customer || '?'}</Pill> : <Pill tone="blue">{PURPOSE[l.purpose]?.[0] || '本地'}</Pill>}
            <span className="small muted"> 实收 {l.boxes_got ?? '—'} 箱 · 箱单 {l.receipt_id ? '已入库' : N(l.transit_boxes) ? `${l.transit_boxes} 箱 ${qty(l.transit_pcs)} 片` : '还没录'}</span></span>
          <span className="row" style={{ gap: 6 }}>
            {!l.receipt_id && hasAny(role, ['admin', 'manager', 'cn_support', 'sales_manager']) && <button type="button" className="btn sm" onClick={() => setM({ t: 'boxes', l })}>{N(l.transit_boxes) ? '改箱单' : '录箱单'}</button>}
            {!l.receipt_id && boss && <button type="button" className="btn sm primary" disabled={!N(l.transit_boxes)} title={!N(l.transit_boxes) ? '先录箱单' : ''} onClick={() => setM({ t: 'stock', l })}>入库</button>}
            {l.receipt_id && <span className="small">✓ {l.grn_no}</span>}
            {l.receipt_id && role === 'admin' && <button type="button" className="btn sm primary" onClick={() => setM({ t: 'cost', l })}>确认成本</button>}</span></div>)}</div>
        {a.status === 'stocked' && <div className="small muted" style={{ marginTop: 6 }}>✓ 全部入库，货在「库存与库位 → 待上架」。把箱单发给仓管，他按箱单上架。</div>}
      </section>}

      {m?.t === 'pickup' && <PickupModal a={a} onClose={() => setM(null)} />}
      {m?.t === 'dispatch' && <DispatchModal a={a} onClose={() => setM(null)} />}
      {m?.t === 'fee' && <FeeModal a={a} holder={m.holder} onClose={() => setM(null)} />}
      {m?.t === 'pay' && <PayModal f={m.f} onClose={() => setM(null)} />}
      {m?.t === 'boxes' && <BoxEntryModal po={{ id: m.l.po_id, po_no: m.l.po_no }} onClose={() => setM(null)} onDone={refresh} />}
      {m?.t === 'stock' && <StockInModal a={a} l={m.l} onClose={() => setM(null)} />}
      {m?.t === 'cost' && <GrnCostModal grn={{ id: m.l.receipt_id, grn_no: m.l.grn_no }} onClose={() => setM(null)} />}
      {m?.t === 'sheet' && <ArrivalSheetModal arrival={a} onClose={() => setM(null)} />}
      {m?.t === 'people' && <PeopleModal a={a} onClose={() => setM(null)} />}
      {m?.t === 'void' && <ReasonModal title={`作废这笔运费（${KIND[m.f.kind]} ${money(m.f.amount, m.f.currency)}）`} body="垫付 / 还没核对的那笔流水一起作废；已经记进账户的不让作废，要先在资金账户冲掉。" onClose={() => setM(null)}
        onOk={(r) => act('运费作废了', `select app.arrival_fee_void($1,$2)`, [m.f.id, r]).then(() => setM(null))} />}
      {m?.t === 'done' && <ReasonModal title="运费都付完了？" body={`确认以后才能入库。已付 ${money(totXof)} XOF。${live.some((f) => f.status === 'paid') ? '' : '一笔运费都没记 —— 写一句原因（例：自己带回，没有车费）。'}`} optional={live.some((f) => f.status === 'paid')}
        onClose={() => setM(null)} onOk={(r) => act('运费确认完了，可以入库', `select app.arrival_fees_done($1,$2)`, [a.id, r || null]).then(() => setM(null))} />}
      {m?.t === 'cancel' && <ReasonModal title="作废这张到货单" body="还没入库、运费没记进账户的才能作废。垫付 / 等批的流水一起作废。" onClose={() => setM(null)}
        onOk={(r) => act('到货单作废了', `select app.arrival_cancel($1,$2)`, [a.id, r]).then(() => { setM(null); onClose(); })} />}
    </Drawer>);
}

function LotCard({ a, l, canRecv }) {
  const { role, toast, refresh } = useApp();
  const [n, setN] = useState(''); const [photo, setPhoto] = useState(''); const [bin, setBin] = useState(''); const [busy, setBusy] = useState(false); const [edit, setEdit] = useState(false);
  const should = l.boxes_loaded ?? l.boxes_expected;
  const done = l.boxes_got != null;
  const go = async () => {
    setBusy(true);
    try { await call(role, `select app.arrival_receive_lot($1,$2)`, [l.id, JSON.stringify({ boxes: N(n === '' ? should : n), photo, bin })]); toast(`${l.po_no} 收好了`); setEdit(false); refresh(); }
    catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  const diff = done && should != null && N(l.boxes_got) !== N(should);
  return (
    <div className={`arr-lot ${diff ? 'bad' : done ? 'ok' : ''}`}>
      <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
        <span><b className="mono">{l.po_no}</b> {l.purpose === 'fob' ? <Pill tone="amber">FOB · {l.fob_customer || '没挂客户'} · 客户的货</Pill> : <Pill tone="blue">{PURPOSE[l.purpose]?.[0] || '本地备货'}</Pill>}</span>
        <span className="small">应到 <b>{l.boxes_expected ?? '—'}</b> 箱{l.boxes_loaded != null && <> · 装车 <b>{l.boxes_loaded}</b></>}{done && <> · 实收 <b className={diff ? 'red-t2' : ''}>{l.boxes_got}</b></>}</span></div>
      {done && !edit && <div className="row" style={{ gap: 8, marginTop: 6, alignItems: 'center' }}>
        {diff ? <Pill tone="red">箱数对不上，中方会看</Pill> : <Pill tone="green">✓ 收好了</Pill>}
        <span className="small">放在 <b>{l.bin_hint}</b> · {dt(l.got_at)}</span>
        <LazyThumb has={l.has_photo} load={() => q(`select photo from app.arrival_lots where id = $1`, [l.id]).then((r) => r[0]?.photo)} label="收货照片" />
        {canRecv && <button type="button" className="linkbtn small" onClick={() => { setN(String(l.boxes_got)); setBin(l.bin_hint || ''); setEdit(true); }}>改</button>}</div>}
      {canRecv && (!done || edit) && <div className="stack" style={{ marginTop: 8, gap: 8 }}>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="field req" style={{ width: 120 }}><label>实收几箱</label><input className="in" inputMode="numeric" value={n} placeholder={should == null ? '' : String(should)} onChange={(e) => setN(e.target.value.replace(/\D/g, ''))} /></div>
          <div className="field req" style={{ minWidth: 180, flex: 1 }}><label>放在哪</label><input className="in" value={bin} onChange={(e) => setBin(e.target.value)} placeholder={l.purpose === 'fob' ? 'FOB 区' : '待上架区 / 库位'} />
            <div className="row" style={{ gap: 4, marginTop: 4 }}>{(l.purpose === 'fob' ? ['FOB 区'] : ['待上架区']).map((x) => <button type="button" key={x} className="chip sm" onClick={() => setBin(x)}>{x}</button>)}</div></div>
        </div>
        <div className="field req"><label>这一批拍一张照片（箱子 + 箱号）</label><PhotoInput value={photo} onChange={setPhoto} label="拍照" /></div>
        <div className="row" style={{ gap: 6 }}><button type="button" className="btn primary" disabled={busy || !photo || !bin.trim()} onClick={go}>这一批收好了</button>
          {n !== '' && should != null && N(n) !== N(should) && <Pill tone="red">比装车的{N(n) < N(should) ? '少' : '多'} {Math.abs(N(n) - N(should))} 箱</Pill>}
          {edit && <button type="button" className="btn" onClick={() => setEdit(false)}>不改了</button>}</div>
      </div>}
      {!canRecv && !done && <div className="small muted" style={{ marginTop: 4 }}>{a.status === 'dispatched' ? '在路上，等收货人点数' : '送货单还没下推'}</div>}
    </div>);
}

function PickupModal({ a, onClose }) {
  const { role, toast, refresh } = useApp();
  const [f, setF] = useState({ contact: a.contact || '', contact_phone: a.contact_phone || '', picked_on: a.picked_on || today() });
  const go = async () => { try { await call(role, `select app.arrival_pickup($1,$2)`, [a.id, JSON.stringify(f)]); toast('记好了'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title="在物流公司" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!f.contact.trim()} onClick={go}>保存</button></>}>
      <div className="stack">
        <div className="field req"><label>物流公司对接人</label><input className="in" value={f.contact} onChange={(e) => setF({ ...f, contact: e.target.value })} /></div>
        <div className="grid2">
          <div className="field"><label>对接人电话</label><input className="in" inputMode="tel" value={f.contact_phone} onChange={(e) => setF({ ...f, contact_phone: e.target.value })} /></div>
          <div className="field"><label>提货日期</label><DatePicker value={f.picked_on} onChange={(v) => setF({ ...f, picked_on: v })} /></div></div>
      </div>
    </Modal>);
}

function DispatchModal({ a, onClose }) {
  const { role, toast, refresh } = useApp();
  const [f, setF] = useState({ vehicle: '', driver_phone: '', amount: '', shot: '', payer: 'company' });
  const [bx, setBx] = useState(() => Object.fromEntries(a.lots.map((l) => [l.id, String(l.boxes_expected ?? '')])));
  const [busy, setBusy] = useState(false);
  const self = isSelf(f.vehicle);
  const nm = (v) => (String(v || '').startsWith('x:') ? String(v).slice(2) : v);
  const miss = [!f.vehicle && '用什么车', !self && !f.driver_phone.trim() && '司机电话', !self && !(N(f.amount) > 0) && '车费', !self && !f.shot && 'Yango 截图', a.lots.some((l) => bx[l.id] === '') && '每批装了几箱'].filter(Boolean);
  const go = async () => {
    setBusy(true);
    try {
      await call(role, `select app.arrival_dispatch($1,$2)`, [a.id, JSON.stringify({ ...f, vehicle: nm(f.vehicle), lots: a.lots.map((l) => ({ lot_id: l.id, boxes: bx[l.id] })) })]);
      toast('送货单下推了，收货人手机上会收到提醒'); refresh(); onClose();
    } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  return (
    <Modal title="下推送货单" onClose={onClose} footer={<>{miss.length > 0 && <span className="why">还差：{miss.join('、')}</span>}<span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={busy || miss.length > 0} onClick={go}>下推送货单</button></>}>
      <div className="stack">
        <div className="field req"><label>用什么车</label><OptChoice optKey="arr_vehicle" title="提货用的车" value={f.vehicle} onChange={(v) => setF({ ...f, vehicle: v })} options={VEHICLES} /></div>
        {!self && <>
          <div className="grid2">
            <div className="field req"><label>司机电话</label><input className="in" inputMode="tel" value={f.driver_phone} onChange={(e) => setF({ ...f, driver_phone: e.target.value })} /></div>
            <div className="field req"><label>车费（Yango 上要付多少，西法）</label><MoneyIn className="in" inputMode="numeric" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/\D/g, '') })} /></div></div>
          <div className="field req"><label>车费谁付</label><Choice flat value={f.payer} onChange={(v) => setF({ ...f, payer: v })} options={[['company', '到了公司付'], ['holder', '我已经付了（垫付）']]} /></div>
          <div className="field req"><label>Yango 截图（司机 / 车牌 / 金额）</label><PhotoInput value={f.shot} onChange={(v) => setF({ ...f, shot: v })} label="截图" camera={false} /></div>
        </>}
        <div className="field req"><label>每批装了几箱</label>
          {a.lots.map((l) => <div key={l.id} className="row" style={{ gap: 8, alignItems: 'center', marginBottom: 4 }}><span className="mono" style={{ minWidth: 150 }}>{l.po_no}</span>
            <input className="in" inputMode="numeric" style={{ width: 80 }} value={bx[l.id]} onChange={(e) => setBx({ ...bx, [l.id]: e.target.value.replace(/\D/g, '') })} /> 箱
            <span className="small muted">应到 {l.boxes_expected ?? '—'}</span>{bx[l.id] !== '' && l.boxes_expected != null && N(bx[l.id]) !== N(l.boxes_expected) && <Pill tone="amber">和应到的不一样</Pill>}</div>)}</div>
        {f.payer === 'holder' && !self && <div className="hint">记在你的公户上，中方核对后从你欠公司的钱里减。</div>}
      </div>
    </Modal>);
}

// 记一笔运费：中方 / 财务从公司账户付；提货人垫付（holder）
function FeeModal({ a, holder, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const staff = useStaff();
  const { data: acc } = useData(() => (holder ? Promise.resolve([]) : q(`select id, name, currency from app.cash_accounts where org_id = $1 and active and not coalesce(is_public, false) order by sort nulls last, name`, [org]).catch(() => [])), [org, holder]);
  const [f, setF] = useState({ kind: holder ? 'handling' : 'intl', lot_id: '', account_id: '', amount: '', rate: '', payee: '', proof: '', note: '', paid_by_emp: '', on_date: today() });
  const [busy, setBusy] = useState(false); const [res, setRes] = useState(null);
  const ac = (acc || []).find((x) => x.id === f.account_id);
  const miss = [!(N(f.amount) > 0) && '金额', !holder && !f.account_id && '从哪个账户付', !f.proof && '凭证', ac && ac.currency !== 'XOF' && !(N(f.rate) > 0) && '汇率'].filter(Boolean);
  const go = async () => {
    setBusy(true);
    try {
      const r = (await call(role, `select app.arrival_fee_add($1,$2) as r`, [a.id, JSON.stringify({ ...f, payer: holder ? 'holder' : 'company', lot_id: f.lot_id || null })]))[0].r;
      toast(holder ? '垫付记好了，等中方核对' : '运费记好了，流水已经生成'); refresh(); setRes(r);
    } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  if (res) return (
    <Modal title="记好了" center onClose={onClose} footer={<><MoveLink id={res.move_id} className="btn" label="看这笔流水 ›" /><button type="button" className="btn primary" onClick={onClose}>好</button></>}>
      <div className="stack"><div><Pill tone="green">✓ 流水已生成</Pill> {holder ? '记在你的公户上，等中方核对。' : '分类按「自动记账规则」自动带好了。'}</div>
        <div className="small muted">点「看这笔流水」能看到带了什么分类；不对的，中方能在里面改。</div></div>
    </Modal>);
  return (
    <Modal title={holder ? '我垫付了一笔' : '记一笔运费（公司付）'} onClose={onClose} footer={<>{miss.length > 0 && <span className="why">还差：{miss.join('、')}</span>}<span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={busy || miss.length > 0} onClick={go}>记上</button></>}>
      <div className="stack">
        <div className="field req"><label>哪一种</label><Choice flat value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={Object.entries(KIND).filter(([k]) => !holder || k !== 'intl')} /></div>
        <div className="field"><label>算哪一批 <Info>整车 = 按片数分到这车的每一批（一车多批时用）。只属于某一批（例：那一批的国际物流费）就选那一批。FOB 那一批的运费是替客户垫的，自动记到客户的运费账上。</Info></label>
          <Choice flat={a.lots.length < 3} value={f.lot_id} onChange={(v) => setF({ ...f, lot_id: v })} options={[['', '整车（按片数分）'], ...a.lots.map((l) => [l.id, `${l.po_no}${l.purpose === 'fob' ? ' · FOB' : ''}`])]} /></div>
        {!holder && <div className="grid2">
          <div className="field req"><label>从哪个账户付</label><Choice value={f.account_id} onChange={(v) => setF({ ...f, account_id: v })} options={(acc || []).map((x) => [x.id, `${x.name} · ${x.currency}`])} /></div>
          <div className="field"><label>谁付的</label><OptChoice optKey="emp_list" title="员工名单" data value={f.paid_by_emp} onChange={(v) => setF({ ...f, paid_by_emp: v })} options={staff.map((e) => [e.id, e.short_name])} placeholder="不选 = 我" /></div></div>}
        <div className="grid2">
          <div className="field req"><label>金额 {holder ? 'XOF' : ac?.currency || ''}</label><MoneyIn className="in" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })} /></div>
          {ac && ac.currency !== 'XOF' ? <div className="field req"><label>汇率（1 {ac.currency} = ? 西法）</label><input className="in" inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value.replace(/[^\d.]/g, '') })} /></div>
            : <div className="field"><label>日期</label><DatePicker value={f.on_date} onChange={(v) => setF({ ...f, on_date: v })} /></div>}</div>
        <div className="field"><label>付给谁</label><input className="in" value={f.payee} onChange={(e) => setF({ ...f, payee: e.target.value })} placeholder={f.kind === 'intl' ? '物流公司' : '搬运工 / 司机'} /></div>
        <div className="field req"><label>凭证（收据 / 转账截图，现金也拍）</label><PhotoInput value={f.proof} onChange={(v) => setF({ ...f, proof: v })} invalid={!f.proof} /></div>
        <div className="field"><label>说明</label><input className="in" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></div>
        <div className="hint">{holder ? '记在你的公户上（你手里公司的钱），中方核对后从你欠公司的钱里减。' : '记上就自动生成一笔支出流水，分类按「自动记账规则」带。'}</div>
      </div>
    </Modal>);
}

function PayModal({ f, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const { data: acc } = useData(() => q(`select id, name, currency from app.cash_accounts where org_id = $1 and active and not coalesce(is_public, false) order by sort nulls last, name`, [org]).catch(() => []), [org]);
  const [x, setX] = useState({ account_id: '', proof: '', amount: String(+N(f.amount)), rate: '' });
  const [mv, setMv] = useState(null);
  const ac = (acc || []).find((y) => y.id === x.account_id);
  const go = async () => { try { const [{ m }] = await call(role, `select app.arrival_fee_pay($1,$2) as m`, [f.id, JSON.stringify(x)]); toast('付好了，流水已经生成'); refresh(); setMv(m); } catch (e) { toast(friendlyError(e), 'err'); } };
  if (mv) return <Modal title="付好了" center onClose={onClose} footer={<><MoveLink id={mv} className="btn" label="看这笔流水 ›" /><button type="button" className="btn primary" onClick={onClose}>好</button></>}><Pill tone="green">✓ 流水已生成</Pill></Modal>;
  return (
    <Modal title={`付掉：${KIND[f.kind]} ${money(f.amount)}`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!x.account_id || !x.proof || !(N(x.amount) > 0) || (ac && ac.currency !== 'XOF' && !(N(x.rate) > 0))} onClick={go}>付掉</button></>}>
      <div className="stack">
        <div className="field req"><label>从哪个账户付</label><Choice value={x.account_id} onChange={(v) => setX({ ...x, account_id: v })} options={(acc || []).map((y) => [y.id, `${y.name} · ${y.currency}`])} /></div>
        <div className="grid2"><div className="field req"><label>实付金额 {ac?.currency || ''}</label><MoneyIn className="in" inputMode="decimal" value={x.amount} onChange={(e) => setX({ ...x, amount: e.target.value.replace(/[^\d.]/g, '') })} /></div>
          {ac && ac.currency !== 'XOF' && <div className="field req"><label>汇率（1 {ac.currency} = ? 西法）</label><input className="in" inputMode="decimal" value={x.rate} onChange={(e) => setX({ ...x, rate: e.target.value.replace(/[^\d.]/g, '') })} /></div>}</div>
        <div className="field req"><label>付款凭证</label><PhotoInput value={x.proof} onChange={(v) => setX({ ...x, proof: v })} invalid={!x.proof} /></div>
      </div>
    </Modal>);
}

function StockInModal({ a, l, onClose }) {
  const { role, toast, refresh } = useApp();
  const { data: boxes } = useData(() => q(`select b.box_no, coalesce(p.model, pl.descr, pl.model) as model, b.qty from app.po_boxes b join app.po_lines pl on pl.id = b.po_line_id left join app.products p on p.id = pl.product_id where b.po_id = $1 and b.status = 'transit' order by b.box_no`, [l.po_id]), [l.po_id]);
  const [wh, setWh] = useState('LA'); const [pick, setPick] = useState(null); const [busy, setBusy] = useState(false);
  const nos = [...new Set((boxes || []).map((b) => b.box_no))];
  const match = N(l.boxes_got) === nos.length;
  const sel = pick ?? new Set(match ? nos : []);
  const go = async () => {
    setBusy(true);
    try { await call(role, `select app.arrival_stock_in($1,$2)`, [l.id, JSON.stringify({ warehouse: wh, box_nos: match && !pick ? [] : [...sel] })]); toast(`${l.po_no} 入库了，货在「待上架」`); refresh(); onClose(); }
    catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  const tog = (n) => { const s = new Set(sel); s.has(n) ? s.delete(n) : s.add(n); setPick(s); };
  return (
    <Modal wide title={`入库 · ${l.po_no}`} onClose={onClose} footer={<><span className="small muted">勾了 {sel.size} 箱 · 收货人点的 {l.boxes_got} 箱</span><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button>
      <button type="button" className="btn primary" disabled={busy || sel.size !== N(l.boxes_got)} title={sel.size !== N(l.boxes_got) ? '勾的箱数要和收货人点的一样' : ''} onClick={go}>确认入库</button></>}>
      {!boxes ? <div className="muted small">读取中…</div> : <div className="stack">
        {l.purpose === 'fob' ? <div className="hint hi"><Pill tone="amber">FOB · {l.fob_customer || '?'}</Pill> 进 FOB 仓，不进本地可售；这一批分到的运费记到客户的运费账上（代垫，不进成本）。FOB 借过本地的货，自动先还回本地。</div>
          : <div className="field req"><label>进哪个仓（货权）</label><Choice flat value={wh} onChange={setWh} options={[['LA', 'LA 仓'], ['9S', '9S 仓']]} /></div>}
        {match ? <div className="small"><Pill tone="green">箱数对上了</Pill> 箱单在途 {nos.length} 箱 = 收货人点的 {l.boxes_got} 箱，全部入库。</div>
          : <div className="banner warn">箱单在途 {nos.length} 箱，收货人点的是 {l.boxes_got} 箱 —— 勾一下到了哪几箱（没到的留在在途）。</div>}
        <div className="tscroll" style={{ maxHeight: 360 }}><table className="t"><thead><tr><th style={{ width: 30 }} /><th>箱号</th><th>装的</th></tr></thead>
          <tbody>{nos.map((n) => <tr key={n}><td><input type="checkbox" checked={sel.has(n)} onChange={() => tog(n)} /></td><td>{n}</td><td className="small">{boxes.filter((b) => b.box_no === n).map((b) => `${b.model} × ${qty(b.qty)}`).join(' + ')}</td></tr>)}</tbody></table></div>
      </div>}
    </Modal>);
}

function PeopleModal({ a, onClose }) {
  const { role, toast, refresh } = useApp();
  const staff = useStaff();
  const [pk, setPk] = useState(a.picker_emp || ''); const [rc, setRc] = useState(a.receiver_emp || '');
  const go = async () => { try { await call(role, `select app.arrival_people($1,$2)`, [a.id, JSON.stringify({ picker_emp: pk, receiver_emp: rc || '' })]); toast('换好了'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title="换提货人 / 收货人" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!pk} onClick={go}>换</button></>}>
      <div className="grid2"><div className="field req"><label>提货人</label><OptChoice optKey="emp_list" title="员工名单" data value={pk} onChange={setPk} options={staff.map((e) => [e.id, e.short_name])} /></div>
        <div className="field"><label>收货人</label><OptChoice optKey="emp_list" title="员工名单" data value={rc} onChange={setRc} options={staff.map((e) => [e.id, e.short_name])} placeholder="仓库的人都能收" /></div></div>
    </Modal>);
}

function ReasonModal({ title, body, onClose, onOk, optional }) {
  const [r, setR] = useState(''); const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} risk="yellow" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>先不动</button><button type="button" className="btn primary" disabled={busy || (!optional && !r.trim())} onClick={async () => { setBusy(true); try { await onOk(r.trim()); } finally { setBusy(false); } }}>确认</button></>}>
      <div className="stack"><div className="small">{body}</div><div className={`field ${optional ? '' : 'req'}`}><label>{optional ? '备注（可不填）' : '原因'}</label><input className="in" value={r} onChange={(e) => setR(e.target.value)} /></div></div>
    </Modal>);
}

// 采购单里：这张单的到货记录 + 「派人提货」「录箱单」
export function PoArrivals({ po }) {
  const { org, role, go, tick } = useApp();
  const { data } = useData(() => q(`select a.id, a.no, a.status, l.boxes_got, l.receipt_id from app.arrival_lots l join app.arrivals a on a.id = l.arrival_id where l.po_id = $1 order by a.created_at desc`, [po.id]).catch(() => []), [po.id, org, tick]);
  const [box, setBox] = useState(false);
  const rows = data || [];
  const canBox = hasAny(role, ['admin', 'manager', 'cn_support', 'sales_manager']);
  const busy = rows.some((r) => !['stocked', 'cancelled'].includes(r.status) && !r.receipt_id);
  const open = (id) => { try { sessionStorage.setItem('la9s.arr.open', id); } catch { /* */ } go('arrivals'); window.dispatchEvent(new Event('la9s:arr')); };
  return (
    <section className="card" style={{ marginBottom: 12 }}>
      <div className="card-h"><h2>到货</h2><Info>货到港了：「派人提货」→ 提货人下推送货单 → 收货人点箱数 → 付运费 → 入库。入库前要有箱单（每箱装了什么），在这里录。</Info><span className="grow" />
        {canBox && po.status !== 'closed' && <button type="button" className="btn sm" onClick={() => setBox(true)}>录 / 改箱单</button>}
        {hasAny(role, ['admin', 'manager']) && po.status !== 'closed' && !busy && <button type="button" className="btn sm primary" onClick={() => { try { sessionStorage.setItem('la9s.arr.new', JSON.stringify({ po: po.id })); } catch { /* */ } go('arrivals'); }}>派人提货</button>}</div>
      <div className="card-b">{rows.length ? rows.map((r) => <div key={r.id} className="row" style={{ gap: 8 }}><button type="button" className="linkbtn mono" onClick={() => open(r.id)}>{r.no}</button><Pill tone={ST[r.status]?.[1]}>{ST[r.status]?.[0]}</Pill>{r.boxes_got != null && <span className="small muted">实收 {r.boxes_got} 箱</span>}</div>)
        : <span className="small muted">还没派人提货</span>}</div>
      {box && <BoxEntryModal po={po} onClose={() => setBox(false)} />}
    </section>);
}

// 订单 / 找货 / 库存页：这个型号有今天新到、还没上架的 → 哪一批、放哪、看箱单
export function NewInTag({ productId, unbinned, newIn, hide }) {
  const { org, role } = useApp();
  const [o, setO] = useState(false);
  const { data } = useData(() => (o ? call(role, `select * from app.prod_new_in($1,$2)`, [org, productId]) : Promise.resolve(null)), [o, org, productId]);
  const n = Math.min(N(unbinned), N(newIn));   // 只标最近 30 天新到、还没上架的（老库存没上架的不在这里吵）
  if (!(n > 0) || !productId) return null;
  return <>
    <button type="button" className="pill amber newin" title="新到的还没上架：点开看是哪一批、放在哪、每箱几片" onClick={(e) => { e.stopPropagation(); setO(true); }}>新到未上架{hide ? '' : ` ${qty(n)}`}</button>
    {o && <Modal title="还没上架的货在哪" onClose={() => setO(false)}>
      {!data ? <div className="muted small">读取中…</div> : !data.length ? <div className="small muted">最近 30 天没有带箱单的到货；可能是老库存没上架，去「库存与库位 → 待上架」看。</div>
        : <div className="stack">{data.map((r) => <div key={r.receipt_id} className="card card-b">
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><b className="mono">{r.po_no}</b>{r.arrival_no && <span className="small muted">{r.arrival_no}</span>}<span className="small">{dDate(r.arrived_at)} 到</span>
            {r.purpose === 'fob' ? <Pill tone="amber">FOB · {r.fob_customer || '?'} · 不能卖</Pill> : <Pill tone="green">本地 · 能卖</Pill>}</div>
          <div className="small" style={{ marginTop: 4 }}>放在 <b>{r.bin_hint || '—'}</b>{!hide && <> · 这个型号 {qty(r.pcs)} 片</>}</div>
          <div className="small muted" style={{ marginTop: 4 }}>{(r.boxes || []).map((b) => `箱 ${b.box_no}${hide ? '' : ` × ${qty(b.qty)}`}`).join(' · ')}</div></div>)}</div>}
    </Modal>}
  </>;
}
