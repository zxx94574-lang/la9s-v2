// FOB 项目 (Frank: 独立项目，一客一单). 申请 → 采购 → 在途 → 到货 → 放货 → 出库 → 结清.
// 科特迪瓦 = 仓库控货 (到货进 FOB 仓, 我们出库); 多哥等 = 物流控货 (货在物流手上, 放货 = 通知物流放).
// 常规 30% 订金 70% 尾款; 放货由中方人工决定, 没收齐也能放, 但要写原因.
import { FobPortSteps, FobTodo } from '../components/FobPort.jsx';
import { useDirectForm, DirectFields, rememberDirect, FobDirectCard } from '../components/FobDirect.jsx';
import React, { useState } from 'react';
import FreeItem from '../components/FreeItem.jsx';
import { q, call } from '../db/client.js';
import * as Q from '../db/queries.js';
import { useApp, useData, Pill, Modal, PhotoInput, DatePicker, Thumb, BigNum, Choice, MoneyIn } from '../components/ui.jsx';
import Grid from '../components/Grid.jsx';
import CustomerSelect from '../components/CustomerSelect.jsx';
import ModelPicker from '../components/ModelPicker.jsx';
import { can, seesPrice, PAY_METHODS } from '../lib/domain.js';
import { money, qty, dDate, dt, today, friendlyError } from '../lib/format.js';
import { ModelLink, CustLink } from '../components/Archives.jsx';
import { OptChoice } from '../components/Opts.jsx';
import { ProdPick, PRODUCTS_SQL } from './Bins.jsx';

const N = (v) => Number(v || 0);
export const FOB_STEPS = [['applied', '申请'], ['purchasing', '采购'], ['in_transit', '在途'], ['arrived', '到货'], ['released', '放货'], ['shipped', '出库'], ['closed', '结清']];
const ST = Object.fromEntries(FOB_STEPS);
const tone = (s) => ({ applied: 'amber', purchasing: 'blue', in_transit: 'blue', arrived: 'amber', released: 'green', shipped: 'green', closed: 'gray', cancelled: 'gray' })[s];
const ctrl = { warehouse: '仓库控货', logistics: '物流控货' };

export default function Fob({ id }) {
  return id ? <FobDetail id={id} /> : <FobList />;
}

function FobList() {
  const { org, role, go } = useApp();
  const [nw, setNw] = useState(false);
  const { data } = useData(() => q(Q.fobList, [org]), [org]);
  if (!data) return <div className="empty">加载中…</div>;
  const price = seesPrice(role);
  const cols = [
    { key: 'fob_no', label: 'FOB 单号', w: 130, render: (f) => <button type="button" className="linkbtn mono" onClick={(e) => { e.stopPropagation(); go('fob/' + f.id); }}>{f.fob_no}</button> },
    { key: 'customer_name', label: '客户', w: 160, value: (f) => `${f.customer_code} ${f.customer_name}`, render: (f) => <><span className="mono muted">{f.customer_code}</span> <b><CustLink id={f.customer_id} name={f.customer_name} /></b></> },
    { key: 'country', label: '国家', w: 60 },
    { key: 'control', label: '控货', w: 90, value: (f) => ctrl[f.control] },
    { key: 'status', label: '状态', w: 90, value: (f) => (f.status === 'cancelled' ? '已取消' : ST[f.status]), render: (f) => <Pill tone={tone(f.status)}>{f.status === 'cancelled' ? '已取消' : ST[f.status]}</Pill> },
    { key: 'qty', label: '件数', w: 80, value: (f) => N(f.qty) },
    ...(price ? [{ key: 'total', label: '金额', w: 120, value: (f) => N(f.total), render: (f) => (N(f.unpriced) ? <Pill tone="amber">{f.unpriced} 行待定价</Pill> : money(f.total, f.currency)) },
      { key: 'paid', label: '已收', w: 110, value: (f) => N(f.paid), render: (f) => money(f.paid, f.currency) },
      { key: 'due', label: '待收', w: 110, value: (f) => N(f.total) - N(f.paid), render: (f) => (N(f.total) - N(f.paid) > 0 ? <b className="red-t2">{money(N(f.total) - N(f.paid), f.currency)}</b> : '') }] : []),
    { key: 'eta', label: '预计到货', w: 100, render: (f) => dDate(f.eta) },
    { key: 'po_no', label: '采购单', w: 120 },
  ];
  return (
    <>
      <div className="pagehead"><div><div className="eyebrow">Projets FOB</div><h1>FOB 项目</h1>
        <div className="sub">一客一单：申请 → 中方定价 → 采购 → 在途 → 到货 → 放货 → 出库 → 收齐结清。科特迪瓦仓库控货（到货进 FOB 仓），多哥等物流控货。常规 30% 订金、70% 尾款，放货由中方决定。</div></div>
        {can(role, 'fob_create') && <button type="button" className="btn primary" onClick={() => setNw(true)}>＋ 新 FOB 申请</button>}
      </div>
      <div className="xmod"><FobTodo go={go} /></div>
      <FobBoard rows={data} price={price} go={go} />
      <div className="card"><Grid id="fob" table="fob_projects" columns={cols} rows={data} onRowClick={(f) => go('fob/' + f.id)} empty="还没有 FOB 项目" /></div>
      {nw && <NewFob onClose={() => setNw(false)} />}
    </>
  );
}

// 224 ⑨ (Frank 11-11): FOB 看板 —— 顶上总计在途 (币种不同分开列, 不混加), 下面每个客户一张小卡片: 多少片在途、预计哪天到
function FobBoard({ rows, price, go }) {
  const live = rows.filter((f) => ['applied', 'purchasing', 'in_transit'].includes(f.status));
  if (!live.length) return <div className="card card-b" style={{ marginBottom: 12 }}><span className="pill green">现在没有没到货的 FOB 单</span></div>;
  const byCur = {}; for (const f of live) { const c = byCur[f.currency] || (byCur[f.currency] = { n: 0, qty: 0, total: 0, due: 0, paid: 0, depDue: 0, tail: 0, depN: 0 }); c.n += 1; c.qty += N(f.qty); c.total += N(f.total); c.due += Math.max(0, N(f.total) - N(f.paid)); c.paid += N(f.paid); const dep = N(f.total) * N(f.deposit_pct ?? 30) / 100; c.depDue += Math.max(0, dep - N(f.paid)); c.tail += Math.max(0, N(f.total) - Math.max(dep, N(f.paid))); if (N(f.paid) + 0.5 < dep) c.depN += 1; }
  const byCust = Object.values(live.reduce((m, f) => { const k = f.customer_id; (m[k] ||= { id: k, name: f.customer_name, code: f.customer_code, items: [] }).items.push(f); return m; }, {}));
  const td = new Date().toISOString().slice(0, 10);
  return (
    <div className="stack" style={{ gap: 12, marginBottom: 12 }}>
      <div className="card">
        <div className="bigsum">
          <div><div className="k" title="申请 / 采购中 / 在途，都算还没到货">没到货的单</div><div className="v">{live.length}</div></div>
          <div><div className="k">没到货片数</div><div className="v">{qty(live.reduce((a, f) => a + N(f.qty), 0))} <small>片</small></div></div>
          {price && Object.entries(byCur).map(([cur, c]) => <div key={cur}><div className="k">没到货金额 {cur}（{c.n} 单）</div><div className="v">{money(c.total, cur)} <small>{cur}</small></div><div className="fob-due">
            <div><span className="muted">已收</span> <b>{money(c.paid, cur)}</b></div>
            {c.depDue > 0 && <div><span className="pill red">订金还差 {money(c.depDue, cur)} {cur}</span> <span className="small muted">{c.depN} 单没收够订金</span></div>}
            {c.tail > 0 && <div><span className="pill red">尾款未收 {money(c.tail, cur)} {cur}</span> <span className="small muted">放货前收齐</span></div>}
          </div></div>)}
        </div>
      </div>
      <div className="fob-cards">{byCust.map((c) => (
        <div key={c.id} className="card card-b">
          <div className="pd-h"><CustLink id={c.id} name={c.name} /> <span className="muted small mono">{c.code}</span> <span className="grow" /><b>{qty(c.items.reduce((a, f) => a + N(f.qty), 0))} 片没到货</b></div>
          {c.items.map((f) => (
            <div key={f.id} className="row between" style={{ gap: 8, padding: '4px 0', cursor: 'pointer', flexWrap: 'wrap' }} onClick={() => go('fob/' + f.id)}>
              <span><button type="button" className="linkbtn mono">{f.fob_no}</button> <Pill tone={tone(f.status)}>{ST[f.status]}</Pill> <span className="small">{qty(f.qty)} 片{price && N(f.total) > 0 ? ` · ${money(f.total, f.currency)} ${f.currency}` : ''}</span></span>
              <span className="small">{f.eta ? <span className={`pill ${dDate(f.eta) < td ? 'red' : 'gray'}`}>预计 {dDate(f.eta)} 到{dDate(f.eta) < td ? '（已过）' : ''}</span> : <span className="pill amber">没填预计到货</span>}</span>
            </div>))}
        </div>))}</div>
    </div>
  );
}

function NewFob({ onClose }) {
  const { org, role, toast, go } = useApp();
  const { data } = useData(async () => {
    const [customers, catalog, categories, countries] = await Promise.all([q(Q.customers, [org]), q(Q.catalog, [org]), q(Q.categories, [org]), q(`select code, name_zh from app.countries order by code`)]);
    return { customers, catalog, categories, countries };
  }, [org]);
  const [cust, setCust] = useState('');
  const [country, setCountry] = useState('CI');
  const [control, setControl] = useState('warehouse');
  const [lines, setLines] = useState([]);
  const [free, setFree] = useState({ model: '', qty: '' });
  const [note, setNote] = useState('');
  if (!data) return null;
  // 389: 选型号 = 全站标准下拉 —— 点了变绿打勾 = 已选, 再点 = 取消; 同机型不同编码 (HD / QHD) 各占一行、分别选
  const add = (p) => setLines((l) => (l.some((x) => x.product_id === p.id) ? l : [...l, { product_id: p.id, model: p.model, category: p.category, code: p.code, variant: p.variant, qty: '' }]));
  const picked = new Set(lines.filter((l) => l.product_id).map((l) => l.product_id));
  const go2 = async () => {
    try {
      const [{ id }] = await call(role, `select app.create_fob($1,$2,$3,$4,'XOF',$5,$6) as id`, [org, cust, country, control,
        JSON.stringify(lines.filter((l) => Number(l.qty) > 0).map((l) => ({ product_id: l.product_id, model: l.model, qty: Number(l.qty) }))), [note, ...lines.filter((l) => l.free_note).map((l) => `${l.model}：${l.free_note}`)].filter(Boolean).join('；') || null]);
      toast('FOB 申请已提交，等中方定价'); onClose(); go('fob/' + id);
    } catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <Modal wide title="新 FOB 申请" onClose={onClose} footer={<><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button>
      <button type="button" className="btn primary" disabled={!cust || !lines.some((l) => Number(l.qty) > 0)} onClick={go2}>提交申请</button></>}>
      <div className="stack">
        <div className="grid2">
          <div className="field req"><label>客户</label><CustomerSelect customers={data.customers} value={cust} onChange={setCust} /></div>
          <div className="field req"><label>目的国</label><div className="row" style={{ gap: 6 }}>
            <Choice value={country} onChange={(v) => { setCountry(v); setControl(v === 'CI' ? 'warehouse' : 'logistics'); }} options={data.countries.map((c) => [c.code, `${c.code} ${c.name_zh}`])} flat={false} style={{ width: 170 }} />
            <div className="seg">{Object.entries(ctrl).map(([k, l]) => <button type="button" key={k} className={control === k ? 'on' : ''} onClick={() => setControl(k)}>{l}</button>)}</div></div></div>
        </div>
        <ModelPicker catalog={data.catalog} categories={data.categories} onPick={add} picked={picked} onUnpick={(p) => setLines((l) => l.filter((x) => x.product_id !== p.id))} showPrice={false} />
        <Grid id="fob-new-lines" noTools rowKey={(l) => l._k} rows={lines.map((l, i) => ({ ...l, _k: String(i) }))} onDelete={(l, i, rs) => { const ks = new Set((rs || [l]).map((y) => y._k)); setLines((x) => x.filter((_, j) => !ks.has(String(j)))); }} empty="从上面选型号，或在下面填没编码的新货" columns={[
          { key: 'code', label: '编码', w: 90, value: (l) => l.code || '—', mono: true },
          { key: 'category', label: '种类', w: 110, value: (l) => l.category || '—' },
          { key: 'model', label: '型号', w: 200, value: (l) => l.model, render: (l) => <><ModelLink id={l.product_id} model={l.model} />{l.variant ? <span className="pill blue" style={{ marginLeft: 6 }}>{l.variant}</span> : null}{l.free_note ? <span className="small muted"> · {l.free_note}</span> : null}</> },
          { key: 'qty', label: '数量', w: 90, fill: true, value: (l) => l.qty, edit: (l) => ({ type: 'number', value: l.qty, onChange: (v) => setLines((x) => x.map((y, j) => (j === Number(l._k) ? { ...y, qty: String(v ?? '').replace(/\D/g, '') } : y))) }) },
        ]} />
        <FreeItem categories={data.categories} catalog={data.catalog} onAdd={(x) => setLines((l) => [...l, { model: [x.model, x.category, x.grade].filter(Boolean).join(' · '), category: x.category, qty: x.qty, free_note: x.note }])} />
        <div className="field"><label>备注</label><input className="in" value={note} onChange={(e) => setNote(e.target.value)} /></div>
      </div>
    </Modal>
  );
}

function FobDetail({ id }) {
  const { role, toast, refresh, go } = useApp();
  const [m, setM] = useState(null);
  const [prices, setPrices] = useState({});
  const [codeFor, setCodeFor] = useState(null);
  const { data } = useData(async () => {
    const [[f], lines, pays, events] = await Promise.all([q(Q.fobById, [id]), q(Q.fobLines, [id]), q(Q.fobPayments, [id]), q(Q.fobEvents, [id])]);
    return { f, lines, pays, events };
  }, [id]);
  if (!data) return <div className="empty">加载中…</div>;
  const { f, lines, pays, events } = data;
  if (!f) return <div className="card card-b">没有这个 FOB 项目</div>;
  const price = seesPrice(role), admin = role === 'admin';
  const act = async (msg, sql, p) => { try { await call(role, sql, p); toast(msg); refresh(); setM(null); } catch (e) { toast(friendlyError(e), 'err'); } };
  const cur = FOB_STEPS.findIndex(([k]) => k === f.status);
  const deposit = Math.round(N(f.total) * N(f.deposit_pct) / 100), due = N(f.total) - N(f.paid);
  const cols = [
    { key: 'code', label: '编码', w: 110, render: (l) => (l.code ? <span className="mono">{l.code}</span>
      : admin && !['shipped', 'closed', 'cancelled'].includes(f.status) ? <button type="button" className="btn sm" title="物料里建好编码后，在这里挂到这一行，才能入库 / 出库" onClick={() => setCodeFor(l)}>挂编码</button>
      : <Pill tone="amber">没编码</Pill>) },
    { key: 'category', label: '种类', w: 90 },
    { key: 'model', label: '型号', w: 120, render: (l) => <ModelLink id={l.product_id} model={l.model} /> },
    { key: 'qty', label: '数量', w: 80, value: (l) => N(l.qty) },
    ...(price ? [{ key: 'unit_price', label: '单价', w: 110, value: (l) => N(prices[l.id] ?? l.unit_price),
      edit: admin && ['applied', 'purchasing'].includes(f.status) ? (l) => ({ type: 'number', value: prices[l.id] ?? (l.unit_price == null ? '' : String(Number(l.unit_price))), placeholder: '定价', onChange: (v, meta) => savePrice(l, v, meta) }) : null,
      render: (l) => (l.unit_price == null ? <Pill tone="amber">待中方定价</Pill> : money(l.unit_price, f.currency)) },
      { key: 'amount', label: '金额', w: 120, sum: true, value: (l) => N(l.qty) * N(l.unit_price), render: (l) => (l.unit_price == null ? '' : money(N(l.qty) * N(l.unit_price), f.currency)) }] : []),
    ...(f.control === 'warehouse' ? [{ key: 'qty_received', label: '已入 FOB 仓', w: 100, value: (l) => N(l.qty_received) }] : []),
    { key: 'qty_shipped', label: '已出', w: 80, value: (l) => N(l.qty_shipped) },
    { key: 'qty_local', label: '转本地', w: 80, value: (l) => N(l.qty_local), render: (l) => (N(l.qty_local) ? <Pill tone="amber">{qty(l.qty_local)}</Pill> : '') },
  ];
  // 改一格存一格（11-07 全局规则）：回车就存，不再要「保存定价」按钮；采购中也能改
  const savePrice = async (l, v, meta) => {
    const n = String(v ?? '').replace(/[^\d.]/g, '');
    if (n === '' || Number(n) <= 0) { if (!meta?.batch || meta.last) toast('单价要大于 0', 'err'); return; }
    setPrices((p) => ({ ...p, [l.id]: n }));
    try { await call(role, `select app.set_fob_price($1,$2)`, [l.id, Number(n)]); if (!meta?.batch || meta.last) { toast('已定价'); setPrices({}); refresh(); } }
    catch (e) { toast(friendlyError(e), 'err'); setPrices((p) => { const q = { ...p }; delete q[l.id]; return q; }); }
  };
  return (
    <>
      <div className="pagehead"><div><div className="eyebrow"><a href="#/fob">FOB 项目</a></div><h1 className="mono">{f.fob_no}</h1>
        <div className="sub"><b>{f.customer_code} {f.customer_name}</b> · {f.country} · {ctrl[f.control]}{f.po_no ? ` · 采购单 ${f.po_no}` : ''}{f.tracking ? ` · ${f.logistics || ''} ${f.tracking}` : ''}{f.eta ? ` · 预计 ${dDate(f.eta)} 到` : ''}</div></div>
        {f.status !== 'cancelled' && !['shipped', 'closed'].includes(f.status) && can(role, 'fob_advance') && <button type="button" className="btn" onClick={() => setM('cancel')}>取消项目</button>}
      </div>
      <div className="card card-b">
        <div className="flowline">{FOB_STEPS.map(([k, l], i) => <span key={k} className={`fl ${i <= cur ? 'done' : i === cur + 1 ? 'cur' : ''}`}>{i <= cur ? '✓ ' : `${i + 1} `}{l}</span>)}</div>
        {f.status === 'cancelled' && <div className="banner warn" style={{ marginTop: 8 }}>项目已取消</div>}
        <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
          {f.status === 'applied' && can(role, 'fob_advance') && <button type="button" className="btn primary" disabled={N(f.unpriced) > 0} onClick={() => setM('purchase')}>下采购 →</button>}
          {f.status === 'applied' && N(f.unpriced) > 0 && <span className="small muted">{f.unpriced} 行等中方定价（点单价格子直接填，回车就存），定完才能下采购</span>}
          {f.status === 'purchasing' && can(role, 'fob_advance') && <button type="button" className="btn primary" onClick={() => setM('transit')}>已发货（在途）→</button>}
          {f.status === 'in_transit' && can(role, 'fob_advance') && f.control !== 'warehouse' && <button type="button" className="btn primary" onClick={() => act('已到货', `select app.fob_advance($1,'arrived','{}')`, [f.id])}>货到目的国 →</button>}
          <FobPortSteps f={f} canAct={can(role, 'fob_advance')} onReceive={() => setM('receive')} />
          {f.status === 'arrived' && admin && <button type="button" className="btn primary" onClick={() => setM('release')}>放货 →</button>}
          {f.status === 'arrived' && !admin && <span className="small muted">已到货，等中方决定放货</span>}
          {f.status === 'released' && can(role, 'fob_advance') && <button type="button" className="btn primary" onClick={() => setM('ship')}>{f.control === 'warehouse' ? '出库 →' : '已通知物流放货 →'}</button>}
          {!['cancelled', 'closed'].includes(f.status) && can(role, 'fob_pay') && <button type="button" className="btn" onClick={() => setM('pay')}>登记收款</button>}
          {admin && ['arrived', 'released', 'shipped'].includes(f.status) && lines.some((l) => leftOf(f, l) > 0) && <button type="button" className="btn" onClick={() => setM('local')}>客户不要了 → 转本地</button>}
        </div>
      </div>
      {price && (
        <div className="kpis k2m" style={{ gridTemplateColumns: 'repeat(4, minmax(0,1fr))' }}>
          {[['金额', money(f.total, f.currency)], [`订金 ${N(f.deposit_pct)}%`, money(deposit, f.currency)], ['已收', money(f.paid, f.currency)], ['待收', money(Math.max(due, 0), f.currency)]].map(([l, v], i) => (
            <div key={l} className="kpi" style={{ cursor: 'default' }}><div className="t" style={{ fontSize: 14 }}>{l}</div><BigNum size={22}>{v}</BigNum>
              {i === 1 && N(f.total) > 0 && (N(f.paid) >= deposit ? <Pill tone="green">订金已到</Pill> : <Pill tone="amber">订金还差 {money(deposit - N(f.paid), f.currency)}</Pill>)}</div>))}
        </div>)}
      <div className="card"><Grid id="fob-lines" columns={cols} rows={lines} foot={(rs) => ({ code: `${rs.length} 行`, qty: rs.reduce((a, l) => a + N(l.qty), 0) })} /></div>
      <div className="grid2" style={{ marginTop: 12 }}>
        <div className="card card-b"><h3 style={{ marginTop: 0 }}>收款</h3>
          {pays.length === 0 ? <div className="muted small">还没收款</div> : <Grid id="fob-pays" table="fob_payments" noTools rows={pays} columns={[
            { key: 'on', label: '日期', w: 100, value: (p) => dDate(p.on_date) },
            { key: 'kind', label: '类型', w: 70, value: (p) => ({ deposit: '订金', balance: '尾款', other: '其他' })[p.kind] },
            { key: 'method', label: '收到哪', w: 110, value: (p) => p.account || PAY_METHODS[p.method], render: (p) => (p.account || <span className="muted" title="0105 之前登记的，没进资金账户">{PAY_METHODS[p.method]}（没进账户）</span>) },
            { key: 'amount', label: '金额', w: 110, align: 'right', value: (p) => (price ? N(p.amount) : null), render: (p) => (price ? money(p.amount, f.currency) : '—') },
            { key: 'proof', label: '凭证', w: 50, value: (p) => (p.proof ? '有' : ''), render: (p) => (p.proof ? <Thumb src={p.proof} size={26} /> : <Pill tone="red">没凭证</Pill>) },
          ]} />}
        </div>
        <div className="card card-b"><h3 style={{ marginTop: 0 }}>操作记录</h3>
          <ul className="timeline">{events.map((e) => <li key={e.id}><b>{({ created: '申请', price: '定价', code: '挂编码', purchasing: '下采购', in_transit: '发货在途', arrived: '到货', received: '入 FOB 仓', eta: '改预计到货日期', port: '到港', pickup: '提货', kd_in: '金蝶入库', kd_check: '互检', payment: '收款', released: '放货', shipped: '出库', cancelled: '取消', to_local: '客户不要了 → 转本地' })[e.action] || e.action}{e.action === 'shipped' && e.detail?.partial ? '（分批）' : ''}</b>
            <span className="muted small"> {dt(e.at)}</span>{e.action === 'released' && e.detail?.note && <div className="small">原因：{e.detail.note}</div>}{e.action === 'to_local' && <div className="small">进 {e.detail?.warehouse} 仓 · {e.detail?.reason}</div>}{e.action === 'code' && <div className="small">{e.detail?.was} → {e.detail?.model}</div>}{e.action === 'payment' && price && <div className="small">{({ deposit: '订金', balance: '尾款', other: '其他' })[e.detail?.kind] || ''} {money(e.detail?.amount, f.currency)}{e.detail?.account ? ` · ${e.detail.account}` : ''}</div>}</li>)}</ul>
        </div>
      </div>
      {m === 'purchase' && <SimpleForm title="下采购" fields={[['po_no', '采购单号（金蝶）', true]]} note={price && N(f.paid) < deposit ? `订金 ${N(f.deposit_pct)}% 是 ${money(deposit, f.currency)}，现在只收了 ${money(f.paid, f.currency)}。常规是先收订金再下采购——确定要先下？` : null} onClose={() => setM(null)} onOk={(v) => act('已下采购', `select app.fob_advance($1,'purchasing',$2)`, [f.id, JSON.stringify(v)])} />}
      {m === 'transit' && <SimpleForm title="已发货（在途）" fields={[['logistics', '物流公司'], ['tracking', '物流单号'], ['eta', '预计到货', false, 'date', '']]} onClose={() => setM(null)} onOk={(v) => act('已标记在途', `select app.fob_advance($1,'in_transit',$2)`, [f.id, JSON.stringify(v)])} />}
      {m === 'cancel' && <SimpleForm title="取消 FOB 项目" fields={[['note', '原因', true]]} onClose={() => setM(null)} onOk={(v) => act('已取消', `select app.fob_advance($1,'cancelled',$2)`, [f.id, JSON.stringify(v)])} />}
      {m === 'release' && <SimpleForm title={due > 0 ? `放货（还差 ${money(due, f.currency)} 没收）` : '放货'} fields={[['note', due > 0 ? '没收齐也放的原因' : '备注', due > 0]]} onClose={() => setM(null)} onOk={(v) => act('已放货', `select app.fob_release($1,$2)`, [f.id, v.note || ''])} />}
      {m === 'receive' && <ReceiveFob f={f} lines={lines} onClose={() => setM(null)} act={act} />}
      {m === 'ship' && <ShipFob f={f} lines={lines} onClose={() => setM(null)} act={act} />}
      {m === 'local' && <ToLocalFob f={f} lines={lines} onClose={() => setM(null)} act={act} />}
      {codeFor && <CodeFob line={codeFor} onClose={() => setCodeFor(null)} act={(msg, sql, p) => act(msg, sql, p).then(() => setCodeFor(null))} />}
      <FobDirectCard projectId={f.id} />
      {m === 'pay' && <PayFob f={f} deposit={deposit} due={due} onClose={() => setM(null)} act={act} />}
    </>
  );
}

export function SimpleForm({ title, fields, onClose, onOk, note }) {
  const [v, setV] = useState(Object.fromEntries(fields.map(([k, , , type, def]) => [k, def !== undefined ? def : type === 'date' ? today() : ''])));
  const ok = fields.every(([k, , req]) => !req || String(v[k] || '').trim());
  return (
    <Modal title={title} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!ok} onClick={() => onOk(v)}>确定</button></>}>
      {note && <div className="banner warn" style={{ marginBottom: 10 }}>{note}</div>}
      <div className="stack">{fields.map(([k, l, req, type]) => (
        <div key={k} className={`field ${req ? 'req' : ''}`}><label>{l}</label>
          {type === 'date' ? <DatePicker value={v[k]} label={v[k] ? '' : '选日期'} onChange={(x) => setV({ ...v, [k]: x })} /> : <input className="in" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />}</div>))}</div>
    </Modal>
  );
}

// 0105: 没编码的新货 —— 物料里建好编码后挂到这一行
function CodeFob({ line, onClose, act }) {
  const { org } = useApp();
  const [pid, setPid] = useState('');
  const { data: prods } = useData(() => q(PRODUCTS_SQL, [org]), [org]);
  return (
    <Modal title={`给「${line.model}」挂编码`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button>
      <button type="button" className="btn primary" disabled={!pid} onClick={() => act('已挂编码', `select app.set_fob_line_product($1,$2)`, [line.id, pid])}>挂上</button></>}>
      <div className="stack">
        <div className="small muted">还没有这个编码？先到「物料与定价」建档，再回来挂。</div>
        {prods ? <ProdPick products={prods} value={pid} onChange={setPid} autoFocus /> : <div className="muted">加载中…</div>}
      </div>
    </Modal>
  );
}

function ReceiveFob({ f, lines, onClose, act }) {
  const open = lines.filter((l) => l.qty > l.qty_received);
  const [v, setV] = useState(Object.fromEntries(open.map((l) => [l.id, String(l.qty - l.qty_received)])));
  return (
    <Modal title="到货入 FOB 仓" onClose={onClose} footer={<>{open.some((l) => !l.product_id) && <span className="small muted">没编码的行先在 FOB 单的「编码」列点「挂编码」</span>}<span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button>
      <button type="button" className="btn primary" onClick={() => act('已入 FOB 仓', `select app.fob_receive($1,$2)`, [f.id, JSON.stringify(open.filter((l) => l.product_id && Number(v[l.id]) > 0).map((l) => ({ line_id: l.id, qty: Number(v[l.id]) })))])}>入库</button></>}>
      <Grid id="fob-receive" noTools rows={open} columns={[
        { key: 'model', label: '型号', w: 200, value: (l) => l.model, render: (l) => <>{l.category ? <span className="pill blue" style={{ marginRight: 4 }}>{l.category}</span> : null}<ModelLink id={l.product_id} model={l.model} /> {!l.product_id && <Pill tone="amber">没编码</Pill>}</> },
        { key: 'left', label: '还没到', w: 80, value: (l) => l.qty - l.qty_received },
        { key: 'now', label: '这次到了', w: 100, fill: true, value: (l) => v[l.id], edit: (l) => ({ type: 'number', value: v[l.id] ?? '', disabled: !l.product_id, onChange: (x) => setV((o) => ({ ...o, [l.id]: String(x ?? '').replace(/\D/g, '') })) }) },
      ]} />
    </Modal>
  );
}

// 0081: 可以分批出 —— 每行填这次出多少 (默认剩下的全出); 出完才变「已出库」
const leftOf = (f, l) => Math.max(0, (f.control === 'warehouse' ? N(l.qty_received) : N(l.qty)) - N(l.qty_shipped) - N(l.qty_local));
function ShipFob({ f, lines, onClose, act }) {
  const open = lines.filter((l) => leftOf(f, l) > 0);
  const [v, setV] = useState(Object.fromEntries(open.map((l) => [l.id, String(leftOf(f, l))])));
  const [proof, setProof] = useState(''); const [note, setNote] = useState('');
  const all = open.every((l) => Number(v[l.id]) === leftOf(f, l));
  const rows = open.filter((l) => Number(v[l.id]) > 0).map((l) => ({ line_id: l.id, qty: Number(v[l.id]) }));
  return (
    <Modal wide title={f.control === 'warehouse' ? '出库（从 FOB 仓扣）' : '通知物流放货'} onClose={onClose}
      footer={<><span className="small muted">{all ? '这次全部出完' : '分批出：没出的留在 FOB，下次再出'}</span><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button>
        <button type="button" className="btn primary" disabled={!proof || !rows.length} onClick={() => act(all ? '已全部出库' : '已出这一批', `select app.fob_ship2($1,$2,$3,$4)`, [f.id, all ? null : JSON.stringify(rows), proof, note || null])}>确认出库</button></>}>
      <div className="stack">
        <Grid id="fob-ship" noTools rows={open} columns={[
          { key: 'code', label: '编码', w: 90, render: (l) => <span className="mono">{l.code || '—'}</span> },
          { key: 'model', label: '型号', w: 190, render: (l) => <>{l.category ? <span className="pill blue" style={{ marginRight: 4 }}>{l.category}</span> : null}<ModelLink id={l.product_id} model={l.model} /></> },
          { key: 'left', label: '还能出', w: 80, value: (l) => leftOf(f, l) },
          { key: 'now', label: '这次出', w: 100, fill: true, value: (l) => Number(v[l.id] || 0), edit: (l) => ({ type: 'number', value: v[l.id], onChange: (x) => setV((y) => ({ ...y, [l.id]: String(Math.min(leftOf(f, l), Number(String(x ?? '').replace(/\D/g, '') || 0))) })) }) },
        ]} />
        <div className="field"><label>备注</label><input className="in" value={note} onChange={(e) => setNote(e.target.value)} /></div>
        <div className="field req"><label>凭证（提货单 / 物流放货截图）</label><PhotoInput value={proof} onChange={setProof} /></div></div>
    </Modal>
  );
}

// 0081: 客户不要了 → 没出的货转进 LA / 9S 仓当本地货卖; 多收的订金怎么处理由中方选
function ToLocalFob({ f, lines, onClose, act }) {
  const open = lines.filter((l) => leftOf(f, l) > 0 || (f.control !== 'warehouse' && N(l.qty) - N(l.qty_shipped) - N(l.qty_local) > 0));
  const [v, setV] = useState(Object.fromEntries(open.map((l) => [l.id, String(leftOf(f, l))])));
  const [wh, setWh] = useState('LA'); const [dep, setDep] = useState('credit'); const [why, setWhy] = useState('');
  const rows = open.filter((l) => Number(v[l.id]) > 0).map((l) => ({ line_id: l.id, qty: Number(v[l.id]) }));
  const val = rows.reduce((a, r) => a + r.qty * N(open.find((l) => l.id === r.line_id)?.unit_price), 0);
  const left = N(f.total) - val, over = Math.max(0, N(f.paid) - left);
  return (
    <Modal wide risk="red" title="客户不要了 → 转本地入库" onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>取消</button>
        <button type="button" className="btn primary" disabled={!why.trim() || !rows.length} onClick={() => act('已转本地入库', `select app.fob_to_local($1,$2,$3,$4,$5)`, [f.id, JSON.stringify(rows), wh, why.trim(), dep])}>确认转本地</button></>}>
      <div className="stack">
        <Grid id="fob-tolocal" noTools rows={open} columns={[
          { key: 'code', label: '编码', w: 90, render: (l) => <span className="mono">{l.code || <Pill tone="amber">没编码</Pill>}</span> },
          { key: 'model', label: '型号', w: 190, render: (l) => <>{l.category ? <span className="pill blue" style={{ marginRight: 4 }}>{l.category}</span> : null}<ModelLink id={l.product_id} model={l.model} /></> },
          { key: 'left', label: '没出的', w: 80, value: (l) => leftOf(f, l) },
          { key: 'now', label: '转本地', w: 100, fill: true, value: (l) => Number(v[l.id] || 0), edit: (l) => ({ type: 'number', value: v[l.id], onChange: (x) => setV((y) => ({ ...y, [l.id]: String(Math.min(leftOf(f, l), Number(String(x ?? '').replace(/\D/g, '') || 0))) })) }) },
        ]} />
        <div className="grid2">
          <div className="field req"><label>转进哪个仓</label><Choice value={wh} onChange={setWh} flat options={[['LA', 'LA 仓'], ['9S', '9S 仓']]} /></div>
          <div className="field req"><label>多收的订金</label><Choice value={dep} onChange={setDep} flat options={[['credit', '转成预付款'], ['keep', '不退'], ['refund', '退给客户']]} /></div>
        </div>
        <div className="banner warn">转完以后这张 FOB 的货款 <b>{money(left, f.currency)} {f.currency}</b>，已收 <b>{money(f.paid, f.currency)}</b>{over > 0 ? <>，多收 <b className="red-t2">{money(over, f.currency)}</b>：{dep === 'credit' ? '记进客户总账当预付款（下次买货抵扣）' : dep === 'keep' ? '不退，只记一笔' : '要退给客户，记得去资金账户登记退款'}</> : '，没有多收的订金'}。</div>
        <div className="field req"><label>原因（客户为什么不要了）</label><input className="in" value={why} onChange={(e) => setWhy(e.target.value)} /></div>
      </div>
    </Modal>
  );
}

function PayFob({ f, deposit, due, onClose, act }) {
  const { org } = useApp();
  const [v, setV] = useState({ kind: N(f.paid) < deposit ? 'deposit' : 'balance', amount: String(Math.max(N(f.paid) < deposit ? deposit - N(f.paid) : due, 0)), date: today(), account: '', proof: '', note: '' });
  const [tried, setTried] = useState(false);
  // 0105: FOB 收款也要进资金账户 + 必须有凭证（同普通收款）；收款方式跟着账户走
  const { data: accs } = useData(() => q(`select id, name, kind, currency from app.cash_accounts where org_id = $1 and active order by sort nulls last, name`, [org]).catch(() => []), [org]);
  const mine = (accs || []).filter((a) => a.currency === f.currency);
  const [way, setWay] = useState('local'); const [d, setD] = useDirectForm(f);   // 566: 国内直付人民币 —— 不进本地账户
  const ok = way === 'direct' ? Number(d.amount_cny) > 0 && d.payer.trim() && v.proof : Number(v.amount) > 0 && v.account && v.proof;
  const save = () => { setTried(true); if (!ok) return;
    if (way === 'direct') { rememberDirect(d); return act('已登记国内直付，等国内确认到账后才冲这张单', `select app.fob_direct_register($1,$2)`, [f.id, JSON.stringify({ ...d, amount_cny: Number(d.amount_cny), kind: v.kind, on_date: v.date, proof: v.proof, note: v.note || null })]); }
    act('已登记收款，已进资金账户', `select app.record_fob_payment2($1,$2)`, [f.id, JSON.stringify({ kind: v.kind, amount: Number(v.amount), on_date: v.date, account_id: v.account, proof: v.proof, note: v.note || null })]); };
  return (
    <Modal title="登记 FOB 收款" onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" onClick={save}>保存</button></>}>
      <div className="stack">
        <div className="field"><label>钱付到哪</label><div className="seg">{[['local', '付到科特的账户'], ['direct', '国内直付人民币']].map(([k, l]) => <button type="button" key={k} className={way === k ? 'on' : ''} onClick={() => setWay(k)}>{l}</button>)}</div></div>
        <div className="seg">{[['deposit', '订金'], ['balance', '尾款'], ['other', '其他']].map(([k, l]) => <button type="button" key={k} className={v.kind === k ? 'on' : ''} onClick={() => setV({ ...v, kind: k })}>{l}</button>)}</div>
        {way === 'direct' && <><div className="field"><label>付款日期</label><DatePicker value={v.date} onChange={(x) => setV({ ...v, date: x })} /></div><DirectFields d={d} setD={setD} tried={tried} /></>}
        {way === 'local' && <div className="grid2"><div className="field req"><label>金额 {f.currency}</label><MoneyIn className={`in ${tried && !(Number(v.amount) > 0) ? 'err-in' : ''}`} inputMode="numeric" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value.replace(/[^\d.]/g, '') })} /></div>
          <div className="field"><label>日期</label><DatePicker value={v.date} onChange={(x) => setV({ ...v, date: x })} /></div></div>}
        {way === 'local' && <div className="field req"><label>收到哪个账户</label>
          {accs && !mine.length ? <div className="banner warn">没有 {f.currency} 的资金账户，先到「收款与总账 → 资金账户」建一个</div>
            : <OptChoice optKey="cash_accounts" title="资金账户" data value={v.account} onChange={(x) => setV({ ...v, account: x })} options={mine.map((a) => [a.id, a.name, a.currency])} placeholder="选账户…" err={tried && !v.account} flat={false} style={{ width: 240 }} />}</div>}
        <div className={`field req ${tried && !v.proof ? 'err' : ''}`}><label>付款凭证（现金也要拍照）</label><PhotoInput value={v.proof} onChange={(x) => setV({ ...v, proof: x })} />
          {tried && !v.proof && <div className="small" style={{ color: 'var(--red, #c0392b)' }}>没有凭证不算收款</div>}</div>
      </div>
    </Modal>
  );
}
