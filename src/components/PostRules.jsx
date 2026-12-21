// 647（Frank 12-21）：自动生成的流水按「场景」自动带分类（业务板块 / 收支大类 / 科目）。
//   · 规则平时锁着；改要先「解锁」→ 改 → 确认页（旧 → 新、从现在起生效、写一句为什么）→ 留进变更记录。
//   · 改规则只影响以后自动生成的流水；已有的某一笔要改，从「看流水 ›」进去单独改（也留痕）。
//   · 新的自动生成流水的场景：数据库 app.post_rule_defaults() 加一个场景 + 这里 SCENE_NOTE 加一句话，就自动出现在这张表里。
import React, { useState } from 'react';
import { call } from '../db/client.js';
import { useApp, useData, Modal, Info, Pill } from './ui.jsx';
import { OptChoice } from './Opts.jsx';
import { friendlyError, money, dDate } from '../lib/format.js';

export const SCENE_NOTE = {
  arr_intl: '到货单里登记的国际物流费（算进这批货的成本，不算开支）',
  arr_local: '到货单里的提货车费（Yango / 货车）（算进成本，不算开支）',
  arr_handling: '到货单里的搬运 / 帮忙费（算进本地物流成本，不算开支）',
  fob_advance: '只属于 FOB 那一批的运费 = 替客户垫的，向客户收回（不算开支、不进成本）',
  ship_freight: '订单出库时「我们出运费」付的运费（算开支）',
};
const FLOW_EXTRA = ['代垫运费'];
// 默认选项（和资金账户页的 CASH_CLASSES 同一份；中方在 ⚙ 里加的会自动并进来）
const BIZ = ['备件', '回收', '商企', '配件'];
const nm = (v) => (String(v || '').startsWith('x:') ? String(v).slice(2) : v || '');   // 中方在 ⚙ 里新加的选项值带 x: 前缀，存进库的是名字
const SUBJ = ['办公费', '差旅费', '业务招待费', '生活费', '租赁费', '福利费', '本地物流费', '国际物流费', '人工成本', '维修费', '物料消耗', '其他'];

export function usePostRules() {
  const { org, role, tick } = useApp();
  return useData(() => (org ? call(role, `select app.post_rules($1) as r`, [org]).then((x) => x[0]?.r || {}) : Promise.resolve({})), [org, role, tick]);
}

// 一行规则的三个选择框（业务板块 / 收支大类 / 科目）
export function RulePick({ v, onChange, disabled }) {
  const needCat = v.flow === '运营费用';
  return (
    <div className="row" style={{ gap: 6, flexWrap: 'wrap', opacity: disabled ? 0.55 : 1, pointerEvents: disabled ? 'none' : undefined }}>
      <span style={{ width: 120 }}><OptChoice optKey="cash_biz" title="业务板块" value={v.biz} onChange={(x) => onChange({ ...v, biz: nm(x) })} options={BIZ} /></span>
      <span style={{ width: 130 }}><OptChoice optKey="cash_flow_out" title="支出的收支大类" value={v.flow} onChange={(x) => onChange({ ...v, flow: nm(x) })} options={['运营费用', '采购支出', ...FLOW_EXTRA]} /></span>
      <span style={{ width: 140 }}><OptChoice optKey="cash_subject" title="财务科目" value={v.category || ''} onChange={(x) => onChange({ ...v, category: nm(x) })} options={SUBJ} placeholder={needCat ? '科目（必选）' : '科目（可不选）'} /></span>
    </div>);
}
const same = (a, b) => (a.biz || '') === (b.biz || '') && (a.flow || '') === (b.flow || '') && (a.category || '') === (b.category || '');
const txt = (r) => [r.biz, r.flow, r.category].filter(Boolean).join(' / ') || '—';

export function PostRulesModal({ onClose, focus, preset }) {
  const { org, role, toast, refresh } = useApp();
  const { data: rules } = usePostRules();
  const [open, setOpen] = useState(!!preset);   // 解锁了没有（从「看流水」带着新分类过来 = 已经确认过要改，直接进编辑）
  const [askUnlock, setAskUnlock] = useState(false);
  const [draft, setDraft] = useState(() => (preset && focus ? { [focus]: preset } : {}));
  const [sure, setSure] = useState(null); const [why, setWhy] = useState(''); const [busy, setBusy] = useState(false);
  if (!rules) return <Modal title="自动记账规则" onClose={onClose}><div className="muted small">读取中…</div></Modal>;
  const admin = role === 'admin';
  const keys = Object.keys(rules);
  const changed = keys.filter((k) => draft[k] && !same(draft[k], rules[k]));
  const bad = changed.find((k) => !draft[k].biz || !draft[k].flow || (draft[k].flow === '运营费用' && !draft[k].category));
  const save = async () => {
    setBusy(true);
    try {
      for (const k of changed) await call(role, `select app.post_rule_set($1,$2,$3,$4)`, [org, k, JSON.stringify(draft[k]), why]);
      toast(`规则改好了（${changed.length} 条），从现在起自动生成的流水按新的带分类`); refresh(); onClose();
    } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  return (
    <Modal wide title={<span className="row" style={{ gap: 8 }}>自动记账规则 {open ? <Pill tone="amber">已解锁 · 改完要确认</Pill> : <Pill tone="gray">🔒 锁着</Pill>}</span>} onClose={onClose}
      footer={<><span className="small muted">改规则只影响以后自动生成的流水；已有的某一笔，从「看流水 ›」进去单独改。</span><span className="grow" />
        <button type="button" className="btn" onClick={onClose}>关闭</button>
        {admin && !open && <button type="button" className="btn primary" onClick={() => setAskUnlock(true)}>🔓 解锁修改</button>}
        {admin && open && <button type="button" className="btn primary" disabled={!changed.length || !!bad} title={bad ? `「${rules[bad]?.label}」选了运营费用要选科目` : !changed.length ? '还没改任何一条' : ''} onClick={() => setSure(true)}>看一下改了什么 →</button>}</>}>
      <div className="stack">
        <div className="hint hi">系统自动生成流水的时候（付到货运费、付发货运费…），按这张表自动带 业务板块 / 收支大类 / 科目，不用每次选。<Info>平时锁着，防止手滑改掉。真要改：点「解锁修改」→ 改 → 确认页看清旧的和新的 → 写一句为什么 → 生效，变更记录里查得到谁哪天改的。</Info></div>
        <table className="t">
          <thead><tr><th style={{ width: 230 }}>场景</th><th>现在的规则</th>{open && <th>改成</th>}</tr></thead>
          <tbody>{keys.map((k) => {
            const r = rules[k]; const d = draft[k] || { biz: r.biz, flow: r.flow, category: r.category || '' };
            return (<tr key={k} className={focus === k ? 'row-hl' : ''}>
              <td><b>{r.label}</b><div className="small muted">{SCENE_NOTE[k] || ''}</div></td>
              <td>{txt(r)}</td>
              {open && <td><RulePick v={d} onChange={(v) => setDraft((x) => ({ ...x, [k]: v }))} />{draft[k] && !same(draft[k], r) && <Pill tone="amber">改了</Pill>}</td>}
            </tr>);
          })}</tbody>
        </table>
        {!admin && <div className="small muted">规则只有中方能改。</div>}
      </div>
      {askUnlock && <Modal title="解锁自动记账规则？" risk="yellow" onClose={() => setAskUnlock(false)} footer={<><button type="button" className="btn" onClick={() => setAskUnlock(false)}>不改了</button><button type="button" className="btn primary" onClick={() => { setOpen(true); setAskUnlock(false); }}>解锁</button></>}>
        <div className="small">解锁以后能改每个场景带的分类。改完不会马上生效 —— 还要在确认页看清旧的和新的、写一句为什么，点确认才生效。</div>
      </Modal>}
      {sure && <Modal title="确认改这些规则" risk="red" onClose={() => setSure(null)} footer={<><button type="button" className="btn" onClick={() => setSure(null)}>回去改</button><button type="button" className="btn primary" disabled={busy || !why.trim()} title={!why.trim() ? '写一句为什么改' : ''} onClick={save}>确认，从现在起生效</button></>}>
        <div className="stack">
          <table className="t"><thead><tr><th>场景</th><th>原来</th><th>改成</th></tr></thead>
            <tbody>{changed.map((k) => <tr key={k}><td>{rules[k].label}</td><td className="muted">{txt(rules[k])}</td><td><b>{txt(draft[k])}</b></td></tr>)}</tbody></table>
          <div className="small">已经生成的流水<b>不会</b>跟着改；以后自动生成的按新的带。</div>
          <div className="field req"><label>为什么改（进变更记录）</label><input className="in" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="例：搬运费以后算运营费用，不进货的成本" /></div>
        </div>
      </Modal>}
    </Modal>);
}

export function PostRulesButton({ className = 'btn sm ghost' }) {
  const [o, setO] = useState(false);
  return <><button type="button" className={className} onClick={() => setO(true)}>🔒 自动记账规则</button>{o && <PostRulesModal onClose={() => setO(false)} />}</>;
}

// ───────── 「看流水 ›」：自动生成的那笔流水生成成功了没、带了什么分类；中方 / 财务能单笔改，也能「以后都这样」去改规则 ─────────
const MV_STATUS = { approved: ['已记账', 'green'], confirmed: ['已记账', 'green'], pending: ['等核对 / 等批', 'amber'], rejected: ['没认（作废）', 'red'] };
export function MoveLink({ id, label = '看流水 ›', className = 'linkbtn small' }) {
  const [o, setO] = useState(false);
  if (!id) return null;
  return <><button type="button" className={className} onClick={(e) => { e.stopPropagation(); setO(true); }}>{label}</button>{o && <MovePeekModal id={id} onClose={() => setO(false)} />}</>;
}

export function MovePeekModal({ id, onClose }) {
  const { role, toast, refresh, go } = useApp();
  const { data, error } = useData(() => call(role, `select app.move_peek($1) as m`, [id]).then((x) => x[0]?.m), [id]);
  const [edit, setEdit] = useState(null); const [why, setWhy] = useState(''); const [rule, setRule] = useState(null); const [proof, setProof] = useState(null);
  const canEdit = ['admin', 'finance'].includes(role) || role === 'country_manager';
  const scene = data?.arrival?.scene || (data?.shipment ? 'ship_freight' : null);
  const save = async () => {
    try { await call(role, `select app.move_reclass($1,$2)`, [id, JSON.stringify({ ...edit, reason: why })]); toast('这一笔的分类改好了'); refresh(); setEdit(null); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  const st = MV_STATUS[data?.status] || [data?.status, 'gray'];
  return (
    <Modal title="这笔流水" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>关闭</button>
      {data && canEdit && !edit && <button type="button" className="btn" onClick={() => setEdit({ biz: data.biz || '', flow: data.flow || '', category: data.category || '' })}>改这一笔的分类</button>}
      {edit && <button type="button" className="btn primary" disabled={!why.trim() || !edit.biz || !edit.flow || (edit.flow === '运营费用' && !edit.category)} title={!why.trim() ? '写一句为什么改' : ''} onClick={save}>保存这一笔</button>}</>}>
      {error ? <div className="banner warn">{friendlyError(error)}</div> : !data ? <div className="muted small">读取中…</div> : <div className="stack">
        <div className="row" style={{ gap: 8 }}><Pill tone="green">✓ 流水已生成</Pill><Pill tone={st[1]}>{st[0]}</Pill></div>
        <dl className="kv-sure">
          <dt>金额</dt><dd><b>{money(data.amount, data.currency)} {data.currency}</b>（{data.kind === 'expense' ? '支出' : data.kind}）</dd>
          <dt>账户</dt><dd>{data.account}{data.is_public && <> <Pill tone="amber">{data.staff || '持有人'} 垫付 · 核对后从他欠公司的钱里减</Pill></>}</dd>
          <dt>日期</dt><dd>{dDate(data.on_date)}{data.created_by && ` · ${data.created_by} 记的`}</dd>
          <dt>分类</dt><dd>{edit ? <RulePick v={edit} onChange={setEdit} /> : <b>{[data.biz, data.flow, data.category].filter(Boolean).join(' / ') || '—'}</b>}</dd>
          <dt>说明</dt><dd>{data.note || '—'}</dd>
          {data.arrival && <><dt>来自</dt><dd><button type="button" className="linkbtn" onClick={() => { try { sessionStorage.setItem('la9s.arr.open', data.arrival.id); } catch { /* */ } onClose(); go('arrivals'); }}>到货单 {data.arrival.no}</button></dd></>}
          {data.shipment && <><dt>来自</dt><dd>发货 {data.shipment.out_no}</dd></>}
          <dt>凭证</dt><dd>{data.has_proof ? (proof ? <img src={proof} alt="凭证" style={{ maxWidth: 220, borderRadius: 6 }} /> : <button type="button" className="btn sm" onClick={async () => { try { setProof((await call(role, `select app.move_proof($1) as p`, [id]))[0]?.p || ''); } catch (e) { toast(friendlyError(e), 'err'); } }}>看凭证</button>) : <Pill tone="red">没凭证</Pill>}</dd>
          {data.decide_note && <><dt>处理说明</dt><dd>{data.decide_note}</dd></>}
        </dl>
        {edit && <div className="field req"><label>为什么改（进变更记录）</label><input className="in" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="例：这车拉的是回收的货" /></div>}
        {edit && scene && role === 'admin' && <div className="small muted">以后同一种也都这样？<button type="button" className="linkbtn" onClick={() => setRule(edit)}>去改「自动记账规则」（要解锁 + 确认）</button></div>}
      </div>}
      {rule && <PostRulesModal focus={scene} preset={rule} onClose={() => setRule(null)} />}
    </Modal>);
}
