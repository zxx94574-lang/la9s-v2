// 客户档案 / 热线回访 / 销售拜访 shared pieces (Frank 2026-10-29).
// 回访结果用选项不手打; 下次跟进日期一键 (明天 / 3 天 / 一周 / 自选); 新潜客自动临时编码.
import LocPick from './LocPick.jsx';
import React, { useEffect, useMemo, useState } from 'react';

import { OptChoice, optName, optCfg } from './Opts.jsx';
import { FOLLOW_RESULTS, CALL_CODES, VISIT_CODES } from '../lib/optBases.js';
import { call, q } from '../db/client.js';
import { useApp, Modal, Pill, PhotoInput, DatePicker , PhoneInput } from './ui.jsx';
import { friendlyError, ymd } from '../lib/format.js';
import { useWip, WipBar } from './Wip.jsx';
import { WantLines, useInqCatalog, hasWant, linesForSubmit, inqText, CopyInq } from './WantLines.jsx';

const CALL_RESULTS_OLD = [['order', '下单', 'green'], ['quote', '要报价', 'blue'], ['later', '以后再要', 'amber'], ['no_need', '暂不需要', 'gray'],
  ['no_answer', '没接', 'red'], ['busy', '忙 / 改天', 'amber'], ['other', '其他', 'gray']];
const VISIT_RESULTS_OLD = [['order', '当场下单', 'green'], ['quote', '要报价', 'blue'], ['interested', '有兴趣', 'blue'], ['later', '以后再说', 'amber'], ['not_interested', '没兴趣', 'gray']];
export const CHANNELS = [['call', '电话'], ['whatsapp', 'WhatsApp'], ['visit', '上门']];
export const KIND = { spare: '备件', recycle: '回收', both: '备件 + 回收' };
export const RECYCLE_TYPES = ['Techniciens', 'Wholesale Shop', 'Recycleurs'];
const lab = (list, k) => list.find((x) => x[0] === k) || [k, k, 'gray'];
// 结果名字 / 颜色跟「选项设置 → 热线与拜访 → 跟进结果」走（11-28 合成一组）
export const resultName = (v) => optName('follow_results', v, Object.fromEntries(FOLLOW_RESULTS.map(([k, l]) => [k, l])));
export const ResultPill = ({ v }) => { const base = FOLLOW_RESULTS.find((x) => x[0] === v); const tone = optCfg('follow_results').color?.[v] || base?.[2]; return <Pill tone={tone}>{resultName(v)}</Pill>; };
export const custLabel = (c) => `${c.code || c.temp_code || ''} ${c.name}${c.city ? ' · ' + c.city : ''}`.trim();

const plusDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };

export function FollowDate({ value, onChange }) {
  const opts = [['', '不用跟'], [plusDays(1), '明天'], [plusDays(3), '3 天后'], [plusDays(7), '一周后'], [plusDays(30), '一个月后']];
  const preset = opts.some(([v]) => v === (value || ''));
  return (
    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
      <div className="chips">{opts.map(([v, l]) => <button type="button" key={l} className={`chip ${(value || '') === v ? 'on' : ''}`} onClick={() => onChange(v)}>{l}</button>)}</div>
      <DatePicker value={!preset && value ? value : null} onChange={onChange} label={!preset && value ? '' : '自选日期'} />   {/* 没自选时只显示「自选日期」, 不再摆一个 +14 天的日期 (看着像已经定了) */}
    </div>
  );
}

// 记一次回访 (热线 / 销售 / 主管)
export function CallModal({ customer, onClose, onDone }) {
  const { org, role, toast, refresh } = useApp();
  // 12-03 Frank：回访时客户要货 → 当场填型号数量，同时建询单，一键复制到 WhatsApp 群；填一项存一项，一个人只有一张没填完的回访
  const INIT = { cust: customer.id, line: customer.kind === 'recycle' ? 'recycle' : 'spare', channel: 'call', result: '', note: '', next: '', lines: [] };
  const W = useWip('call', INIT, (v) => !v.result && !v.note && !(v.lines || []).length);
  const f = W.v;
  const other = W.resumed && f.cust && f.cust !== customer.id;
  const set = (k) => (v) => W.set({ [k]: v, cust: customer.id });
  const cat = useInqCatalog();
  const [done, setDone] = useState(null);
  const needNext = ['no_answer', 'busy', 'later', 'quote'].includes(f.result);
  const wants = ['order', 'quote'].includes(f.result);
  const save = async () => {
    if (f.result === 'other' && !String(f.note || '').trim()) return toast('结果选了「其他」，备注里写清楚是什么', 'err');
    try {
      await call(role, `select app.log_call($1,$2,$3,$4,$5,$6)`, [customer.id, f.line, f.channel, f.result, f.note, f.next || null]);
      let inq = null;
      if (wants && hasWant(f.lines)) {
        const [{ id }] = await call(role, `select app.submit_inquiry($1,$2,$3,$4) as id`, [org, customer.id, JSON.stringify(linesForSubmit(f.lines)), f.note || null]);
        await call(role, `select app.inquiry_link($1,'call')`, [id]).catch(() => {});
        const [r] = await q(`select iq_no from app.inquiries where id = $1`, [id]);
        const [me] = await call(role, `select (select coalesce(short_name, full_name) from app.employees where id = app.current_employee($1)) as name`, [org]).catch(() => [{}]);
        inq = { iq_no: r.iq_no, text: inqText({ iq_no: r.iq_no, code: customer.code || customer.temp_code, name: customer.name, city: customer.city, zone: customer.zone, market: customer.market, staff: me?.name, from: 'call', lines: f.lines, note: f.note }) };
      }
      await W.clear(); refresh(); onDone?.();
      if (inq) setDone(inq); else { toast(`已记录：${custLabel(customer)} · ${resultName(f.result)}`); onClose(); }
    } catch (e) { toast(friendlyError(e), 'err'); }
  };
  if (done) return (
    <Modal title="回访已记好，询单也建好了" onClose={onClose} footer={<><span className="grow" /><button type="button" className="btn" onClick={onClose}>关闭</button><CopyInq text={done.text} className="btn primary" /></>}>
      <div className="stack"><div className="small">询单号 <b className="mono">{done.iq_no}</b>。点「复制到 WhatsApp 群」，去群里粘贴，中方看到就在系统里报价。</div><pre className="inq-pre">{done.text}</pre></div>
    </Modal>);
  if (!W.loaded) return null;
  return (
    <Modal wide={wants} title={`回访 · ${custLabel(customer)}`} onClose={onClose}
      footer={<><span className="small muted">{customer.phone}</span><span className="grow" /><button type="button" className="btn" onClick={onClose}>先放着（已自动保存）</button>
        <button type="button" className="btn primary" disabled={!f.result || other} onClick={save}>{wants && hasWant(f.lines) ? '保存并建询单' : '保存'}</button></>}>
      <div className="stack">
        <WipBar w={W} kind="call" />
        {other && <div className="banner warn">你还有一张没填完的回访（另一个客户）。先去把它填完，或者点「作废这张」写原因，才能记这个客户。</div>}
        {customer.kind === 'both' && <div className="field"><label>回访线</label><div className="seg">{[['spare', '备件'], ['recycle', '回收']].map(([v, l]) =>
          <button type="button" key={v} className={f.line === v ? 'on' : ''} onClick={() => set('line')(v)}>{l}</button>)}</div></div>}
        <div className="field"><label>方式</label><div className="seg">{CHANNELS.map(([v, l]) => <button type="button" key={v} className={f.channel === v ? 'on' : ''} onClick={() => set('channel')(v)}>{l}</button>)}</div></div>
        <div className="field req"><label>结果</label><OptChoice optKey="call_results" title="回访结果" value={f.result} onChange={(v) => set('result')(v)} /></div>
        {wants && <div className="field"><label>客户要什么货 <span className="muted small">（填了就同时建一张询单，提交后一键复制到 WhatsApp 群）</span></label><WantLines cat={cat} lines={f.lines || []} onChange={(x) => set('lines')(x)} id="call-want" /></div>}
        <div className="field"><label>说明（为什么不要 / 询单备注）</label><input className="in" value={f.note} onChange={(e) => set('note')(e.target.value)} placeholder="例：明天要 / 嫌价格高" /></div>
        <div className="field"><label>下次跟进{needNext && <span className="muted small">（建议填）</span>}</label><FollowDate value={f.next} onChange={set('next')} /></div>
      </div>
    </Modal>
  );
}

// 新潜客 (热线 / 销售): 店名 + 电话必填, 自动临时编码 T-…
export function ProspectModal({ onClose, onDone, kind = 'spare' }) {
  const { org, role, toast, refresh } = useApp();
  const [f, setF] = useState({ name: '', phone: '', city: '', zone: '', market: '', shop_type: '', kind });
  const ok = f.name.trim() && f.city && f.zone && f.market && f.shop_type;   // 598：城市、区、市场必填；604：档位必选
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target ? e.target.value : e }));
  // 12-17 Frank：客户越来越多，别把已经有的人又建一遍 —— 名字一样或电话一样的先列出来，是他就直接用
  const [all, setAll] = useState([]);
  useEffect(() => { q(`select c.id, c.code, c.temp_code, c.name, c.city, c.market, c.phone, c.tier, c.status from app.customers c where c.org_id = $1`, [org]).then(setAll).catch(() => {}); }, [org]);
  const dig = (v) => String(v || '').replace(/\D/g, '').slice(-8);
  const like = useMemo(() => { const n = f.name.trim().toUpperCase(); const ph = dig(f.phone);
    if (n.length < 2 && ph.length < 8) return [];
    return all.filter((c) => (ph.length >= 8 && dig(c.phone) === ph) || (n.length >= 2 && String(c.name || '').trim().toUpperCase() === n)).slice(0, 5); }, [all, f.name, f.phone]);
  const samePhone = like.some((c) => dig(f.phone).length >= 8 && dig(c.phone) === dig(f.phone));
  const save = async () => {
    try {
      const [{ id }] = await call(role, `select app.create_prospect($1,$2,$3,$4,$5) as id`, [org, f.name, f.phone || '', f.city,
        JSON.stringify({ market: f.market || null, zone: f.zone || null, shop_type: f.shop_type || null, tier: f.shop_type || null, shop_photo: f.shop_photo || null, kind: f.kind, source: 'hotline' })]);
      const [c] = await q(`select id, code, temp_code, name, city, phone, kind, tier, status from app.customers where id = $1`, [id]);
      toast(`已建潜客 ${c.temp_code} ${c.name}`); refresh(); onDone?.(c); onClose();
    } catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <Modal title="新潜客" onClose={onClose}
      footer={<><span className="small muted">保存后自动给临时编码 T-…，转正式编码归中方</span><span className="grow" />
        <button type="button" className="btn" onClick={onClose}>取消</button>
        <button type="button" className="btn primary" disabled={!ok} title={ok ? '' : `还差：${[!f.name.trim() && '客户名', !f.city && '城市', !f.zone && '区', !f.market && '市场', !f.shop_type && '档位'].filter(Boolean).join('、')}`} onClick={save}>建档</button></>}>
      {like.length > 0 && <div className={`dup-have ${samePhone ? 'red' : ''}`}><b>{samePhone ? '⚠ 这个电话已经有客户了' : '已经有同名的客户'}，是他就直接用，别再建一个：</b>
        {like.map((c) => <button type="button" key={c.id} className="dup-have-row" onClick={() => { onDone?.(c); onClose(); }}>
          <span className="mono">{c.code || c.temp_code}</span><b>{c.name}</b><span>{[c.city, c.market].filter(Boolean).join(' · ')}</span><span className="mono">{c.phone || '没电话'}</span><span className="linkbtn">用这位 →</span></button>)}</div>}
      <div className="grid2">
        <div className="field req"><label>客户名（人名 / 店名）</label><input className="in" autoFocus value={f.name} onChange={set('name')} /></div>
        <div className="field"><label>电话（可以先不填）</label><PhoneInput value={f.phone} onChange={(v) => setF((x) => ({ ...x, phone: v }))} /></div>
        <LocPick need addMarket value={f} onChange={(x) => setF((o) => ({ ...o, city: x.city || '', zone: x.zone || '', market: x.market || '' }))} />
        <div className="field"><label>客户类型</label><div className="seg">{Object.entries(KIND).map(([v, l]) => <button type="button" key={v} className={f.kind === v ? 'on' : ''} onClick={() => set('kind')(v)}>{l}</button>)}</div></div>
        <div className="field req"><label>档位（店铺类型）</label><div className="chips">{[['REPAIR', 'Repair shop'], ['RETAIL', 'Retail shop'], ['WHOLESALE', 'Wholesale shop'], ...(role === 'admin' ? [['S', 'S']] : [])].map(([v, l]) =>
          <button type="button" key={v} className={`chip ${f.shop_type === v ? 'on' : ''}`} onClick={() => set('shop_type')(v)}>{l}</button>)}</div>
          <span className="hint hi">Repair / Retail 选了直接生效，询单能直接下推成报价（新客户第一次出货要批）。Wholesale 要审批，批之前按 Repair 价。S 档只有中方能给。</span></div>
        <div className="field"><label>店铺照片（中方定档位要看，有就传）</label><PhotoInput value={f.shop_photo || ''} onChange={set('shop_photo')} label="拍店面" /></div>
      </div>
    </Modal>
  );
}
// 选项设置页读默认值（11-28）

// 老代码兼容：两组常量按共用组的名字给出（代码不变）
export const CALL_RESULTS = CALL_CODES.map((k) => FOLLOW_RESULTS.find((x) => x[0] === k));
export const VISIT_RESULTS = VISIT_CODES.map((k) => FOLLOW_RESULTS.find((x) => x[0] === k));
void CALL_RESULTS_OLD; void VISIT_RESULTS_OLD;
