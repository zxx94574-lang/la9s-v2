// 0177（Frank 12-22）：退货走完整条 —— 多付的钱怎么办 / 不认的货还给客户 / 确认错了撤回 / 上线前（金蝶）卖的货也能退。
import React, { useMemo, useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Modal, Pill, Info, Choice, MoneyIn, PhotoInput, Thumb, DatePicker, DateTimeIn } from './ui.jsx';
import { OptChoice, OptNote, optSubmit } from './Opts.jsx';
import { hasAny, NOTE_OPTIONS, RETURN_REASONS, RETURN_BASES } from '../lib/domain.js';
import { money, qty, dt, dDate, today, friendlyError } from '../lib/format.js';
import { MoveLink } from './PostRules.jsx';

const N = (v) => Number(v || 0);
const n0 = (v) => Math.round(N(v)).toLocaleString('en-US');

// ⑤ 多付的钱：抵 / 退
export function ReturnSettle({ r, deal, no = '⑤' }) {
  const { org, role, toast, refresh, tick } = useApp(); const cur = deal.currency;
  const boss = role === 'admin', ok = hasAny(role, ['admin', 'finance']);
  const [open, setOpen] = useState(false); const [f, setF] = useState({ amount: '', account: '', proof: '', on: today() }); const [busy, setBusy] = useState(false);
  const { data } = useData(async () => {
    const [[x], acc] = await Promise.all([q(`select app.return_credit_left(r) as left_ from app.returns r where r.id = $1`, [r.id]),
      ok ? q(`select id, name from app.cash_accounts where org_id = $1 and active and currency = $2 order by is_public, sort nulls last, name`, [org, cur]) : []]);
    return { left: N(x?.left_), acc };
  }, [r.id, tick, org, cur, ok]);
  if (r.status !== 'approved' || !data) return null;
  const left = data.left; const none = r.credit_amount == null || N(r.credit_amount) <= 0;
  const run = async (how, p, msg) => { setBusy(true); try { await call(role, `select app.return_settle($1,$2,$3)`, [r.id, how, JSON.stringify(p)]); toast(msg); setOpen(false); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); } };
  const amt = f.amount === '' ? left : N(f.amount);
  const miss = [!f.account && '从哪个账户退', !(amt > 0 && amt <= left) && '金额', !f.proof && '凭证'].filter(Boolean);
  return (
    <div className="card-b" style={{ borderTop: '1px solid var(--line-2)' }}>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <b>{no} 多付的钱</b>
        {r.settle === 'refund' ? <><Pill tone="green">已退给客户 {money(r.refund_amount, cur)} {cur} · {dt(r.settle_at)}</Pill>{r.refund_move_id && <MoveLink id={r.refund_move_id} />}</>
          : none ? <span className="small muted">没有多付：退货金额已经直接从他的欠款里减掉了</span>
            : r.settle === 'offset' ? <Pill tone="green">抵他的货款{left > 0 ? `，还剩 ${money(left, cur)} ${cur}，下次出货自动抵` : '，已经抵完'}</Pill>
              : left <= 0 ? <Pill tone="green">已经抵完了</Pill>
                : <>
                  <span className="small">这笔货客户已经付过钱，退货后我们欠他 <b>{money(left, cur)} {cur}</b></span><span className="grow" />
                  {ok ? <><button type="button" className="btn sm" disabled={busy} onClick={() => run('offset', {}, '已定：抵货款，下次出货自动抵')}>抵他的货款</button>
                    {boss ? <button type="button" className="btn sm primary" onClick={() => setOpen(true)}>退钱给他…</button> : <span className="small muted">退钱由中方点</span>}</> : <Pill tone="amber">等中方 / 财务定：抵还是退</Pill>}
                </>}
      </div>
      {open && <Modal title={`退钱给客户 · ${r.rt_no}`} risk="red" onClose={() => setOpen(false)}
        footer={<><button type="button" className="btn" onClick={() => setOpen(false)}>取消</button><span className="grow" />{miss.length > 0 && <span className="why">还差：{miss.join('、')}</span>}
          <button type="button" className="btn primary" disabled={busy || !!miss.length} onClick={() => run('refund', { amount: amt, account_id: f.account, proof: f.proof, on: f.on }, '已记退款，流水已出')}>确认退 {money(amt, cur)}</button></>}>
        <div className="stack">
          <div className="small">客户的账上减掉这笔预付，同时从你选的账户出一笔「退款」流水。</div>
          <div className="grid2">
            <div className="field req"><label>退多少 {cur}（最多 {money(left, cur)}）</label><MoneyIn className="in" inputMode="numeric" value={f.amount === '' ? String(left) : f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })} /></div>
            <div className="field req"><label>哪天退的</label><DatePicker value={f.on} onChange={(v) => setF({ ...f, on: v })} /></div>
          </div>
          <div className="field req"><label>从哪个账户退</label><Choice value={f.account} onChange={(v) => setF({ ...f, account: v })} options={data.acc.map((a) => [a.id, a.name])} /></div>
          <div className="field req"><label>凭证（转账截图；现金拍照）</label><PhotoInput value={f.proof} onChange={(v) => setF({ ...f, proof: v })} label="放退款凭证" /></div>
        </div>
      </Modal>}
    </div>);
}

// 不认的货：要还给客户
export function ReturnGiveBack({ r }) {
  const { role, toast, refresh } = useApp(); const ok = hasAny(role, ['admin', 'manager', 'sales_manager', 'hotline']);
  const [how, setHow] = useState(''); const [photo, setPhoto] = useState(''); const [note, setNote] = useState('');
  if (r.status !== 'rejected' || (!r.back_need && !r.back_at)) return null;
  const go = async () => { try { await call(role, `select app.return_given_back($1,$2,$3,$4)`, [r.id, how, photo, note || null]); toast('已记，这张退货单结束'); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <div className="card-b" style={{ borderTop: '1px solid var(--line-2)' }}>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}><b>④ 货还给客户</b>
        {r.back_at ? <><Pill tone="green">{r.back_how === 'unwanted' ? '客户不要了' : '已还给客户'} · {dt(r.back_at)}</Pill>{r.back_photo && <Thumb src={r.back_photo} size={36} />}{r.back_note && <span className="small muted">{r.back_note}</span>}</>
          : <span className="small muted">没认这次退货，货还是客户的，要还给他；没还之前这张单一直在待办里</span>}</div>
      {!r.back_at && ok && <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 8 }}>
        <div className="field req"><label>怎么处理的</label><Choice value={how} onChange={setHow} options={[['back', '还给他了'], ['unwanted', '他不要了']]} /></div>
        <div className="field req"><label>{how === 'unwanted' ? '他说不要的截图' : '交接照片'}</label><PhotoInput value={photo} onChange={setPhoto} label="放照片" /></div>
        <div className="field"><label>说明</label><input className="in" value={note} onChange={(e) => setNote(e.target.value)} placeholder="例：随下一单一起带回去" /></div>
        <button type="button" className="btn primary" disabled={!how || !photo} title={!how ? '还差：怎么处理的' : !photo ? '还差：照片' : ''} onClick={go}>记好了 ✓</button>
      </div>}
    </div>);
}

// 确认错了 → 撤回（没检货、没退钱才有这个按钮）
export function ReturnUndo({ r, deal }) {
  const { role, toast, refresh } = useApp(); const [open, setOpen] = useState(false); const [why, setWhy] = useState('');
  if (role !== 'admin' || r.status !== 'approved' || r.settle === 'refund' || r.lines.some((x) => N(x.qty_good) + N(x.qty_scrap) > 0)) return null;
  const go = async () => { try { await call(role, `select app.return_undo($1,$2)`, [r.id, why]); toast('已撤回，回到「等中方确认」'); setOpen(false); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return <><button type="button" className="btn sm" onClick={() => setOpen(true)}>↶ 撤回确认</button>
    {open && <Modal title={`撤回确认 · ${r.rt_no}`} risk="red" onClose={() => setOpen(false)} footer={<><button type="button" className="btn" onClick={() => setOpen(false)}>取消</button><button type="button" className="btn primary" disabled={!why.trim()} onClick={go}>撤回</button></>}>
      <div className="stack"><div className="small">客户的账加回 <b>{money(r.amount, deal.currency)} {deal.currency}</b>，待检仓减掉 {qty(r.lines.reduce((a, x) => a + N(x.qty), 0))} 片，单子回到「等中方确认」。</div>
        <div className="field req"><label>为什么撤回</label><input className="in" autoFocus value={why} onChange={(e) => setWhy(e.target.value)} placeholder="例：点错了单子" /></div></div>
    </Modal>}</>;
}

// 上线前卖的货：按金蝶记录退
export function OldReturnForm({ customerId, onDone }) {
  const { role, toast, refresh } = useApp();
  const { data } = useData(() => call(role, `select * from app.old_sales($1)`, [customerId]), [customerId, role]);
  const [pick, setPick] = useState([]);   // [{code, qty}]
  const [f, setF] = useState(() => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return { type: 'quality', typeNote: '', reason: NOTE_OPTIONS.return[0], at: d.toISOString().slice(0, 16), photo: '' }; });
  const [busy, setBusy] = useState(false); const [add, setAdd] = useState('');
  const by = useMemo(() => Object.fromEntries((data || []).map((x) => [x.code, x])), [data]);
  if (!data) return <div className="empty">加载中…</div>;
  if (!data.length) return <div className="empty">金蝶里没有这位客户买过、还能退的货。</div>;
  const total = pick.reduce((a, x) => a + N(x.qty) * N(by[x.code]?.price), 0);
  const over = pick.find((x) => N(x.qty) > N(by[x.code]?.can_return));
  const miss = [!pick.some((x) => N(x.qty) > 0) && '退什么、几片', over && `${by[over.code].model} 最多 ${n0(by[over.code].can_return)} 片`, !f.photo && '实物照片', !f.reason?.trim() && '原因', f.type === 'other' && !f.typeNote.trim() && '「其他」是什么'].filter(Boolean);
  const go = async () => { setBusy(true); try {
    const ty = optSubmit('return_types', f.type);
    await call(role, `select app.set_opt_label('return_reason', app.request_old_return($1,$2,$3,$4,$5,$6), $7)`, [customerId, ty.base, f.type === 'other' ? `其他：${f.typeNote.trim()} · ${f.reason}` : f.reason,
      JSON.stringify(pick.filter((x) => N(x.qty) > 0).map((x) => ({ code: x.code, qty: N(x.qty) }))), new Date(f.at).toISOString(), f.photo, ty.label]);
    toast('已登记。下一步：今天跟客户对清、放客户确认截图，中方再确认'); refresh(); onDone?.();
  } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); } };
  return (
    <div className="stack">
      <div className="field req"><label>退的什么 <Info>只列金蝶里他买过、还没退完的。单价按金蝶最后一次卖给他的价，不能改。</Info></label>
        <Choice flat={false} value={add} onChange={(v) => { if (v && !pick.some((x) => x.code === v)) setPick([...pick, { code: v, qty: '' }]); setAdd(''); }} placeholder="输型号或编码找…"
          options={data.filter((x) => !pick.some((y) => y.code === x.code)).map((x) => [x.code, `${x.model} · ${x.category || ''} · ${x.code} · 还能退 ${n0(x.can_return)}`])} /></div>
      {pick.map((x) => { const s = by[x.code]; const bad = N(x.qty) > N(s.can_return); return (
        <div key={x.code} className="old-ret">
          <div className="or-m"><b>{s.model}</b> <span className="small muted">{s.category} · {s.code}</span><div className="small muted">{s.last_doc} · {dDate(s.last_on)} · 单价 {money(s.price)}</div></div>
          <input className={`in ${bad ? 'invalid' : ''}`} inputMode="numeric" value={x.qty} placeholder={`最多 ${n0(s.can_return)}`} onChange={(e) => setPick(pick.map((y) => (y.code === x.code ? { ...y, qty: e.target.value.replace(/\D/g, '') } : y)))} />
          <b className="or-a">{money(N(x.qty) * N(s.price))}</b>
          <button type="button" className="btn sm" aria-label="去掉" onClick={() => setPick(pick.filter((y) => y.code !== x.code))}>✕</button>
        </div>); })}
      {pick.length > 0 && <div className="row between"><span className="small muted">确认后先抵他现在的欠款，抵不完的可以退钱或下次出货自动抵</span><b>合计 {money(total)} XOF</b></div>}
      <div className="row" style={{ gap: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div className="field req"><label>收到退货的时间</label><DateTimeIn value={f.at} onChange={(v) => setF({ ...f, at: v })} /></div>
        <div className="field req"><label>实物照片（不是盒子）</label><PhotoInput value={f.photo} onChange={(v) => setF({ ...f, photo: v })} label="拍退回的货" /></div>
      </div>
      <div className="field req"><label>退货类型</label><div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><OptChoice optKey="return_types" title="退货类型" bases={RETURN_BASES} value={f.type} onChange={(k) => setF({ ...f, type: k })} options={Object.entries(RETURN_REASONS)} />
        {f.type === 'other' && <input className="in" value={f.typeNote} onChange={(e) => setF({ ...f, typeNote: e.target.value })} placeholder="「其他」是什么？（必填）" />}</div></div>
      <div className="field req"><label>具体原因</label><OptNote optKey="note_return" title="退货的具体原因" options={NOTE_OPTIONS.return} value={f.reason} onChange={(v) => setF({ ...f, reason: v })} /></div>
      <div className="row"><span className="grow" />{miss.length > 0 && <span className="why">还差：{miss.join('、')}</span>}<button type="button" className="btn primary lg" disabled={busy || !!miss.length} onClick={go}>提交退货申请</button></div>
    </div>);
}
