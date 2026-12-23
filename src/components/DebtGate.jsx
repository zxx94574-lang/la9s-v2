// 593（Frank 12-07 夜，0151）：欠款按规矩自动拦，例外才找中方。
//   不进审批：报价这一步系统直接拦住；客户付清自动放开；客户坚持要 → 这里「申请放行」，中方批了只放这一张。
//   客户付人民币给国内、钱在路上：申请里选它 + 截图，中方批时填汇率 → 记「国内代收 · 在路上」，出货当已付，到了才变正式收款。
// 入口不另开页面：就放在订单里那条黄色欠款条的右端（DebtBanner 里用 useDebtGate / GateTail / GateActions）。
import React, { useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Modal, PhotoInput, FRow, Choice, DatePicker, Info } from './ui.jsx';
import { OptNote } from './Opts.jsx';
import { DealLink, CustLink } from './Archives.jsx';
import { money, dt, friendlyError, dDate } from '../lib/format.js';
import { hasAny } from '../lib/domain.js';

const REASONS = ['老板指定可以放', '客户答应某天付清', '老客户，这次先发', '先发一部分'];
const RMB = '客户已付人民币给国内，钱在路上';
const MODES = [{ v: 'block', l: '自动拦（例外走申请）' }, { v: 'approve', l: '每张都等中方批（老做法）' }, { v: 'remind', l: '只提醒，不拦' }];

export function useDebtGate(deal) {
  const { role, tick } = useApp();
  const on = deal?.id && deal.kind !== 'fob' && !['shipped', 'cancelled'].includes(deal.status);
  const { data } = useData(() => (on ? call(role, `select app.debt_gate_state($1) as s`, [deal.id]).then((r) => r[0]?.s || null).catch(() => null) : Promise.resolve(null)),
    [deal?.id, deal?.status, deal?.credit_released_at, on, role, tick]);
  return data;
}

// 黄条里那句话的后半句（拦没拦、申请到哪一步）。没有要说的 → null，黄条照旧说它原来的话
export function GateTail({ g }) {
  if (!g) return null;
  if (g.released) return <b> ✓ 中方已放行这一张{g.released.by ? ` · ${g.released.by}` : ''} {dt(g.released.at)}（{g.released.note}）。</b>;
  if (!g.held) return null;
  if (g.req?.status === 'pending') return <b> ⏳ 已申请放行 · 等中方批（{g.req.reason}{g.req.cny ? ` · ${money(g.req.cny)} 人民币` : ''}）。</b>;
  if (g.mode !== 'block') return null;
  return <><b> 这张单先不能往下走</b>：收清自动放开。{g.req?.status === 'rejected' && <span className="pill red" style={{ marginLeft: 6 }}>中方没批：{g.req.decide_note}</span>}</>;
}

// 黄条右端：复制给客户的话 · 申请放行 ›（中方：批 / 不批 / 直接放行）· ⚙
export function GateActions({ g, deal, debt, oldest }) {
  const { role, org, toast, refresh } = useApp();
  const [ask, setAsk] = useState(false); const [dec, setDec] = useState(null); const [cfg, setCfg] = useState(false);
  if (!g) return null;
  const admin = role === 'admin';
  const copy = async () => {
    const txt = `Bonjour Patron, il reste ${money(debt)} FCFA impayés${oldest > 0 ? ` (le plus ancien : ${oldest} jours)` : ''}. Dès réception du paiement, nous préparons et expédions votre commande. Merci !`;
    try { await navigator.clipboard.writeText(txt); toast('已复制（法语），去 WhatsApp 粘贴'); } catch { toast(txt); }
  };
  const pending = g.req?.status === 'pending';
  return (<>
    {g.held && debt > 0 && <button type="button" className="linkbtn small hide-m" onClick={copy} title="一句现成的法语：还欠多少、最老多少天、付了就发货。不带任何联系方式">复制给客户的话</button>}
    {g.held && !pending && g.mode === 'block' && <button type="button" data-fix-go className="btn sm primary" onClick={() => setAsk(true)}>{admin ? '放行这张单' : '申请放行'}</button>}
    {pending && admin && <><button type="button" data-fix-go className="btn sm primary" onClick={() => setDec({ ok: true })}>批</button><button type="button" className="btn sm" onClick={() => setDec({ ok: false })}>不批</button></>}
    {admin && <button type="button" className="gear-btn" title="欠款拦不拦、怎么拦" onClick={() => setCfg(true)}>⚙</button>}
    <span style={{ color: 'var(--ink, #1a2233)', fontWeight: 400 }}>{/* 弹窗别跟着黄条变色 */}
      {ask && <AskModal deal={deal} g={g} admin={admin} onClose={() => setAsk(false)} />}
      {dec && <DecideModal id={g.req.id} req={g.req} ok={dec.ok} label={deal.biz_no} onClose={() => setDec(null)} />}
      {cfg && <ModeModal mode={g.mode} onClose={() => setCfg(false)} role={role} org={org} toast={toast} refresh={refresh} />}
    </span>
  </>);
}

function AskModal({ deal, g, admin, onClose }) {
  const { role, toast, refresh } = useApp();
  const cashOnly = (g.hold?.codes || []).includes('cash');      // 现金客户隔夜没结清：只有人民币在路上能申请
  const [kind, setKind] = useState(cashOnly ? 'rmb' : 'other'); const [reason, setReason] = useState(''); const [on, setOn] = useState(''); const [amt, setAmt] = useState('');
  const [cny, setCny] = useState(''); const [proof, setProof] = useState(''); const [rate, setRate] = useState(''); const [busy, setBusy] = useState(false);
  const rmb = kind === 'rmb';
  const bad = rmb ? (!(Number(cny) > 0) ? '填客户付了多少人民币' : !proof ? '传转账截图' : admin && !(Number(rate) > 0) ? '填汇率' : '') : (!reason.trim() ? '选一个原因' : '');
  const send = async () => {
    setBusy(true);
    try {
      const [{ id }] = await call(role, `select app.debt_release_request($1,$2) as id`, [deal.id, JSON.stringify({ kind, reason: rmb ? RMB : reason.trim(), promise_on: on || null, promise_amount: amt || null, cny: rmb ? cny : null, proof: proof || null })]);
      if (admin) { await call(role, `select app.debt_release_decide($1,true,null,$2)`, [id, rmb ? Number(rate) : null]); toast('已放行，这张单可以往下走'); } else toast('申请已提交，中方批了会通知你');
      refresh(); onClose();
    } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  return (
    <Modal title={`${admin ? '放行' : '申请放行'} ${deal.biz_no}`} risk="yellow" onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>取消</button><span className="grow" /><button type="button" className="btn primary" disabled={!!bad || busy} title={bad} onClick={send}>{admin ? '确认放行这一张' : '提交申请'}</button></>}>
      <div className="stack">
        <div className="small">{g.text}。{admin ? '放行只放这一张，这位客户下一张单照样按规矩来。' : '客户坚持要才申请；中方批了只放这一张。'}</div>
        <FRow label="情况" req><Choice flat value={kind} onChange={setKind} options={[{ v: 'rmb', l: '客户已付人民币给国内（钱在路上）' }, ...(cashOnly ? [] : [{ v: 'other', l: '别的原因' }])]} /></FRow>
        {rmb ? (<>
          <FRow label="付了多少人民币" req><input className="in" inputMode="decimal" value={cny} onChange={(e) => setCny(e.target.value.replace(/[^\d.]/g, ''))} placeholder="例：5000" /></FRow>
          <div className="field req"><label>转账截图（必传）</label><PhotoInput value={proof} onChange={setProof} label="转账截图" camera={false} /></div>
          {admin && <FRow label="汇率（1 人民币 = 多少 XOF）" req><input className="in" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ''))} placeholder="例：85" /></FRow>}
          <div className="small muted">批了以后：出货当它已付；客户总账先不动，记在「国内代收 · 在路上」里，钱到了由中方 / 财务点「到了」才变成正式收款。</div>
        </>) : (<>
          <FRow label="原因" req><OptNote optKey="debt_rel" title="申请放行 · 原因" options={REASONS} value={reason} onChange={setReason} placeholder="为什么这张要放" /></FRow>
          <FRow label="客户答应哪天付"><DatePicker value={on} onChange={setOn} label="选日期" /></FRow>
          <FRow label="付多少"><input className="in" inputMode="numeric" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^\d]/g, ''))} placeholder="XOF，可不填" /></FRow>
          <div className="field"><label>截图（可不传）</label><PhotoInput value={proof} onChange={setProof} label="截图" camera={false} /></div>
        </>)}
      </div>
    </Modal>);
}

function DecideModal({ id, req, ok, label, onClose }) {
  const { role, toast, refresh } = useApp();
  const rmb = (req.kind || req.rkind) === 'rmb';
  const [note, setNote] = useState(''); const [rate, setRate] = useState('');
  const bad = ok ? (rmb && !(Number(rate) > 0) ? '填汇率' : '') : (!note.trim() ? '写一句原因' : '');
  const go = async () => { try { await call(role, `select app.debt_release_decide($1,$2,$3,$4)`, [id, ok, note.trim() || null, ok && rmb ? Number(rate) : null]); toast(ok ? '已放行这一张' : '已回复：不批'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title={`${ok ? '批' : '不批'}：${label} 申请放行`} risk={ok ? 'yellow' : undefined} onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>取消</button><span className="grow" /><button type="button" className="btn primary" disabled={!!bad} title={bad} onClick={go}>{ok ? '确认放行这一张' : '确认不批'}</button></>}>
      <div className="stack">
        <div className="small">原因：<b>{req.reason}</b>{req.cny ? ` · ${money(req.cny)} 人民币` : ''}{req.promise_on ? ` · 答应 ${dDate(req.promise_on)} 付${req.promise_amount ? ' ' + money(req.promise_amount) : ''}` : ''}</div>
        {ok && rmb && <FRow label="汇率（1 人民币 = 多少 XOF）" req><input className="in" inputMode="decimal" autoFocus value={rate} onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ''))} placeholder="例：85" /></FRow>}
        {ok && rmb && Number(rate) > 0 && <div className="small muted">到账时按这个汇率冲欠款：{money(req.cny)} 人民币 = {money(Math.round(Number(req.cny) * Number(rate)))} XOF。现在总账先不动。</div>}
        <FRow label={ok ? '备注（可不填）' : '为什么不批'} req={!ok}><input className="in" value={note} onChange={(e) => setNote(e.target.value)} placeholder={ok ? '' : '员工要拿这句话去跟客户说'} /></FRow>
        {ok && <div className="small muted">只放这一张；这位客户下一张单照样按规矩拦。</div>}
      </div>
    </Modal>);
}

function ModeModal({ mode, onClose, role, org, toast, refresh }) {
  const [m, setM] = useState(mode); const [nc, setNc] = useState(null);
  const { data: cur } = useData(() => q(`select value from app.org_settings where org_id = $1 and key = 'debt_gate'`, [org]).then((r) => r[0]?.value || {}), [org]);
  const nocode = nc || cur?.nocode || 'pass';
  const save = async () => { try { await call(role, `select app.set_org_setting($1,'debt_gate',$2)`, [org, JSON.stringify({ ...(cur || {}), mode: m, nocode })]); toast('存好了'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title="报价要不要等中方：规矩在这里定" onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>取消</button><span className="grow" /><button type="button" className="btn primary" disabled={!cur} onClick={save}>保存</button></>}>
      <div className="stack">
        <FRow label="客户欠款 / 超账期"><Choice value={m} onChange={setM} options={MODES} /></FRow>
        <div className="small muted">管这四样：超账期、超欠款上限、「有欠款不出货」客户、现金客户隔夜没结清。自动拦 = 报价这一步就不让往下走，收清自动放开，客户坚持要走「申请放行」。出库时那道闸不管选哪个都照旧再查一遍。</div>
        <FRow label="报价里有没编码的型号"><Choice value={nocode} onChange={setNc} options={[{ v: 'pass', l: '不卡整张单（那一行进未满足需求）' }, { v: 'approve', l: '整张单等中方批（老做法）' }]} /></FRow>
        <div className="small muted">申请特价、新客户没定档位不归这里，要定价，还是中方批。</div>
      </div>
    </Modal>);
}

// 提醒（待办 + 订单总览顶上，同一份）：中方 = 等批的；申请的人 = 批了 / 没批；中方 / 财务 = 人民币在路上太久没到
export function DebtRelTodo({ go }) {
  const { org, role, toast, refresh, tick } = useApp();
  const [dec, setDec] = useState(null);
  const { data } = useData(() => call(role, `select * from app.debt_release_notes($1)`, [org]).catch(() => []), [org, role, tick]);
  if (!data?.length) return null;
  const seen = async (r) => { try { await call(role, `select app.debt_release_seen($1)`, [r.id]); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (<>
    {data.map((r) => (r.kind === 'approve' ? (
      <div key={r.id} className="row between todo-row" style={{ cursor: 'default' }}>
        <div className="stack" style={{ gap: 3, minWidth: 0 }}>
          <div><span className="pill red">申请放行</span> <b style={{ fontSize: 15 }}><CustLink id={r.customer_id} name={r.customer_name} /></b> <DealLink id={r.deal_id} no={r.biz_no} /> <span>{r.reason}{r.cny ? ` · ${money(r.cny)} 人民币` : ''}</span></div>
          <div className="small muted">{r.hold_text}</div>
        </div>
        <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}><button type="button" className="btn sm primary" onClick={() => setDec({ r, ok: true })}>批</button><button type="button" className="btn sm" onClick={() => setDec({ r, ok: false })}>不批</button></span>
      </div>) : r.kind === 'result' ? (
      <div key={r.id} className="row between todo-row" style={{ cursor: 'default' }}>
        <div><span className={`pill ${r.status === 'approved' ? 'green' : 'red'}`}>{r.status === 'approved' ? '放行批了' : '放行没批'}</span> <b style={{ fontSize: 15 }}>{r.customer_name}</b> <DealLink id={r.deal_id} no={r.biz_no} />
          <span className="small muted"> {r.status === 'approved' ? '这张单可以往下走了' : `中方：${r.note || ''}`}</span></div>
        <button type="button" className="btn sm" onClick={() => seen(r)}>知道了</button>
      </div>) : (
      <div key={r.id} className="row between todo-row" onClick={() => go('ar')}>
        <div><span className="pill amber">人民币在路上</span> <b style={{ fontSize: 15 }}>{r.customer_name}</b> <span>{money(r.cny)} 人民币，已经 {r.days} 天还没到</span></div>
        <span className="muted">›</span>
      </div>)))}
    {dec && <DecideModal id={dec.r.id} req={dec.r} ok={dec.ok} label={dec.r.biz_no} onClose={() => setDec(null)} />}
  </>);
}

// 应收页顶上：国内代收 · 在路上（有才出现）。到了 → 变成正式收款
export function CnTransit() {
  const { org, role, toast, refresh, tick } = useApp();
  const [arr, setArr] = useState(null); const [vd, setVd] = useState(null);
  const ok = hasAny(role, ['admin', 'finance', 'cn_finance']);
  const { data } = useData(() => (ok ? call(role, `select * from app.cn_collect_list($1)`, [org]).catch(() => []) : Promise.resolve([])), [org, role, tick, ok]);
  const rows = (data || []).filter((x) => x.status === 'transit');
  if (!rows.length) return null;
  const canArr = hasAny(role, ['admin', 'finance']);
  return (<>
    {rows.map((x) => (
      <div key={x.id} className="row between todo-row" style={{ cursor: 'default' }}>
        <div><span className={`pill ${x.days >= 5 ? 'red' : 'amber'}`}>国内代收 · 在路上</span> <b style={{ fontSize: 15 }}><CustLink id={x.customer_id} name={x.customer_name} /></b> {x.deal_id && <DealLink id={x.deal_id} no={x.biz_no} />}
          <span> {money(x.cny)} 人民币 × {x.rate} = <b>{money(x.xof)}</b> XOF · {x.days} 天</span>
          <Info>客户把人民币付给了国内，钱还没到。出货当它已付；客户总账还没减。钱到了点「到了」，系统按当时锁定的汇率记成正式收款，冲这位客户最老的欠款。不进这边的任何账户。</Info></div>
        {canArr && <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}><button type="button" className="btn sm primary" onClick={() => setArr({ x, cny: String(x.cny), on: '' })}>到了</button>
          {role === 'admin' && <button type="button" className="btn sm" onClick={() => setVd({ x, note: '' })}>作废</button>}</span>}
      </div>))}
    {arr && (
      <Modal title={`${arr.x.customer_name}：人民币到了`} risk="yellow" onClose={() => setArr(null)}
        footer={<><button type="button" className="btn" onClick={() => setArr(null)}>取消</button><span className="grow" /><button type="button" className="btn primary" disabled={!(Number(arr.cny) > 0)} onClick={async () => {
          try { await call(role, `select app.cn_collect_arrive($1,$2,$3,null)`, [arr.x.id, Number(arr.cny), arr.on || null]); toast('已记成正式收款'); setArr(null); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } }}>确认到了，记收款</button></>}>
        <div className="stack">
          <FRow label="实际到了多少人民币" req><input className="in" inputMode="decimal" autoFocus value={arr.cny} onChange={(e) => setArr({ ...arr, cny: e.target.value.replace(/[^\d.]/g, '') })} /></FRow>
          <FRow label="哪天到的"><DatePicker value={arr.on} onChange={(v) => setArr({ ...arr, on: v })} label="今天" /></FRow>
          <div className="small" style={{ background: '#fffaf0', border: '1px solid #f0d9a8', borderRadius: 8, padding: '8px 10px' }}>确认后：记一笔收款 {money(Number(arr.cny) || 0)} 人民币 × {arr.x.rate} = <b>{money(Math.round((Number(arr.cny) || 0) * Number(arr.x.rate)))} XOF</b>，冲 {arr.x.customer_name} 最老的欠款。不进这边的账户。<b>撤不回</b>（记错了要走收款作废）。</div>
        </div>
      </Modal>)}
    {vd && (
      <Modal title={`作废：${vd.x.customer_name} ${money(vd.x.cny)} 人民币在路上`} risk="red" onClose={() => setVd(null)}
        footer={<><button type="button" className="btn" onClick={() => setVd(null)}>取消</button><span className="grow" /><button type="button" className="btn primary" disabled={!vd.note.trim()} onClick={async () => {
          try { await call(role, `select app.cn_collect_void($1,$2)`, [vd.x.id, vd.note.trim()]); toast('已作废'); setVd(null); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } }}>确认作废</button></>}>
        <div className="stack"><div className="small">作废后这笔不再当已付：这位客户的欠款规矩马上重新生效（已经放行的那张单不受影响）。</div>
          <FRow label="原因" req><input className="in" value={vd.note} onChange={(e) => setVd({ ...vd, note: e.target.value })} placeholder="钱没到 / 登记错了" /></FRow></div>
      </Modal>)}
  </>);
}
