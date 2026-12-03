// 销售拜访 (Frank 2026-10-29): 照飞书 Fiche de visite 的字段. 新店现场建潜客 (临时编码), 门店照片必拍.
import { CustLink } from '../components/Archives.jsx';
import { baseOf } from '../lib/optRegistry.js';
import LocPick from '../components/LocPick.jsx';
import { hasAny as hasAnyRole } from '../lib/domain.js';
import React, { useEffect, useState } from 'react';
import { takeWorkCust } from '../lib/dirWork.js';
import { OptChoice } from '../components/Opts.jsx';
import { q, call } from '../db/client.js';
import * as Q from '../db/queries.js';
import { useApp, useData, Modal, PhotoInput, Thumb, PhoneInput, MoneyIn, usePeriod, PeriodBar, useKeep, clearKeep } from '../components/ui.jsx';
import Grid from '../components/Grid.jsx';
import CustomerSelect from '../components/CustomerSelect.jsx';
import { ResultPill, FollowDate, resultName } from '../components/Crm.jsx';
import { CustomerDrawer } from './Customers.jsx';
import { can } from '../lib/domain.js';
import { dDate, dt, friendlyError } from '../lib/format.js';
import { MetricStrip } from '../components/Metric.jsx';

export default function Visits() {
  const { org, role } = useApp();
  const P = usePeriod('visits'); const range = [P.from, P.to];
  const [form, setForm] = useState(false);
  useEffect(() => { const c = takeWorkCust('visits'); if (c) setForm({ cust: c }); }, []);   // 508: 从指令「去做」跳过来 → 直接记这个客户的拜访
  const [open, setOpen] = useState(null);
  const { data } = useData(() => q(Q.visitsList, [org, range[0], range[1]]), [org, range[0], range[1]]);
  if (!data) return <div className="empty">加载中…</div>;
  const cols = [
    { key: 'at', label: '时间', w: 130, value: (r) => r.at, render: (r) => dt(r.at) },
    { key: 'photo', label: '照片', w: 60, render: (r) => r.photo && <Thumb src={r.photo} size={32} group="visits" label={r.name} /> },
    { key: 'name', label: '客户', w: 180, value: (r) => `${r.code || r.temp_code} ${r.name}`,
      render: (r) => <><span className="mono muted">{r.code || r.temp_code}</span> <CustLink id={r.customer_id} name={r.name} />{r.status === 'prospect' && <span className="muted small"> 潜客</span>}</> },
    { key: 'city', label: '城市', w: 90 },
    { key: 'result', label: '结果', w: 90, value: (r) => resultName(r.result), render: (r) => <ResultPill v={r.result} /> },
    { key: 'products_wanted', label: '想要的货', w: 160 },
    { key: 'monthly_qty', label: '月用量', w: 70 },
    { key: 'buys_from', label: '现在从哪买', w: 110 },
    { key: 'note', label: '说明', w: 180 },
    { key: 'next_follow_on', label: '下次跟进', w: 100, render: (r) => dDate(r.next_follow_on) },
    { key: 'staff', label: '销售', w: 80 },
  ];
  return (
    <>
      <div className="pagehead"><div><div className="eyebrow">Visites commerciales</div><h1>客户拜访</h1>
        <div className="sub">每次上门填一张：门店照片必拍，新店直接建潜客（自动临时编码），转正式和定档位归中方。</div></div>
        <PeriodBar p={P}>{can(role, 'prospect') && <button type="button" className="btn primary" onClick={() => setForm(true)}>＋ 记一次拜访</button>}</PeriodBar>
      </div>
      <MetricStrip ids={['visit.conv', 'visit.n']} from={P.from} to={P.to} />
      <div className="card">
        <Grid id="visits" table="visits" columns={cols} rows={data} onRowClick={(r) => setOpen(r.customer_id)} empty="这段时间没有拜访记录"
          tools={<><span className="small muted">{data.length} 次拜访 · {new Set(data.map((r) => r.customer_id)).size} 家店</span></>} />
      </div>
      {form && <VisitModal initCust={form.cust} onClose={() => setForm(false)} />}
      {open && <CustomerDrawer id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function VisitModal({ onClose, initCust }) {
  const { org, role, toast, refresh } = useApp();
  // 手机上填到一半被打断 / 误关 → 本机自动存 3 天 (11-26 长表单规则); 从客户档案点进来 (initCust) 的不存
  const ks = initCust ? null : 'visit';
  const [mode, setMode] = useKeep(ks, 'mode', initCust ? 'old' : 'new');
  const [cust, setCust] = useKeep(ks, 'cust', initCust || '');
  const [p, setP] = useKeep(ks, 'p', { name: '', phone: '', city: '', zone: '', market: '', shop_type: '' });
  const [f, setF] = useKeep(ks, 'f', { photo: '', location: '', activity: '', products_wanted: '', monthly_qty: '', buys_from: '', transport: '', nearby_suppliers: '', result: '', note: '', next_follow_on: '' });
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const { data: customers } = useData(() => q(Q.customers, [org]), [org]);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e?.target ? e.target.value : e }));
  const setPv = (k) => (e) => setP((x) => ({ ...x, [k]: e.target ? e.target.value : e }));
  const locate = () => navigator.geolocation?.getCurrentPosition(
    (pos) => setF((x) => ({ ...x, location: `${pos.coords.latitude.toFixed(5)},${pos.coords.longitude.toFixed(5)}` })),
    () => toast('拿不到定位，可以手写地标', 'err'), { timeout: 8000 });
  const okCust = mode === 'old' ? !!cust : p.name.trim() && p.phone.trim();
  const save = async () => {
    setTried(true);
    if (!okCust || !f.photo || !f.result) { toast(`还差：${[!okCust && (mode === 'old' ? '客户' : '店名和电话'), !f.photo && '门店照片', !f.result && '结果'].filter(Boolean).join('、')}`, 'err'); return; }
    setBusy(true);
    try {
      let id = cust;
      if (mode === 'new') {
        [{ id }] = await call(role, `select app.create_prospect($1,$2,$3,$4,$5) as id`, [org, p.name, p.phone, p.city,
          JSON.stringify({ market: p.market || null, zone: p.zone || null, shop_type: p.shop_type || null, source: 'visit', location: f.location || null })]);
      }
      await call(role, `select app.log_visit($1,$2,$3)`, [id, f.result, JSON.stringify({ ...f, city: p.city || null, zone: p.zone || null, market: p.market || null })]);
      toast(mode === 'new' ? `已建潜客并记录拜访：${p.name.toUpperCase()}` : '已记录拜访'); if (ks) clearKeep(ks); refresh(); onClose();
    } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  return (
    <Modal wide title="记一次拜访" onClose={onClose}
      footer={<><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button>
        <button type="button" className="btn primary" disabled={busy} onClick={save}>{busy ? '保存中…' : '保存'}</button></>}>
      <div className="stack">
        <div className="seg">{[['new', '新店（建潜客）'], ['old', '老客户 / 已有潜客']].map(([v, l]) => <button type="button" key={v} className={mode === v ? 'on' : ''} onClick={() => setMode(v)}>{l}</button>)}</div>
        {mode === 'old' ? (
          <div className="grid2">
            <div className="field req" style={{ gridColumn: '1 / -1' }}><label>客户 <span className="muted small">（{hasAnyRole(role, ['sales', 'recycler']) && !hasAnyRole(role, ['manager', 'sales_manager', 'hotline', 'recycle_manager']) ? '只列你名下的客户，可以搜名字 / 电话 / 编码' : '可以搜名字 / 电话 / 编码'}）</span></label>{customers && <CustomerSelect onlyActive={false} customers={customers.map((c) => ({ ...c, code: c.code || c.temp_code }))} value={cust}
              onChange={(id) => { setCust(id); const c = customers.find((x) => x.id === id); if (c) setP((o) => ({ ...o, city: c.city || '', zone: c.zone || '', market: c.market || '' })); }} />}</div>
            {cust && <LocPick value={p} onChange={(x) => setP((o) => ({ ...o, city: x.city || '', zone: x.zone || '', market: x.market || '' }))} />}
          </div>
        ) : (
          <div className="grid2">
            <div className="field req"><label>店名</label><input className="in" value={p.name} onChange={setPv('name')} /></div>
            <div className="field req"><label>电话</label><PhoneInput value={p.phone} onChange={(v) => setP((x) => ({ ...x, phone: v }))} /></div>
            <LocPick value={p} onChange={(x) => setP((o) => ({ ...o, city: x.city || '', zone: x.zone || '', market: x.market || '' }))} />
            <div className="field"><label>店铺类型</label><div className="chips">{['Wholesale shop', 'Retail shop', 'Repair shop'].map((v) =>
              <button type="button" key={v} className={`chip ${p.shop_type === v ? 'on' : ''}`} onClick={() => setPv('shop_type')(p.shop_type === v ? '' : v)}>{v}</button>)}</div></div>
          </div>)}
        <div className="grid2">
          <div className="field req"><label>门店照片</label><PhotoInput value={f.photo} onChange={set('photo')} label="拍门店" invalid={tried && !f.photo} /></div>
          <div className="field"><label>位置</label><div className="row" style={{ gap: 6 }}><input className="in" value={f.location} onChange={set('location')} placeholder="地标 / 坐标" /><button type="button" className="btn sm" onClick={locate}>⌖ 定位</button></div></div>
          <div className="field"><label>主营</label><OptChoice optKey="visit_activity" title="店铺做什么" value={f.activity} onChange={(v) => set('activity')(v)} options={baseOf('visit_activity')} empty="—" /></div>
          <div className="field"><label>想要的货</label><input className="in" value={f.products_wanted} onChange={set('products_wanted')} placeholder="LCD TECNO / BATTERY …" /></div>
          <div className="field"><label>月用量（件）</label><MoneyIn className="in" inputMode="numeric" value={f.monthly_qty} onChange={(e) => set('monthly_qty')(e.target.value.replace(/\D/g, ''))} style={{ maxWidth: 120 }} /></div>
          <div className="field"><label>现在从哪买</label><input className="in" value={f.buys_from} onChange={set('buys_from')} placeholder="Adjamé / 某某批发" /></div>
          <div className="field"><label>怎么拿货</label><OptChoice optKey="visit_transport" title="怎么拿货" value={f.transport} onChange={(v) => set('transport')(v)} options={baseOf('visit_transport')} empty="—" /></div>
          <div className="field"><label>附近同行</label><input className="in" value={f.nearby_suppliers} onChange={set('nearby_suppliers')} /></div>
        </div>
        <div className="field req"><label>结果</label><OptChoice optKey="visit_results" title="拜访结果" value={f.result} onChange={(v) => set('result')(v)} /></div>
        <div className="field"><label>说明</label><input className="in" value={f.note} onChange={set('note')} /></div>
        <div className="field"><label>下次跟进</label><FollowDate value={f.next_follow_on} onChange={set('next_follow_on')} /></div>
      </div>
    </Modal>
  );
}
