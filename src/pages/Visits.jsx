// 销售拜访 (Frank 2026-10-29): 照飞书 Fiche de visite 的字段. 新店现场建潜客 (临时编码), 门店照片必拍.
import ScopeChip from '../components/ScopeChip.jsx';
import { CustLink } from '../components/Archives.jsx';
import { baseOf } from '../lib/optRegistry.js';
import LocPick from '../components/LocPick.jsx';
import { hasAny as hasAnyRole } from '../lib/domain.js';
import React, { useEffect, useState } from 'react';
import { takeWorkCust } from '../lib/dirWork.js';
import { OptChoice } from '../components/Opts.jsx';
import { q, call } from '../db/client.js';
import * as Q from '../db/queries.js';
import { fmtPhone } from '../lib/phone.js';
import { useApp, useData, Modal, PhotoInput, Thumb, PhoneInput, MoneyIn, usePeriod, PeriodBar, Choice } from '../components/ui.jsx';
import { useWip, WipBar } from '../components/Wip.jsx';
import { WantLines, useInqCatalog, hasWant, linesForSubmit, inqText, CopyInq } from '../components/WantLines.jsx';
import Grid from '../components/Grid.jsx';
import CustomerSelect from '../components/CustomerSelect.jsx';
import { ResultPill, FollowDate, resultName } from '../components/Crm.jsx';
import { CustomerDrawer } from './Customers.jsx';
import { can } from '../lib/domain.js';
import { dDate, dt, friendlyError } from '../lib/format.js';
import { MetricStrip } from '../components/Metric.jsx';

// 607（Frank 12-10）：按人看 —— 每个销售这段时间拜访几次、几次下单 / 要报价、转化率；点名字只看他的
function peopleOf(data, pick, onPick) {
  const m = new Map();
  for (const r of data) { const id = r.employee_id || ''; const x = m.get(id) || { id, name: r.staff || '没挂人', n: 0, order: 0, quote: 0, cust: new Set(), inq: 0 }; x.n++; if (r.result === 'order') x.order++; if (r.result === 'quote') x.quote++; if (r.inquiry_id) x.inq++; x.cust.add(r.customer_id); m.set(id, x); }
  const rows = [...m.values()].map((x) => ({ ...x, cust: x.cust.size, rate: x.n ? `${Math.round(((x.order + x.quote) / x.n) * 100)}%` : '—' })).sort((a, b) => b.n - a.n);
  const T = { n: data.length, order: data.filter((r) => r.result === 'order').length, quote: data.filter((r) => r.result === 'quote').length, inq: data.filter((r) => r.inquiry_id).length };
  return { title: '按人看', pick, onPick, rows,
    cols: [{ key: 'name', label: '谁', w: 140 }, { key: 'n', label: '拜访', w: 70, type: 'number' }, { key: 'cust', label: '见了几家', w: 80, type: 'number' }, { key: 'order', label: '下单', w: 70, type: 'number' }, { key: 'quote', label: '要报价', w: 70, type: 'number' }, { key: 'inq', label: '建了询单', w: 80, type: 'number' }, { key: 'rate', label: '转化率', w: 80 }],
    foot: { name: `${rows.length} 人合计`, n: T.n, order: T.order, quote: T.quote, inq: T.inq, rate: T.n ? `${Math.round(((T.order + T.quote) / T.n) * 100)}%` : '—' } };
}

export default function Visits() {
  const { org, role } = useApp();
  const P = usePeriod('visits'); const range = [P.from, P.to];
  const [form, setForm] = useState(false);
  useEffect(() => { const c = takeWorkCust('visits'); if (c) setForm({ cust: c }); }, []);   // 508: 从指令「去做」跳过来 → 直接记这个客户的拜访
  const [open, setOpen] = useState(null);
  const [emp, setEmp] = useState('');   // 12-03：中方 / 主管看某一个人的拜访（底层员工本来就只看到自己的）
  const { data } = useData(() => q(Q.visitsList, [org, range[0], range[1]]), [org, range[0], range[1]]);
  if (!data) return <div className="empty">加载中…</div>;
  const staffs = [...new Map(data.filter((r) => r.employee_id).map((r) => [r.employee_id, r.staff || '?'])).entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  const rows = emp ? data.filter((r) => r.employee_id === emp) : data;
  const cols = [
    { key: 'at', label: '时间', w: 130, value: (r) => r.at, render: (r) => dt(r.at) },
    { key: 'photo', label: '照片', w: 60, render: (r) => r.photo && <Thumb src={r.photo} size={32} group="visits" label={r.name} /> },
    { key: 'name', label: '客户', w: 180, value: (r) => `${r.code || r.temp_code} ${r.name}`,
      render: (r) => <><span className="mono muted">{r.code || r.temp_code}</span> <CustLink id={r.customer_id} name={r.name} />{r.status === 'prospect' && <span className="muted small"> 潜客</span>}</> },
    { key: 'zone', label: '区 / 市场', w: 140, value: (r) => [r.zone || r.city, r.market].filter(Boolean).join(' · ') },
    { key: 'result', label: '结果', w: 90, value: (r) => resultName(r.result), render: (r) => <ResultPill v={r.result} /> },
    { key: 'products_wanted', label: '想要的货', w: 160 },
    { key: 'inq', label: '询单', w: 70, value: (r) => (r.inquiry_id ? '有' : ''), render: (r) => (r.inquiry_id ? <span className="pill blue">有询单</span> : '') },
    { key: 'monthly_qty', label: '月用量', w: 70 },
    { key: 'buys_from', label: '现在从哪买', w: 110 },
    { key: 'note', label: '说明', w: 180 },
    { key: 'next_follow_on', label: '下次跟进', w: 100, render: (r) => dDate(r.next_follow_on) },
    { key: 'staff', label: '销售', w: 80 },
  ];
  return (
    <>
      <div className="pagehead"><div><div className="eyebrow">Visites commerciales</div><h1>客户拜访 <ScopeChip kind="cust" /></h1>
        <div className="sub">每次上门填一张：门店照片必拍，客户要货就当场填型号数量，同时建询单。每个人只看到自己的拜访，主管看手下的。</div></div>
        <PeriodBar p={P}>{can(role, 'prospect') && <button type="button" className="btn primary" onClick={() => setForm(true)}>＋ 记一次拜访</button>}</PeriodBar>
      </div>
      <MetricStrip tag={P.period === 'month' ? '本月' : P.label} ids={['visit.conv', 'visit.n']} from={P.from} to={P.to} emp={emp || null} people={staffs.length > 1 ? peopleOf(data, emp, setEmp) : null} />
      <div className="card">
        <Grid id="visits" listCard={{ title: 'name', right: 'result', tags: ['photo', 'products_wanted', 'note', 'inq'], foot: ['at', 'zone', 'staff', 'next_follow_on'] }} table="visits" columns={cols} rows={rows} onRowClick={(r) => setOpen(r.customer_id)} empty="这段时间没有拜访记录"
          tools={<>{staffs.length > 1 && <Choice size="sm" flat={false} width={150} value={emp} onChange={setEmp} options={[['', '所有人'], ...staffs]} />}<span className="small muted">{rows.length} 次拜访 · {new Set(rows.map((r) => r.customer_id)).size} 家店</span></>} />
      </div>
      {form && <VisitModal initCust={form.cust} onClose={() => setForm(false)} />}
      {open && <CustomerDrawer id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

export function VisitModal({ onClose, initCust, linkInq }) {
  const { org, role, toast, refresh } = useApp();
  // 12-03 Frank：填一项存一项（服务器 + 本机），走开 / 断网回来接着填；每人只有一张没填完的拜访，填完提交或作废才能开下一张
  const INIT = { mode: initCust ? 'old' : 'new', cust: initCust || '', p: { name: '', phone: '', city: '', zone: '', market: '', shop_type: '' },
    f: { photo: '', location: '', activity: '', products_wanted: '', monthly_qty: '', buys_from: '', transport: '', nearby_suppliers: '', result: '', note: '', next_follow_on: '' }, lines: [], wantNote: '' };
  const W = useWip('visit', INIT, (v) => !v.cust && !v.p.name && !v.p.phone && !v.f.photo && !v.f.result && !(v.lines || []).length);
  const { mode, cust, p, f, lines, wantNote } = W.v;
  const otherOpen = W.resumed && initCust && W.v.cust && W.v.cust !== initCust;   // 点了别的客户，但手上还有一张没填完的
  useEffect(() => { if (W.loaded && !W.resumed && initCust) W.set({ mode: 'old', cust: initCust }); }, [W.loaded]);   // eslint-disable-line react-hooks/exhaustive-deps
  const setMode = (x) => W.set({ mode: x }); const setCust = (x) => W.set({ cust: x });
  const setP = (fn) => W.set((v) => ({ ...v, p: typeof fn === 'function' ? fn(v.p) : fn }));
  const setF = (fn) => W.set((v) => ({ ...v, f: typeof fn === 'function' ? fn(v.f) : fn }));
  const setLines = (x) => W.set({ lines: x });
  const cat = useInqCatalog();
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [done, setDone] = useState(null);
  // 600（12-10 Frank）：这次填的地区 / 电话和档案对不上 → 先逐项核实是档案错了还是这次填错了，核实完才保存，档案以核实后的为准
  const [diffs, setDiffs] = useState(null); const [pick, setPick] = useState({});
  const { data: customers } = useData(() => q(Q.customers, [org]), [org]);
  const { data: me } = useData(() => call(role, `select (select coalesce(short_name, full_name) from app.employees where id = app.current_employee($1)) as name`, [org]).then((r) => r[0] || {}).catch(() => ({})), [org, role]);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e?.target ? e.target.value : e }));
  const setPv = (k) => (e) => setP((x) => ({ ...x, [k]: e.target ? e.target.value : e }));
  const locate = () => navigator.geolocation?.getCurrentPosition(
    (pos) => setF((x) => ({ ...x, location: `${pos.coords.latitude.toFixed(5)},${pos.coords.longitude.toFixed(5)}` })),
    () => toast('拿不到定位，可以手写地标', 'err'), { timeout: 8000 });
  const okCust = mode === 'old' ? !!cust : p.name.trim() && p.phone.trim();
  const FIX = [['city', '城市'], ['zone', '区'], ['market', '市场'], ['phone', '电话']];
  const normV = (k, x) => (k === 'phone' ? String(x || '').replace(/\D/g, '') : String(x || '').trim().toLowerCase());
  const save = async () => {
    setTried(true);
    if (!okCust || !f.photo || !f.result) { toast(`还差：${[!okCust && (mode === 'old' ? '客户' : '店名和电话'), !f.photo && '门店照片', !f.result && '结果'].filter(Boolean).join('、')}`, 'err'); return; }
    let loc = { city: p.city || null, zone: p.zone || null, market: p.market || null }; let phoneFix = null; const fixed = {};
    if (mode === 'old') {
      const c = (customers || []).find((x) => x.id === cust) || {};
      const d = FIX.filter(([k]) => normV(k, p[k]) && normV(k, c[k]) && normV(k, p[k]) !== normV(k, c[k])).map(([k, l]) => ({ k, l, old: c[k], now: p[k] }));
      if (d.length && !diffs) { setDiffs(d); setPick({}); toast(`有 ${d.length} 项和客户档案对不上，先核实哪个对`, 'err'); setTimeout(() => document.querySelector('.visit-diff')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50); return; }
      if (normV('phone', p.phone) && !normV('phone', c.phone)) { phoneFix = p.phone; fixed.phone = [null, p.phone]; }   // 档案里没电话：这次填的直接补上
      if (diffs) {
        const miss = diffs.filter((x) => !pick[x.k]);
        if (miss.length) { toast(`还差核实：${miss.map((x) => x.l).join('、')}`, 'err'); return; }
        for (const x of diffs) {
          const val = pick[x.k] === 'now' ? x.now : x.old;
          if (x.k === 'phone') { if (pick.phone === 'now') phoneFix = x.now; } else loc = { ...loc, [x.k]: val };
          if (pick[x.k] === 'now') fixed[x.k] = [x.old, x.now];
        }
      }
    }
    setBusy(true);
    try {
      let id = cust;
      if (mode === 'new') {
        [{ id }] = await call(role, `select app.create_prospect($1,$2,$3,$4,$5) as id`, [org, p.name, p.phone, p.city,
          JSON.stringify({ market: p.market || null, zone: p.zone || null, shop_type: p.shop_type || null, source: 'visit', location: f.location || null })]);
      }
      await call(role, `select app.log_visit($1,$2,$3)`, [id, f.result, JSON.stringify({ ...f, ...loc, phone_fix: phoneFix, fixed })]);
      if (linkInq) await call(role, `select app.inquiry_link($1,'visit')`, [linkInq]).catch(() => {});
      let inq = null;
      if (!linkInq && hasWant(lines)) {   // 客户当场要货 → 同时生成询单，挂在这次拜访上
        const [{ id: iid }] = await call(role, `select app.submit_inquiry($1,$2,$3,$4) as id`, [org, id, JSON.stringify(linesForSubmit(lines)), wantNote || null]);
        await call(role, `select app.inquiry_link($1,'visit')`, [iid]).catch(() => {});
        const [r] = await q(`select iq_no from app.inquiries where id = $1`, [iid]);
        const c = mode === 'old' ? (customers || []).find((x) => x.id === id) : null;
        const [nc] = mode === 'new' ? await q(`select code, temp_code from app.customers where id = $1`, [id]).catch(() => [{}]) : [null];
        inq = { iq_no: r.iq_no, text: inqText({ iq_no: r.iq_no, code: c ? c.code || c.temp_code : nc?.code || nc?.temp_code, name: c?.name || p.name.toUpperCase(), city: p.city, zone: p.zone, market: p.market, staff: me?.name, from: 'visit', lines, note: wantNote }) };
      }
      await W.clear(); refresh();
      if (inq) setDone(inq); else { toast(mode === 'new' ? `已建潜客并记录拜访：${p.name.toUpperCase()}` : '已记录拜访'); onClose(); }
    } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  if (done) return (
    <Modal title="拜访已记好，询单也建好了" onClose={onClose} footer={<><span className="grow" /><button type="button" className="btn" onClick={onClose}>关闭</button><CopyInq text={done.text} className="btn primary" /></>}>
      <div className="stack"><div className="small">询单号 <b className="mono">{done.iq_no}</b>。点「复制到 WhatsApp 群」，去群里粘贴，中方看到就在系统里报价。</div>
        <pre className="inq-pre">{done.text}</pre></div>
    </Modal>);
  if (!W.loaded) return null;
  return (
    <Modal wide title="记一次拜访" onClose={onClose}
      footer={<><span className="grow" /><button type="button" className="btn" onClick={onClose}>先放着（已自动保存）</button>
        <button type="button" className="btn primary" disabled={busy || otherOpen} onClick={save}>{busy ? '保存中…' : hasWant(lines) && !linkInq ? '保存并建询单' : '保存'}</button></>}>
      <div className="stack">
        <WipBar w={W} kind="visit" what={mode === 'old' ? (customers || []).find((c) => c.id === cust)?.name : p.name} />
        {otherOpen && <div className="banner warn">你还有一张没填完的拜访（上面这家）。先把它填完提交，或者点「作废这张」写原因，才能给别的客户记。</div>}
        <div className="seg">{[['new', '新店（建潜客）'], ['old', '老客户 / 已有潜客']].map(([v, l]) => <button type="button" key={v} className={mode === v ? 'on' : ''} onClick={() => setMode(v)}>{l}</button>)}</div>
        {mode === 'old' ? (
          <div className="grid2">
            <div className="field req" style={{ gridColumn: '1 / -1' }}><label>客户 <span className="muted small">（{hasAnyRole(role, ['sales', 'recycler']) && !hasAnyRole(role, ['manager', 'sales_manager', 'hotline', 'recycle_manager']) ? '只列你名下的客户，可以搜名字 / 电话 / 编码' : '可以搜名字 / 电话 / 编码'}）</span></label>{customers && <CustomerSelect onlyActive={false} customers={customers.map((c) => ({ ...c, code: c.code || c.temp_code }))} value={cust}
              onChange={(id) => { setCust(id); setDiffs(null); const c = customers.find((x) => x.id === id); if (c) setP((o) => ({ ...o, city: c.city || '', zone: c.zone || '', market: c.market || '', phone: c.phone || '' })); }} />}</div>
            {cust && <LocPick value={p} onChange={(x) => { setDiffs(null); setP((o) => ({ ...o, city: x.city || '', zone: x.zone || '', market: x.market || '' })); }} />}
            {cust && <div className="field"><label>电话 <span className="muted small">（和档案不一样会让你核实）</span></label><PhoneInput value={p.phone} onChange={(v) => { setDiffs(null); setP((x) => ({ ...x, phone: v })); }} /></div>}
            {diffs && <div className="banner info visit-diff" style={{ gridColumn: '1 / -1' }}>
              <div><b>这次填的和客户档案对不上，核实一下哪个对：</b>选「这次填的」= 改档案；选「档案里的」= 档案不动、这次按档案记。</div>
              {diffs.map((x) => <div key={x.k} className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 6 }}><b style={{ minWidth: 40 }}>{x.l}</b>
                <button type="button" className={`chip ${pick[x.k] === 'old' ? 'on' : ''}`} onClick={() => setPick({ ...pick, [x.k]: 'old' })}>档案里的：{x.k === 'phone' ? fmtPhone(x.old) : x.old}</button>
                <button type="button" className={`chip ${pick[x.k] === 'now' ? 'on' : ''}`} onClick={() => setPick({ ...pick, [x.k]: 'now' })}>这次填的：{x.k === 'phone' ? fmtPhone(x.now) : x.now}</button></div>)}
            </div>}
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
        {!linkInq && <div className="field"><label>客户要什么货 <span className="muted small">（填了就同时建一张询单，提交后一键复制到 WhatsApp 群）</span></label>
          <WantLines cat={cat} lines={lines} onChange={setLines} id="visit-want" />
          {hasWant(lines) && <input className="in" style={{ marginTop: 6 }} value={wantNote} onChange={(e) => W.set({ wantNote: e.target.value })} placeholder="询单备注（例：明天要 / 要原装）" />}</div>}
        <div className="field req"><label>结果</label><OptChoice optKey="visit_results" title="拜访结果" value={f.result} onChange={(v) => set('result')(v)} /></div>
        <div className="field"><label>说明</label><input className="in" value={f.note} onChange={set('note')} /></div>
        <div className="field"><label>下次跟进</label><FollowDate value={f.next_follow_on} onChange={set('next_follow_on')} /></div>
      </div>
    </Modal>
  );
}
