// 566 (Frank 12-04): FOB 客户在国内直接付人民币 —— 钱不经过科特的账户。登记（照他的表）→ 国内确认到账才冲这张 FOB 单的订金 / 尾款。
// 565: 国内财务看回款记录 + 「国内确认到账」。两张清单都给国内对账用，能导出。
import React, { useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Modal, Pill, MoneyIn, DatePicker, PhotoInput, Thumb, Info } from './ui.jsx';
import Grid from './Grid.jsx';
import { hasAny } from '../lib/domain.js';
import { money, dDate, today, friendlyError } from '../lib/format.js';

const N = (v) => Number(v || 0);
const LAST = 'la9s.fobdirect.last';
const ST = { pending: ['amber', '待到账'], arrived: ['green', '已到账'], void: ['gray', '已作废'] };

// 登记表单里的那几栏（嵌在「登记 FOB 收款」里）
export function useDirectForm(f) {
  const last = (() => { try { return JSON.parse(localStorage.getItem(LAST) || '{}'); } catch { return {}; } })();
  const [d, setD] = useState({ payer: f.customer || f.customer_name || '', region: last.region || 'Guangzhou', amount_cny: '', contact: last.contact || '', receiver: last.receiver || '', receiver_phone: last.receiver_phone || '', pay_code: '' });
  return [d, setD];
}
export function DirectFields({ d, setD, tried }) {
  const set = (k) => (e) => setD((x) => ({ ...x, [k]: e?.target ? e.target.value : e }));
  return (<>
    <div className="grid2">
      <div className="field req"><label>付款人（客户本人，或替他付的人）</label><input className={`in ${tried && !d.payer.trim() ? 'err-in' : ''}`} value={d.payer} onChange={set('payer')} /></div>
      <div className="field req"><label>金额 人民币</label><MoneyIn className={`in ${tried && !(N(d.amount_cny) > 0) ? 'err-in' : ''}`} inputMode="decimal" value={d.amount_cny} onChange={(e) => set('amount_cny')(e.target.value.replace(/[^\d.]/g, ''))} /></div>
      <div className="field"><label>收款地区</label><input className="in" value={d.region} onChange={set('region')} /></div>
      <div className="field"><label>付款编码</label><input className="in" value={d.pay_code} onChange={set('pay_code')} /></div>
      <div className="field"><label>收款人</label><input className="in" value={d.receiver} onChange={set('receiver')} placeholder="国内收钱的人" /></div>
      <div className="field"><label>收款人电话</label><input className="in" value={d.receiver_phone} onChange={set('receiver_phone')} /></div>
      <div className="field" style={{ gridColumn: '1 / -1' }}><label>联系人 / 电话</label><input className="in" value={d.contact} onChange={set('contact')} /></div>
    </div>
    <div className="hint hi">这笔钱不进科特的任何账户。登记后先挂「待到账」，国内确认到账才冲这张单的订金 / 尾款。电话只在内部对账表里，不上给客户的单据。</div>
  </>);
}
export const rememberDirect = (d) => { try { localStorage.setItem(LAST, JSON.stringify({ region: d.region, contact: d.contact, receiver: d.receiver, receiver_phone: d.receiver_phone })); } catch { /* 记不住不要紧 */ } };

// 清单：照 Frank 的表 —— 付款人 / 回款日期 / 收款地区 / 回款金额 / 联系人电话 / 收款人 / 收款人电话 / 付款编码 / 回款状态 / 备注
export function FobDirectCard({ projectId }) {
  const { org, role, tick, toast, refresh } = useApp();
  const can = hasAny(role, ['admin', 'finance', 'cn_finance']); const canArr = hasAny(role, ['admin', 'cn_finance']);
  const { data } = useData(async () => (can ? (await call(role, `select app.fob_direct_list($1) as j`, [org]))[0]?.j || [] : null), [org, role, tick]);
  const [m, setM] = useState(null);
  if (!data) return null;
  const rows = projectId ? data.filter((r) => r.project_id === projectId) : data;
  if (projectId && !rows.length) return null;
  const pend = rows.filter((r) => r.status === 'pending');
  const cols = [
    { key: 'fob_no', label: 'FOB 单', w: 130, hidden: !!projectId, render: (r) => <b className="mono">{r.fob_no}</b> },
    { key: 'customer', label: '客户', w: 140, hidden: !!projectId },
    { key: 'payer', label: '付款人', w: 130 },
    { key: 'on_date', label: '回款日期', w: 100, render: (r) => dDate(r.on_date) },
    { key: 'region', label: '收款地区', w: 100 },
    { key: 'amount_cny', label: '回款金额 (RMB)', w: 130, type: 'money', value: (r) => N(r.amount_cny), render: (r) => <b>{money(r.amount_cny, 'CNY')}</b> },
    { key: 'contact', label: '联系人 / 电话', w: 150 },
    { key: 'receiver', label: '收款人', w: 110 },
    { key: 'receiver_phone', label: '收款人电话', w: 120 },
    { key: 'pay_code', label: '付款编码', w: 110 },
    { key: 'status', label: '回款状态', w: 100, value: (r) => ST[r.status][1], render: (r) => <Pill tone={ST[r.status][0]}>{ST[r.status][1]}</Pill> },
    { key: 'proof', label: '凭证', w: 60, render: (r) => r.proof && <Thumb src={r.proof} size={30} /> },
    { key: 'note', label: '备注', w: 160, value: (r) => [r.note, r.arrived_note].filter(Boolean).join(' · ') },
  ];
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="card-h"><h2>FOB 国内直付 <Info>FOB 客户在国内直接把人民币交给收款人的钱。不进科特的账户；国内确认到账后才冲那张 FOB 单。</Info></h2>
        {pend.length > 0 && <Pill tone="amber">{pend.length} 笔待到账 · {money(pend.reduce((s, r) => s + N(r.amount_cny), 0), 'CNY')} CNY</Pill>}</div>
      <Grid id={projectId ? 'fob-direct-one' : 'fob-direct'} maxHeight={360} rows={rows} columns={cols} empty="还没有国内直付的记录。在 FOB 单上点「记收款」→「国内直付」登记。"
        rowActions={[
          { label: '确认到账', when: (r) => canArr && r.status === 'pending', run: (r) => setM({ t: 'arr', r }) },
          { label: '作废', when: (r) => hasAny(role, ['admin', 'finance']) && r.status === 'pending', run: (r) => setM({ t: 'void', r }) }]}
        foot={(rs) => ({ payer: `${rs.length} 笔`, amount_cny: money(rs.filter((r) => r.status !== 'void').reduce((s, r) => s + N(r.amount_cny), 0), 'CNY') })} />
      {m && <DirectAct m={m} onClose={() => setM(null)} done={(msg) => { toast(msg); refresh(); setM(null); }} />}
    </div>);
}
function DirectAct({ m, onClose, done }) {
  const { role, toast } = useApp(); const r = m.r; const [applied, setApplied] = useState(''); const [note, setNote] = useState('');
  const fx = r.fob_currency !== 'CNY';
  const go = async () => {
    try {
      if (m.t === 'arr') { await call(role, `select app.fob_direct_arrive($1,$2,$3)`, [r.id, fx ? N(applied) : null, note || null]); done(`已确认到账，${r.fob_no} 冲了这一笔`); }
      else { await call(role, `select app.fob_direct_void($1,$2)`, [r.id, note]); done('已作废'); }
    } catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <Modal title={m.t === 'arr' ? '确认到账' : '作废这笔直付'} risk={m.t === 'arr' ? 'yellow' : 'red'} onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>先不动</button><button type="button" className="btn primary" disabled={m.t === 'arr' ? fx && !(N(applied) > 0) : !note.trim()} onClick={go}>{m.t === 'arr' ? '国内账户已收到，确认' : '确认作废'}</button></>}>
      <div className="stack">
        <div className="small">{r.fob_no} · {r.customer} · 付款人 {r.payer} · <b>{money(r.amount_cny, 'CNY')} CNY</b> · {dDate(r.on_date)}{r.receiver ? ` · 收款人 ${r.receiver}` : ''}</div>
        {m.t === 'arr' && fx && <div className="field req"><label>这张单是 {r.fob_currency}，这笔人民币折成多少 {r.fob_currency}</label><MoneyIn className="in" inputMode="decimal" value={applied} onChange={(e) => setApplied(e.target.value.replace(/[^\d.]/g, ''))} /></div>}
        <div className={`field ${m.t === 'void' ? 'req' : ''}`}><label>{m.t === 'void' ? '为什么作废' : '说明（可不填）'}</label><input className="in" value={note} onChange={(e) => setNote(e.target.value)} /></div>
        {m.t === 'arr' && <div className="hint hi">确认后这张 FOB 单的「已收」加上这一笔，订金 / 尾款跟着减。</div>}
      </div>
    </Modal>);
}

// 国内财务：回款记录 + 国内确认到账
export function RemitCnCard() {
  const { org, role, tick, toast, refresh } = useApp();
  const can = hasAny(role, ['admin', 'finance', 'cn_finance']); const canCn = hasAny(role, ['admin', 'cn_finance']);
  const { data } = useData(async () => (can ? (await call(role, `select app.remit_list_cn($1) as j`, [org]))[0]?.j || [] : null), [org, role, tick]);
  const [m, setM] = useState(null); const [f, setF] = useState({ amount: '', date: today(), proof: '', note: '' });
  if (!data) return null;
  const diff = (r) => r.cn_amount != null && N(r.arrived) > 0 && Math.abs(N(r.cn_amount) - N(r.arrived)) > 0.004;
  const cols = [
    { key: 'remit_no', label: '回款单号', w: 150, render: (r) => <b className="mono">{r.remit_no}</b> },
    { key: 'on_date', label: '科特交出日期', w: 110, render: (r) => dDate(r.on_date) },
    { key: 'company', label: '回款公司', w: 110 },
    { key: 'amount_out', label: '科特交出', w: 140, value: (r) => N(r.amount_out), render: (r) => `${money(r.amount_out, r.out_currency)} ${r.out_currency}` },
    { key: 'rate', label: '约定汇率', w: 170, render: (r) => (r.out_currency === r.currency ? '同币种' : r.rate_inverse && r.rate_quoted ? `1 ${r.out_currency} = ${+N(r.rate_quoted).toPrecision(6)} ${r.currency}` : `1 ${r.currency} = ${+N(r.rate).toPrecision(6)} ${r.out_currency}`) },
    { key: 'to_account', label: '回到哪个账户', w: 130 },
    { key: 'expected', label: '应到', w: 130, value: (r) => N(r.expected), render: (r) => <b>{money(r.expected, r.currency)} {r.currency}</b> },
    { key: 'arrived', label: '科特填的到账', w: 130, value: (r) => N(r.arrived), render: (r) => (N(r.arrived) ? money(r.arrived, r.currency) : <span className="muted">还没填</span>) },
    { key: 'cn_amount', label: '国内确认到账', w: 150, value: (r) => (r.cn_amount == null ? null : N(r.cn_amount)), render: (r) => (r.cn_amount == null ? <Pill tone="amber">等国内确认</Pill> : <><b>{money(r.cn_amount, r.currency)}</b>{diff(r) && <span className="pill red" style={{ marginLeft: 4 }}>两边不一样</span>}</>) },
    { key: 'cn_on', label: '国内到账日期', w: 110, render: (r) => (r.cn_on ? dDate(r.cn_on) : '') },
    { key: 'cn_proof', label: '截图', w: 60, render: (r) => r.cn_proof && <Thumb src={r.cn_proof} size={30} /> },
    { key: 'note', label: '说明', w: 160, value: (r) => [r.note, r.cn_note].filter(Boolean).join(' · ') },
  ];
  const go = async () => { try { await call(role, `select app.remit_cn_confirm($1,$2,$3,$4,$5)`, [m.id, N(f.amount), f.date, f.proof, f.note || null]); toast('国内到账已确认'); refresh(); setM(null); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="card-h"><h2>回款记录（跟国内对）<Info>科特把钱交给回款公司汇回国内的每一笔。国内财务看到账了，在这里点「国内确认到账」填金额和截图；和科特填的不一样会标红。</Info></h2>
        {data.filter((r) => r.cn_amount == null).length > 0 && <Pill tone="amber">{data.filter((r) => r.cn_amount == null).length} 笔等国内确认</Pill>}</div>
      <Grid id="remit-cn" maxHeight={360} rows={data} columns={cols} empty="还没有回款记录"
        rowActions={[{ label: '国内确认到账', when: () => canCn, run: (r) => { setF({ amount: String(r.cn_amount ?? r.expected ?? ''), date: today(), proof: '', note: '' }); setM(r); } }]} />
      {m && <Modal title={`国内确认到账 · ${m.remit_no}`} onClose={() => setM(null)} footer={<><button type="button" className="btn" onClick={() => setM(null)}>取消</button><button type="button" className="btn primary" disabled={!(N(f.amount) > 0) || !f.proof} onClick={go}>确认</button></>}>
        <div className="stack">
          <div className="small">{m.company} · 应到 <b>{money(m.expected, m.currency)} {m.currency}</b> · {m.to_account}</div>
          <div className="grid2"><div className="field req"><label>国内账户实际到了多少 {m.currency}</label><MoneyIn className="in" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })} /></div>
            <div className="field req"><label>到账日期</label><DatePicker value={f.date} onChange={(v) => setF({ ...f, date: v })} /></div></div>
          <div className="field"><label>说明</label><input className="in" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></div>
          <div className="field req"><label>国内账户的到账截图</label><PhotoInput value={f.proof} onChange={(v) => setF({ ...f, proof: v })} invalid={!f.proof} /></div>
        </div></Modal>}
    </div>);
}
