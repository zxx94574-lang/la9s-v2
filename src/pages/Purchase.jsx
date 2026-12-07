// 采购与物资申请 (Frank 10-30): 货和物资 (工服、工具…) 都从这里发起. 每张申请写清楚用途:
// 本地备货 / 某个 FOB 项目 / 物资 —— 从源头分开, 到货时不用再猜哪些是 FOB 的.
// 有期望发货日、预计到货日; 快到了 / 过了日子还没到, 待办里提醒.
// 国内录金蝶采购订单时, 请在备注里写上这里的申请单号 (PR-…), 系统收货时自动对上.
import React, { useState } from 'react';
import FreeItem from '../components/FreeItem.jsx';
import { q, call } from '../db/client.js';
import * as Q from '../db/queries.js';
import { useApp, useData, Pill, Modal, DatePicker, Info, Choice, MoneyIn } from '../components/ui.jsx';
import Grid from '../components/Grid.jsx';
import ModelPicker from '../components/ModelPicker.jsx';
import { SimpleForm } from './Fob.jsx';
import { can } from '../lib/domain.js';
import { PoForm, PoLink, fromRequest } from './Po.jsx';
import { dDate, today, friendlyError } from '../lib/format.js';

export const PR_KIND = { stock: ['本地备货', 'blue'], fob: ['FOB 客户货', 'amber'], supplies: ['物资', 'gray'] };
const PR_ST = { draft: '草稿', submitted: '已申请', ordered: '国内已下单', shipped: '已发货', arrived: '已到', received: '已收货', cancelled: '已取消' };
const MODE = { sea: '海运', air: '空运', courier: '快递', other: '其他' };
const daysTo = (d) => (d ? Math.round((new Date(dDate(d)) - new Date(today())) / 864e5) : null);

export function etaPill(r) {
  if (['received', 'cancelled', 'arrived'].includes(r.status) || !r.eta) return null;
  const n = daysTo(r.eta);
  if (n < 0) return <Pill tone="red">过了 {-n} 天还没到</Pill>;
  if (n <= 5) return <Pill tone="amber">{n === 0 ? '今天' : `${n} 天后`}到</Pill>;
  return null;
}

// 481 (0082): 国内商务在申请单每行回复 —— 能给多少 / 单价 / 哪天发 / 货权; 改一格存一格; 每行都回了 = 已回复 (通知中方)
const offerState = (r) => { const ls = r.lines || []; const n = ls.filter((l) => l.offer_qty != null && l.offer_price != null && l.offer_ship).length;
  if (r.offered_at || (ls.length && n === ls.length)) return ['已回复', 'green'];
  if (!['draft', 'submitted'].includes(r.status)) return ['没逐行回复', 'gray'];   // 国内已经下单 / 发货了, 不再显示「等国内回复」(11-27 自查: 已发货的单还写着等回复)
  return n ? [`回了 ${n}/${ls.length} 行`, 'amber'] : ['等国内回复', 'gray']; };
function OfferModal({ r, onClose }) {
  const { role, toast, refresh } = useApp();
  const mine = role === 'cn_business';
  const save = async (l, patch, meta) => { try { await call(role, `select app.cn_offer($1,$2)`, [l.id, JSON.stringify(patch)]); if (!meta?.batch || meta.last) toast('已保存'); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  const ed = (k, type, opts) => (mine ? (l) => ({ type, value: l[k] == null ? '' : type === 'date' ? dDate(l[k]) : String(l[k]), options: opts, onChange: (v, meta) => save(l, { [k.replace('offer_', '')]: v ?? '' }, meta) }) : null);
  return (
    <Modal wide title={`${r.req_no} · ${r.title} · 国内回复`} onClose={onClose} footer={<button type="button" className="btn" onClick={onClose}>关闭</button>}>
      <div className="stack">
        <div className="hint">{mine ? '每行填：能给多少、单价（人民币）、哪天能发、货从哪来（LA 工厂 / 9S 调货）。改一格存一格，科特这边马上看到。每行都填完 = 已回复，自动通知中方。' : '国内商务填的回复；有差的（给不够 / 价格变了）在这里一眼看到。'}</div>
        <Grid id="pr-offer" noTools rows={r.lines || []} rowKey={(l) => l.id} columns={[
          { key: 'code', label: '编码', w: 90, mono: true, value: (l) => l.code || '—' },
          { key: 'item', label: '型号 / 物资', w: 130, value: (l) => `${l.item}${l.spec ? ' ' + l.spec : ''}` },
          { key: 'qty', label: '要多少', w: 80, value: (l) => Number(l.qty) },
          { key: 'offer_qty', label: '能给多少', w: 100, value: (l) => (l.offer_qty == null ? '' : Number(l.offer_qty)), edit: ed('offer_qty', 'number'),
            render: (l) => (l.offer_qty == null ? <span className="muted">—</span> : Number(l.offer_qty) < Number(l.qty) ? <Pill tone="amber">{l.offer_qty}（差 {Number(l.qty) - Number(l.offer_qty)}）</Pill> : l.offer_qty) },
          { key: 'gap', label: '差', w: 70, value: (l) => (l.offer_qty == null ? '' : Number(l.qty) - Number(l.offer_qty)), render: (l) => (l.offer_qty != null && Number(l.offer_qty) < Number(l.qty) ? <Pill tone="amber">差 {Number(l.qty) - Number(l.offer_qty)}</Pill> : l.offer_qty != null ? <Pill tone="green">够</Pill> : '') },
          { key: 'offer_price', label: '单价 CNY', w: 100, value: (l) => (l.offer_price == null ? '' : Number(l.offer_price)), edit: ed('offer_price', 'number') },
          { key: 'offer_ship', label: '哪天能发', w: 110, value: (l) => dDate(l.offer_ship) || '', edit: ed('offer_ship', 'date') },
          { key: 'offer_owner', label: '货从哪来', w: 110, value: (l) => ({ LA: 'LA 工厂', '9S': '9S 调货' })[l.offer_owner] || '', edit: ed('offer_owner', 'select', [['LA', 'LA 工厂'], ['9S', '9S 调货']]) },
          { key: 'offer_note', label: '备注', w: 120, fill: true, value: (l) => l.offer_note || '', edit: ed('offer_note', 'text') },
        ]} />
      </div>
    </Modal>);
}

export default function Purchase() {
  const { org, role, toast, refresh } = useApp();
  const [f, setF] = useState('open');
  // 584：从「未满足需求」带过来的型号 → 直接打开一张填好的新申请（只用一次）
  const [edit, setEdit] = useState(() => { try { const x = sessionStorage.getItem('la9s.pr.seed'); if (x) { sessionStorage.removeItem('la9s.pr.seed'); return JSON.parse(x); } } catch { /* 读不了就算了 */ } return null; });
  const [adv, setAdv] = useState(null);
  const [po, setPo] = useState(null);
  const [offer, setOffer] = useState(null);
  const { data } = useData(() => q(Q.purchaseRequests, [org]), [org]);
  if (!data) return <div className="empty">加载中…</div>;
  const rows = data.filter((r) => (f === 'open' ? !['received', 'cancelled'].includes(r.status) : f === 'all' ? true : r.kind === f));
  const act = async (msg, sql, p) => { try { await call(role, sql, p); toast(msg); refresh(); setAdv(null); } catch (e) { toast(friendlyError(e), 'err'); } };
  const next = { submitted: ['ordered', '国内已下单'], ordered: ['shipped', '已发货'], shipped: ['arrived', '已到'], arrived: ['received', '收货完成'] };
  const cols = [
    { key: 'req_no', label: '申请单号', w: 130, render: (r) => (['draft', 'submitted'].includes(r.status) ? <button type="button" className="linkbtn mono" onClick={(e) => { e.stopPropagation(); setEdit(r); }}>{r.req_no}</button> : <span className="mono">{r.req_no}</span>) },
    { key: 'kind', label: '用途', w: 110, value: (r) => PR_KIND[r.kind][0], render: (r) => <><Pill tone={PR_KIND[r.kind][1]}>{PR_KIND[r.kind][0]}</Pill>{r.fob_no && <span className="mono small"> {r.fob_no}</span>}</> },
    { key: 'title', label: '申请什么', w: 200, render: (r) => <b>{r.title}</b> },
    { key: 'lines', label: '明细', w: 240, value: (r) => r.lines.map((l) => `${l.item}${l.spec ? ' ' + l.spec : ''} ×${l.qty}`).join('，') },
    { key: 'offer', label: '国内回复', w: 130, value: (r) => offerState(r)[0], render: (r) => { const [l, t] = offerState(r); return r.kind === 'supplies' ? '' : <Pill tone={t}>{l}</Pill>; } },
    { key: 'need_by', label: '要求到货', w: 100, render: (r) => dDate(r.need_by) },
    { key: 'planned_ship', label: '计划发货', w: 100, render: (r) => dDate(r.planned_ship) },
    { key: 'eta', label: '预计到货', w: 140, value: (r) => r.eta || '', render: (r) => <>{dDate(r.eta)} {etaPill(r)}</> },
    { key: 'status', label: '进度', w: 100, value: (r) => PR_ST[r.status], render: (r) => <Pill tone={r.status === 'received' ? 'green' : r.status === 'cancelled' ? 'gray' : 'blue'}>{PR_ST[r.status]}</Pill> },
    { key: 'po_no', label: '采购单 / 柜号', w: 170, value: (r) => [r.po_no, r.container, r.tracking].filter(Boolean).join(' · '), render: (r) => <>{r.po_id ? <PoLink id={r.po_id} no={r.po_no} /> : r.po_no}{[r.container, r.tracking].filter(Boolean).map((x) => <span key={x} className="small muted"> · {x}</span>)}</> },
  ];
  return (
    <>
      <div className="pagehead"><div><div className="eyebrow">Demandes d’achat</div><h1>采购与物资申请 <Info>本地要货、要物资（工服、工具、办公用品）都在这里申请，写清楚用途：本地备货 / FOB 客户货 / 物资。国内看到申请 → 选中那一行点「建采购单」，申请自动变成「国内已下单」，货就进了「采购单与到货」算在途。物资不建采购单，直接推进度。</Info></h1></div>
        {can(role, 'purchase_request') && <button type="button" className="btn primary" onClick={() => setEdit({})}>＋ 新申请</button>}
      </div>
      <div className="card">
        <Grid id="purchase-req" table="purchase_requests" columns={cols} rows={rows}
          rowActions={[
            { label: role === 'cn_business' ? '回复（能给多少 / 单价 / 哪天发）' : '看国内回复', tone: role === 'cn_business' ? 'primary' : undefined, when: (r) => r.kind !== 'supplies' && (role === 'cn_business' || role === 'admin' || can(role, 'po_edit')), run: (r) => setOffer(r) },
            { label: '建采购单', tone: 'primary', when: (r) => r.status === 'submitted' && r.kind !== 'supplies' && can(role, 'po_edit'), run: (r) => setPo(fromRequest(r, r.lines)) },
            ...Object.entries(next).map(([st, [to, label]]) => ({ label: `${label} →`, when: (r) => r.status === st && can(role, 'purchase_advance') && !(st === 'submitted' && r.kind !== 'supplies'), run: (r) => setAdv({ r, to, label }) })),
            { label: '取消', when: (r) => ['submitted', 'ordered'].includes(r.status) && can(role, 'purchase_advance'), tone: 'ghost', run: (r) => act('已取消', `select app.advance_purchase_request($1,'cancelled','{}')`, [r.id]) },
          ]} onRowClick={(r) => (role === 'cn_business' ? r.kind !== 'supplies' && setOffer(r) : ['draft', 'submitted'].includes(r.status) && setEdit(r))} empty="没有申请"
          tools={<div className="chips">{[['open', '进行中'], ['stock', '本地备货'], ['fob', 'FOB'], ['supplies', '物资'], ['all', '全部']].map(([k, l]) =>
            <button type="button" key={k} className={`chip ${f === k ? 'on' : ''}`} onClick={() => setF(k)}>{l}</button>)}</div>} />
      </div>
      {edit && <EditPR r={edit} onClose={() => setEdit(null)} />}
      {po && <PoForm init={po} onClose={() => setPo(null)} />}
      {offer && <OfferModal r={offer} onClose={() => setOffer(null)} />}
      {adv && <SimpleForm title={`${adv.r.req_no} · ${adv.label}`} onClose={() => setAdv(null)}
        fields={adv.to === 'ordered' ? [['po_no', '金蝶采购订单号', true], ['planned_ship', '计划发货日', false, 'date']]
          : adv.to === 'shipped' ? [['logistics', '物流公司'], ['tracking', '物流单号 / 入仓号'], ['container', '柜号 / 分柜说明'], ['eta', '预计到货', true, 'date']] : []}
        onOk={(v) => act(adv.label, `select app.advance_purchase_request($1,$2,$3)`, [adv.r.id, adv.to, JSON.stringify(v)])} />}
    </>
  );
}

function EditPR({ r, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const { data } = useData(async () => {
    const [catalog, categories, fobs] = await Promise.all([q(Q.catalog, [org]), q(Q.categories, [org]), q(Q.fobList, [org])]);
    return { catalog, categories, fobs: fobs.filter((x) => !['closed', 'cancelled', 'shipped'].includes(x.status)) };
  }, [org]);
  const [f, setF] = useState({ kind: r.kind || 'stock', fob_project_id: r.fob_project_id || '', title: r.title || '', description: r.description || '',
    need_by: r.need_by ? dDate(r.need_by) : '', planned_ship: r.planned_ship ? dDate(r.planned_ship) : '', mode: r.mode || 'sea' });
  const [lines, setLines] = useState(r.lines ? r.lines.map((l) => ({ ...l, qty: String(l.qty) })) : []);
  const [free, setFree] = useState({ item: '', spec: '', qty: '' });
  if (!data) return null;
  const save = async () => {
    try { await call(role, `select app.save_purchase_request($1,$2,$3,$4)`, [org, r.id || null, JSON.stringify(f), JSON.stringify(lines.filter((l) => Number(l.qty) > 0).map((l) => ({ ...l, qty: Number(l.qty) })))]);
      toast(r.id ? '已保存' : '申请已提交'); refresh(); onClose(); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <Modal wide title={r.id ? `申请 ${r.req_no}` : '新采购 / 物资申请'} onClose={onClose}
      footer={<><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button>
        <button type="button" className="btn primary" disabled={!f.title.trim() || !lines.length || (f.kind === 'fob' && !f.fob_project_id)} onClick={save}>{r.id ? '保存' : '提交申请'}</button></>}>
      <div className="stack">
        <div className="field req"><label>用途（从源头分开，到货不用再猜）</label><div className="seg">{Object.entries(PR_KIND).map(([k, [l]]) => <button type="button" key={k} className={f.kind === k ? 'on' : ''} onClick={() => setF({ ...f, kind: k })}>{l}</button>)}</div></div>
        {f.kind === 'fob' && <div className="field req"><label>哪个 FOB 项目</label><Choice value={f.fob_project_id} onChange={(v) => setF({ ...f, fob_project_id: v })} options={data.fobs.map((x) => [x.id, `${x.fob_no} · ${x.customer_code} ${x.customer_name}`])} placeholder="选 FOB 项目" flat={false} style={{ width: 360 }} /></div>}
        <div className="grid2">
          <div className="field req"><label>申请什么（标题）</label><input className="in" value={f.title} placeholder={f.kind === 'supplies' ? '例：仓库工服 30 套' : '例：10 月屏幕补货'} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
          <div className="field"><label>运输方式</label><div className="seg">{Object.entries(MODE).map(([k, l]) => <button type="button" key={k} className={f.mode === k ? 'on' : ''} onClick={() => setF({ ...f, mode: k })}>{l}</button>)}</div></div>
          <div className="field"><label>要求到货日</label><DatePicker value={f.need_by} label={f.need_by ? '' : '选日期'} onChange={(v) => setF({ ...f, need_by: v })} /></div>
          <div className="field"><label>期望发货日</label><DatePicker value={f.planned_ship} label={f.planned_ship ? '' : '选日期'} onChange={(v) => setF({ ...f, planned_ship: v })} /></div>
        </div>
        <div className="field"><label>具体描述（尺码、颜色、怎么装箱、分柜要求…）</label><textarea className="in" rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
        {f.kind !== 'supplies' && <ModelPicker catalog={data.catalog} categories={data.categories} showPrice={false}
          picked={new Set(lines.filter((l) => l.product_id).map((l) => l.product_id))} onUnpick={(p) => setLines((l) => l.filter((x) => x.product_id !== p.id))}
          onPick={(p) => setLines((l) => (l.some((x) => x.product_id === p.id) ? l : [...l, { product_id: p.id, item: p.model, spec: [p.category, p.variant].filter(Boolean).join(' '), qty: '' }]))} />}
        <Grid id="pr-new-lines" noTools rowKey={(l) => l._k} rows={lines.map((l, i) => ({ ...l, _k: String(i) }))} onDelete={(l, i, rs) => { const ks = new Set((rs || [l]).map((y) => y._k)); setLines((x) => x.filter((_, j) => !ks.has(String(j)))); }} empty="从上面选型号，或在下面填没编码的货 / 物资" columns={[
          { key: 'item', label: '货 / 物资', w: 160, value: (l) => l.item, render: (l) => <b>{l.item}</b>, edit: (l) => (l.product_id ? null : { type: 'text', value: l.item, onChange: (v) => setLines((x) => x.map((y, j) => (j === Number(l._k) ? { ...y, item: v } : y))) }) },
          { key: 'spec', label: '规格', w: 160, value: (l) => l.spec || '', edit: (l) => ({ type: 'text', value: l.spec || '', onChange: (v) => setLines((x) => x.map((y, j) => (j === Number(l._k) ? { ...y, spec: v } : y))) }) },
          { key: 'qty', label: '数量', w: 90, fill: true, value: (l) => l.qty, edit: (l) => ({ type: 'number', value: l.qty, onChange: (v) => setLines((x) => x.map((y, j) => (j === Number(l._k) ? { ...y, qty: String(v ?? '').replace(/\D/g, '') } : y))) }) },
        ]} />
        {f.kind !== 'supplies' && <FreeItem categories={data.categories} catalog={data.catalog} onAdd={(x) => setLines((l) => [...l, { item: x.model, spec: [x.category, x.grade, x.note].filter(Boolean).join(' · '), qty: x.qty }])} />}
        <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap', display: f.kind === 'supplies' ? 'flex' : 'none' }}>
          <input className="in" style={{ maxWidth: 200 }} placeholder={f.kind === 'supplies' ? '物资名称（例：工服）' : '没编码的型号'} value={free.item} onChange={(e) => setFree({ ...free, item: e.target.value })} />
          <input className="in" style={{ maxWidth: 180 }} placeholder="规格（例：L 码 蓝色）" value={free.spec} onChange={(e) => setFree({ ...free, spec: e.target.value })} />
          <MoneyIn className="in" inputMode="numeric" placeholder="数量" value={free.qty} style={{ maxWidth: 90 }} onChange={(e) => setFree({ ...free, qty: e.target.value.replace(/\D/g, '') })} />
          <button type="button" className="btn sm" disabled={!free.item || !free.qty} onClick={() => { setLines((x) => [...x, { ...free }]); setFree({ item: '', spec: '', qty: '' }); }}>加</button></div>
      </div>
    </Modal>
  );
}
