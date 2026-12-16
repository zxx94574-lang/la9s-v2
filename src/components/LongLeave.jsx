// 长假 / 产假（待改 581，0138）：起止日期 + 类型 + 带薪不带薪。员工申请 → 中方批；中方登记直接生效。
// 批准的假期里自动是「休假中」（到期自动变回在职）；带薪假的工作日算出勤、底薪照发；假期里没打卡不算异常。
// 一两天的短请假（自己填、不用批、不算出勤）还是打卡页的「请假」，不走这里。
import React, { useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Pill, Modal, DatePicker, RangePicker, Choice, PhotoInput, FRow, ConfirmBtn, Info, LazyThumb } from './ui.jsx';
import { OptChoice } from './Opts.jsx';
import { EmpLink } from './Archives.jsx';
import { today, friendlyError, dDate } from '../lib/format.js';

export const LEAVE_TYPES = ['产假', '年假', '病假', '事假'];
const UNPAID = ['事假'];   // 默认不带薪的类型；别的默认带薪，登记 / 批准时都能改
const md = (d) => String(dDate(d) || '').slice(5, 10);
const ST = { pending: ['等中方批', 'amber'], approved: ['已批准', 'green'], rejected: ['没批', 'gray'], cancelled: ['已撤销', 'gray'] };

// 今天谁在休假：{ 员工 id: { to_day, kind?, paid? } }
export function useOnLeave() {
  const { org, role } = useApp();
  const { data } = useData(() => call(role, `select * from app.on_leave($1)`, [org]).catch(() => []), [org, role]);
  return Object.fromEntries((data || []).map((r) => [r.employee_id, r]));
}
export function OnLeavePill({ lv }) {
  if (!lv) return null;
  return <Pill tone="amber" title={`${lv.kind ? `${lv.kind}${lv.paid === false ? '（不带薪）' : lv.paid ? '（带薪）' : ''} · ` : ''}${dDate(lv.from_day)} → ${dDate(lv.to_day)}，到期自动变回在职`}>休假中 至 {md(lv.to_day)}</Pill>;
}

export function LongLeaveModal({ emp, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const admin = role === 'admin';
  const [f, setF] = useState({ kind: '产假', paid: true, from: today(), to: '', reason: '', proof: null });
  // 中方从清单里点「登记休假」：先选给谁登记（从员工档案里点进来的已经带着人）
  const { data: staff } = useData(() => (admin && !emp ? q(`select id, coalesce(short_name, full_name) as name, emp_no from app.employees where org_id = $1 and active and deleted_at is null order by 2`, [org]) : Promise.resolve([])), [org, admin, !emp]);
  const [who, setWho] = useState(emp?.id || '');
  const days = f.from && f.to ? Math.round((new Date(f.to) - new Date(f.from)) / 864e5) + 1 : 0;
  const ok = f.kind && f.from && f.to && f.to >= f.from && (!admin || who);
  const go = async () => {
    try {
      await call(role, `select app.long_leave_request($1,$2)`, [org, JSON.stringify({ ...f, paid: admin ? f.paid : undefined, employee_id: who || null })]);
      toast(admin ? `已登记，${f.from <= today() ? '现在就是「休假中」' : `${f.from} 起「休假中」`}` : '已提交，等中方批'); refresh(); onClose();
    } catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <Modal title={emp ? `登记休假 · ${emp.name}` : admin ? '登记休假' : '申请长假 / 产假'} onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!ok} title={!ok ? `${admin && !who ? '选员工，' : ''}选类型，起止日期填全` : ''} onClick={go}>{admin ? '登记（直接生效）' : '提交申请'}{days > 0 ? ` · ${days} 天` : ''}</button></>}>
      <div className="stack">
        {admin && !emp && <FRow label="谁休假" req><Choice value={who} onChange={setWho} placeholder="选员工" options={(staff || []).map((x) => [x.id, `${x.name}${x.emp_no ? ` · ${x.emp_no}` : ''}`])} /></FRow>}
        <FRow label="类型" req><OptChoice optKey="leave_type" title="假期类型" options={LEAVE_TYPES} value={f.kind} onChange={(v) => setF({ ...f, kind: v, paid: !UNPAID.includes(v) })} /></FRow>
{admin &&         <FRow label={<>工资 <Info>带薪：假期里按排班该上班的日子都算出勤，底薪照发；奖金按当月实际业绩算。不带薪：这些天不算出勤。两种都不算打卡异常。</Info></>} req>
          <Choice value={f.paid ? 'y' : 'n'} onChange={(v) => setF({ ...f, paid: v === 'y' })} options={[['y', '带薪（照发）'], ['n', '不带薪']]} /></FRow>}
        <FRow label="从哪天到哪天" req><span className="row" style={{ gap: 8, flexWrap: 'wrap' }}><RangePicker value={[f.from, f.to || f.from]} onChange={([a, b]) => setF({ ...f, from: a, to: b })} />{days > 0 && <b>{days} 天</b>}
          <Info>点开日历，点第一天再点最后一天。到了最后一天第二天自动变回在职；提前回来或要延长，中方改结束日期。</Info></span></FRow>
        {!admin && <div className="hint hi">带薪还是不带薪由中方批的时候定。</div>}
        <FRow label="说明"><input className="in" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="比如：预产期 1 月中" /></FRow>
        <FRow label="证明（可不传）"><PhotoInput value={f.proof} onChange={(v) => setF({ ...f, proof: v })} label="传证明" camera={false} /></FRow>
      </div>
    </Modal>);
}

function EndModal({ r, onClose }) {
  const { role, toast, refresh } = useApp();
  const [to, setTo] = useState(dDate(r.to_day));
  const go = async () => { try { await call(role, `select app.long_leave_set_end($1,$2,$3)`, [r.id, to, null]); toast('结束日期已改'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title={`改结束日期 · ${r.short_name} ${r.kind}`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!to || to === dDate(r.to_day)} onClick={go}>保存</button></>}>
      <div className="stack">
        <div className="hint">现在是 {dDate(r.from_day)} → {dDate(r.to_day)}。提前回来就把结束日期改成休假的最后一天；要延长就往后改。{r.paid ? '带薪天数跟着变，工资表刷新后生效。' : ''}</div>
        <FRow label="休假最后一天" req><DatePicker value={to} onChange={setTo} /></FRow>
      </div>
    </Modal>);
}

// 清单：中方 / 国家经理看全部（等批的排最前），其他人只看自己的
export function LongLeavePanel({ mine }) {
  const { org, role, toast, refresh } = useApp();
  const admin = role === 'admin';
  const { data } = useData(() => call(role, `select * from app.long_leave_list($1)`, [org]).catch(() => []), [org, role]);
  const [add, setAdd] = useState(false); const [end, setEnd] = useState(null); const [all, setAll] = useState(false);
  const { data: notes } = useData(() => call(role, `select id from app.long_leave_notes($1) where what = 'result'`, [org]).catch(() => []), [org, role]);
  const fresh = new Set((notes || []).map((n) => n.id));
  const rows = data || []; const t = today();
  const live = rows.filter((r) => r.status === 'pending' || fresh.has(r.id) || (r.status === 'approved' && dDate(r.to_day) >= t));
  const list = all ? rows : live;
  const act = async (sql, args, msg) => { try { await call(role, sql, args); toast(msg); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <div className="card card-b" style={{ marginTop: 12 }}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><div className="pd-h" style={{ margin: 0 }}>{mine ? '我的长假 / 产假' : '长假 / 产假'}</div>
        <Info>产假、年假这种一段日子的假。{admin ? '员工申请的要你批；你登记的直接生效。' : '提交后等中方批，批了才算。'}批准的假期里档案上自动显示「休假中」，到期自动变回在职。带薪的照发底薪。一两天的事还是用「请假」。</Info>
        <span className="grow" />
        {rows.length > live.length && <button type="button" className="linkbtn" onClick={() => setAll(!all)}>{all ? '只看进行中的' : `看全部 ${rows.length} 条`}</button>}
        <button type="button" className="btn sm" onClick={() => setAdd(true)}>{admin ? '＋ 登记休假' : '＋ 申请长假'}</button></div>
      {list.length === 0 ? <div className="muted small" style={{ marginTop: 8 }}>{admin ? '现在没有人在休长假，也没有等批的申请。' : '没有进行中的长假。'}</div>
        : <div className="stack" style={{ gap: 8, marginTop: 10 }}>{list.map((r) => {
          const on = r.status === 'approved' && dDate(r.from_day) <= t && dDate(r.to_day) >= t;
          return (
            <div key={r.id} className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              {!mine && <b><EmpLink id={r.employee_id} name={r.short_name} /></b>}
              <Pill tone={on ? 'amber' : ST[r.status][1]}>{on ? '休假中' : ST[r.status][0]}</Pill>
              <span>{r.kind}{r.status === 'pending' ? '' : ` · ${r.paid ? '带薪' : '不带薪'}`}</span>
              <span className="mono">{dDate(r.from_day)} → {dDate(r.to_day)}</span>
              <span className="muted small">{r.work_days} 个工作日{r.reason ? ` · ${r.reason}` : ''}{r.decide_note ? ` · ${r.decide_note}` : ''}</span>
              <LazyThumb has={r.has_proof} label="证明" load={async () => (await call(role, `select proof from app.long_leaves where id = $1`, [r.id]))[0]?.proof} />
              <span className="grow" />
              {fresh.has(r.id) && <button type="button" className="btn sm primary" onClick={() => act(`select app.long_leave_seen($1)`, [r.id], '好')}>知道了</button>}
              {admin && r.status === 'pending' && <>
                <ConfirmBtn className="btn sm primary" title={`批准 ${r.short_name} 的${r.kind} · 带薪？`} body={`${dDate(r.from_day)} → ${dDate(r.to_day)}，${r.work_days} 个工作日都算出勤，底薪照发。批准后到日子自动显示「休假中」。`} okText="批准 · 带薪" onOk={() => act(`select app.long_leave_decide($1,true,true,null)`, [r.id], '已批准 · 带薪')}>批 · 带薪</ConfirmBtn>
                <ConfirmBtn className="btn sm" title={`批准 ${r.short_name} 的${r.kind} · 不带薪？`} body={`${dDate(r.from_day)} → ${dDate(r.to_day)}，${r.work_days} 个工作日不算出勤、不发底薪，也不算打卡异常。`} okText="批准 · 不带薪" onOk={() => act(`select app.long_leave_decide($1,true,false,null)`, [r.id], '已批准 · 不带薪')}>批 · 不带薪</ConfirmBtn>
                <ConfirmBtn className="btn sm ghost" title="不批这条申请？" body="不批以后这段日子照常要打卡。" okText="不批" onOk={() => act(`select app.long_leave_decide($1,false,null,null)`, [r.id], '已退回')}>不批</ConfirmBtn></>}
              {admin && r.status === 'approved' && <button type="button" className="btn sm" onClick={() => setEnd(r)}>改结束日期</button>}
              {(admin ? ['pending', 'approved'].includes(r.status) : r.status === 'pending') && <ConfirmBtn className="btn sm ghost" title="撤销这条休假？" body={r.status === 'approved' ? '撤销以后这段日子不再算休假：带薪的天数从出勤里去掉，没打卡的日子重新算异常。只是提前回来的话，用「改结束日期」。' : '撤销这条还没批的申请。'} okText="确认撤销" risk={r.status === 'approved' ? 'red' : 'yellow'} onOk={() => act(`select app.long_leave_cancel($1,null)`, [r.id], '已撤销')}>撤销</ConfirmBtn>}
            </div>); })}</div>}
      {add && <LongLeaveModal onClose={() => setAdd(false)} />}
      {end && <EndModal r={end} onClose={() => setEnd(null)} />}
    </div>);
}

// 待办里的长假行（0140）：中方 = 谁的申请等批（点了去打卡页批）；本人 = 批了 / 没批（点「知道了」才消）
export function LongLeaveTodo({ go }) {
  const { org, role, toast, refresh } = useApp();
  const { data } = useData(() => call(role, `select * from app.long_leave_notes($1)`, [org]).catch(() => []), [org, role]);
  if (!data?.length) return null;
  const seen = async (e, r) => { e.stopPropagation(); try { await call(role, `select app.long_leave_seen($1)`, [r.id]); toast('好'); refresh(); } catch (er) { toast(friendlyError(er), 'err'); } };
  return data.map((r) => (r.what === 'approve' ? (
    <div key={r.id} className="row between todo-row" onClick={() => go('attendance')}>
      <div><span className="pill red">休假申请</span> <b style={{ fontSize: 15 }}>{r.short_name}</b> <span>{r.kind} · {dDate(r.from_day)} → {dDate(r.to_day)}</span> <span className="small muted">等你批，带薪还是不带薪你定</span></div>
      <button type="button" className="btn sm primary" onClick={(e) => { e.stopPropagation(); go('attendance'); }}>去批</button>
    </div>) : (
    <div key={r.id} className="row between todo-row" onClick={() => go('attendance')}>
      <div><span className={`pill ${r.status === 'approved' ? 'green' : 'red'}`}>{r.status === 'approved' ? '休假批了' : '休假没批'}</span> <b style={{ fontSize: 15 }}>{r.kind}</b> <span>{dDate(r.from_day)} → {dDate(r.to_day)}</span>
        {r.status === 'approved' && <span className="small muted"> · {r.paid ? '带薪：这些天照发' : '不带薪：这些天不发'}</span>}</div>
      <button type="button" className="btn sm" onClick={(e) => seen(e, r)}>知道了</button>
    </div>)));
}
