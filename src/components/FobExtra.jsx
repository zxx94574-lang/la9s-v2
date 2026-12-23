// 624 ③（0176）：FOB 单的 资料 / 附件 / 回款计划 / 挂着的采购单
//   FobInfoCard  资料（合同 / PI、入仓号、柜号、提单号、目的港、备注）—— 改一格存一格
//   FobDocsCard  附件（合同 / PI / 箱单 / 提单 / 报关 / 付款截图 / 其他），拿掉要写原因（留痕不真删）
//   FobPlanCard  回款计划：哪天收多少（货款 / 运费），按日期累计和已收的比 —— 到期没收够红（同一个数进待办 fob_plan）
//   FobPosCard   挂在这张 FOB 上的采购单，点了开采购单
import React, { useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Pill, Modal, DatePicker, MoneyIn, FileDrop, Info } from './ui.jsx';
import { OptChoice } from './Opts.jsx';
import { hasAny } from '../lib/domain.js';
import { money, dDate, dt, today, friendlyError } from '../lib/format.js';

const N = (v) => Number(v || 0);
const INFO_F = [['contract', '合同 / PI 号'], ['inbound', '入仓号'], ['container', '柜号'], ['bl', '提单号'], ['port', '目的港'], ['note', '备注']];
const DOC_KINDS = [['合同 / PI', '合同 / PI'], ['箱单', '箱单'], ['提单', '提单'], ['报关', '报关'], ['付款截图', '付款截图'], ['其他', '其他']];
const readFile = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });

export function FobInfoCard({ f }) {
  const { role, toast, refresh } = useApp();
  const { data } = useData(() => q(`select info from app.fob_info where project_id = $1`, [f.id]).then((r) => r[0]?.info || {}).catch(() => ({})), [f.id]);
  const [v, setV] = useState({});
  const can = hasAny(role, ['admin', 'manager', 'finance', 'cn_support']);
  if (!data) return null;
  const val = (k) => (k in v ? v[k] : data[k] || '');
  const save = async (k) => {
    if (!(k in v) || (v[k] || '') === (data[k] || '')) return;
    try { await call(role, `select app.fob_info_set($1,$2)`, [f.id, JSON.stringify({ [k]: v[k].trim() })]); toast('已保存'); refresh(); } catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <div className="card card-b"><h3 style={{ marginTop: 0 }}>资料 <Info>改一格存一格（点出去就存）。每次改都记在下面「操作记录」里。</Info></h3>
      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))' }}>{INFO_F.map(([k, l]) => <div key={k} className="field"><label>{l}</label>
        <input className="in" value={val(k)} disabled={!can} onChange={(e) => setV({ ...v, [k]: e.target.value })} onBlur={() => save(k)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} /></div>)}</div>
    </div>);
}

export function FobDocsCard({ f }) {
  const { role, toast, refresh } = useApp();
  const { data } = useData(() => q(`select id, kind, name, note, created_at, (file is not null) as has_file from app.fob_docs where project_id = $1 and removed_at is null order by created_at desc`, [f.id]).catch(() => []), [f.id]);
  const [kind, setKind] = useState(''); const [busy, setBusy] = useState(false); const [rm, setRm] = useState(null); const [why, setWhy] = useState('');
  const can = hasAny(role, ['admin', 'manager', 'finance', 'cn_support', 'sales_manager']);
  const add = async ([file]) => {
    if (!kind) { toast('先选是什么文件', 'err'); return; }
    if (file.size > 8e6) { toast('文件太大（超过 8 MB），压一下再传', 'err'); return; }
    setBusy(true);
    try { await call(role, `select app.fob_doc_add($1,$2,$3,$4,null)`, [f.id, kind, file.name, await readFile(file)]); toast('传好了'); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  const open = async (d) => {
    const [r] = await q(`select file from app.fob_docs where id = $1`, [d.id]);
    if (!r?.file) return;
    const w = window.open(); if (!w) { toast('浏览器拦了弹出窗口', 'err'); return; }
    w.document.write(/^data:image\//.test(r.file) ? `<img src="${r.file}" style="max-width:100%">` : `<iframe src="${r.file}" style="border:0;width:100%;height:100vh"></iframe>`);
  };
  return (
    <div className="card card-b"><h3 style={{ marginTop: 0 }}>附件 <span className="small muted">{(data || []).length} 个</span></h3>
      {(data || []).length > 0 && <div className="tscroll"><table className="t"><tbody>{data.map((d) => <tr key={d.id}><td style={{ width: 90 }}><Pill tone="blue">{d.kind}</Pill></td>
        <td><button type="button" className="linkbtn" onClick={() => open(d)}>{d.name || '（没名字）'}</button></td><td className="small muted">{dt(d.created_at)}</td>
        <td style={{ width: 50 }}>{role === 'admin' && <button type="button" className="linkbtn small" onClick={() => { setRm(d); setWhy(''); }}>拿掉</button>}</td></tr>)}</tbody></table></div>}
      {can && <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <OptChoice optKey="fob_doc_kind" title="FOB 附件类型" value={kind} onChange={setKind} options={DOC_KINDS} flat={false} placeholder="什么文件…" />
        <div style={{ flex: 1, minWidth: 220 }}><FileDrop compact accept="image/*,application/pdf" label={busy ? '上传中…' : '拖文件进来，或点这里选（图片 / PDF）'} onFiles={add} /></div></div>}
      {rm && <Modal title={`拿掉：${rm.kind} ${rm.name || ''}`} onClose={() => setRm(null)} footer={<><button type="button" className="btn" onClick={() => setRm(null)}>取消</button>
        <button type="button" className="btn primary" disabled={!why.trim()} onClick={async () => { try { await call(role, `select app.fob_doc_remove($1,$2)`, [rm.id, why.trim()]); toast('拿掉了（留了记录）'); setRm(null); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } }}>拿掉</button></>}>
        <div className="field req"><label>为什么拿掉</label><input className="in" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="例：传错了" /></div></Modal>}
    </div>);
}

export function FobPlanCard({ f }) {
  const { role, toast, refresh } = useApp();
  const { data } = useData(async () => {
    const [plans, [paid]] = await Promise.all([
      q(`select id, what, due_on, amount, note, status from app.fob_pay_plan where project_id = $1 and status = 'active' order by what, due_on, created_at`, [f.id]).catch(() => null),
      q(`select coalesce((select sum(amount) from app.fob_payments where project_id = $1 and voided_at is null), 0) as goods, coalesce((select sum(amount) from app.fob_fee_pays where project_id = $1 and status = 'active'), 0) as fee`, [f.id]).catch(() => [{}])]);
    return { plans, paid: paid || {} };
  }, [f.id]);
  const [x, setX] = useState({ what: 'goods', due_on: '', amount: '', note: '' }); const [vd, setVd] = useState(null); const [why, setWhy] = useState('');
  const can = hasAny(role, ['admin', 'finance']);
  if (!data || data.plans == null) return null;   // 看不到这个客户的钱 = 不显示
  const td = today();
  const cum = {}; const rows = data.plans.map((p) => { cum[p.what] = (cum[p.what] || 0) + N(p.amount); const got = N(data.paid[p.what]); const c = cum[p.what];
    const st = got >= c - 0.5 ? ['收够了', 'green'] : dDate(p.due_on) <= td ? [`到期没收够 · 差 ${money(c - got, p.what === 'fee' ? 'XOF' : f.currency)}`, 'red'] : ['没到期', 'gray'];
    return { ...p, c, st }; });
  const cur = (w) => (w === 'fee' ? 'XOF' : f.currency);
  const add = async () => { try { await call(role, `select app.fob_plan_add($1,$2)`, [f.id, JSON.stringify({ ...x, amount: N(String(x.amount).replace(/[^\d.]/g, '')) })]); toast('加上了'); setX({ ...x, due_on: '', amount: '', note: '' }); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <div className="card card-b"><h3 style={{ marginTop: 0 }}>回款计划 <Info>客户答应哪天付多少。按日期累计，和这张单已经收到的比：到了日子还没收够就标红，同时进中方 / 财务的待办。货款按这张单的币种，运费按西法。</Info></h3>
      {rows.length > 0 ? <div className="tscroll"><table className="t"><thead><tr><th>哪天</th><th>收什么</th><th style={{ textAlign: 'right' }}>这一笔</th><th style={{ textAlign: 'right' }}>累计到这天</th><th>现在</th><th /></tr></thead>
        <tbody>{rows.map((p) => <tr key={p.id}><td>{dDate(p.due_on)}</td><td>{p.what === 'fee' ? '运费' : '货款'}{p.note && <div className="small muted">{p.note}</div>}</td>
          <td style={{ textAlign: 'right' }}>{money(p.amount, cur(p.what))} {cur(p.what)}</td><td style={{ textAlign: 'right' }}>{money(p.c, cur(p.what))}</td>
          <td><Pill tone={p.st[1]}>{p.st[0]}</Pill></td><td>{can && <button type="button" className="linkbtn small" onClick={() => { setVd(p); setWhy(''); }}>不要这条</button>}</td></tr>)}</tbody></table></div>
        : <div className="small muted">还没有计划</div>}
      <div className="small muted" style={{ marginTop: 6 }}>已收：货款 {money(data.paid.goods, f.currency)} {f.currency} · 运费 {money(data.paid.fee, 'XOF')} XOF</div>
      {can && <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div className="field"><label>收什么</label><span className="seg sm">{[['goods', '货款'], ['fee', '运费']].map(([k, l]) => <button type="button" key={k} className={x.what === k ? 'on' : ''} onClick={() => setX({ ...x, what: k })}>{l}</button>)}</span></div>
        <div className="field req"><label>哪天</label><DatePicker value={x.due_on} onChange={(v) => setX({ ...x, due_on: v })} /></div>
        <div className="field req" style={{ width: 160 }}><label>多少 {cur(x.what)}</label><MoneyIn className="in" inputMode="decimal" value={x.amount} onChange={(e) => setX({ ...x, amount: e.target.value })} /></div>
        <div className="field" style={{ flex: 1, minWidth: 160 }}><label>说明</label><input className="in" value={x.note} onChange={(e) => setX({ ...x, note: e.target.value })} placeholder="例：到港后付尾款" /></div>
        <button type="button" className="btn primary" disabled={!x.due_on || !(N(String(x.amount).replace(/[^\d.]/g, '')) > 0)} onClick={add}>＋ 加一条</button></div>}
      {vd && <Modal title={`不要这条计划：${dDate(vd.due_on)} ${money(vd.amount, cur(vd.what))}`} onClose={() => setVd(null)} footer={<><button type="button" className="btn" onClick={() => setVd(null)}>取消</button>
        <button type="button" className="btn primary" disabled={!why.trim()} onClick={async () => { try { await call(role, `select app.fob_plan_void($1,$2)`, [vd.id, why.trim()]); toast('这条计划作废了'); setVd(null); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } }}>作废</button></>}>
        <div className="field req"><label>为什么（例：客户改了日子）</label><input className="in" value={why} onChange={(e) => setWhy(e.target.value)} /></div></Modal>}
    </div>);
}

export function FobPosCard({ f }) {
  const { openArchive } = useApp();
  const { data } = useData(() => q(`select id, po_no, status, eta, (select string_agg(x, ' / ') from unnest(warehouse_nos) x) as wh from app.purchase_orders where fob_project_id = $1 order by created_at`, [f.id]).catch(() => []), [f.id]);
  if (!data?.length) return null;
  return (
    <div className="card card-b"><h3 style={{ marginTop: 0 }}>采购单</h3>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>{data.map((p) => <button type="button" key={p.id} className="chip" onClick={() => openArchive?.({ kind: 'po', id: p.id })}>
        <span className="mono">{p.po_no}</span>{p.wh ? ` · ${p.wh}` : ''}{p.eta ? ` · 预计 ${dDate(p.eta)}` : ''}</button>)}</div></div>);
}

// 转本地那一条：金蝶调拨单号（中方 / 财务填）
export function KdNoBtn({ ev }) {
  const { role, toast, refresh } = useApp();
  const [o, setO] = useState(false); const [v, setV] = useState('');
  if (ev.detail?.kd_no) return <span className="small"> · 金蝶 <span className="mono">{ev.detail.kd_no}</span></span>;
  if (!hasAny(role, ['admin', 'finance'])) return <Pill tone="amber">金蝶还没录</Pill>;
  return <>{' '}<button type="button" className="linkbtn small" onClick={() => setO(true)}>填金蝶单号</button>
    {o && <Modal title="转本地：金蝶调拨单号" onClose={() => setO(false)} footer={<><button type="button" className="btn" onClick={() => setO(false)}>取消</button>
      <button type="button" className="btn primary" disabled={!v.trim()} onClick={async () => { try { await call(role, `select app.fob_event_kd($1,$2)`, [ev.id, v.trim()]); toast('记上了'); setO(false); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } }}>记上</button></>}>
      <div className="field req"><label>金蝶里录的单号</label><input className="in mono" value={v} onChange={(e) => setV(e.target.value.toUpperCase())} /></div></Modal>}</>;
}
