// 656（Frank 12-31）：打卡看板 —— 一进来一眼看到：打卡率 / 已打卡 / 未打卡 + 没打卡的原因；下面日历当明细（每天三个带颜色的小方块，点一天看当天），
// 再下面一人一行（原来的「月汇总」「按员工看日历」并成这一张，点人开他的日历）。日期用全站那一个 PeriodBar。
// 数据只有一份：app.att_days(org, from, to) 每人每天一个结论（0180）；谁能看谁在数据库里定（主管看手下、中方看全部）。
// 655：放假公告 HolidayModal（只中方发）+ HolidayBanner（所有人顶上看得到）。
import React, { useMemo, useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Modal, Drawer, RangePicker, DatePicker, PeriodBar, usePeriod, Pill, Info } from './ui.jsx';
import Grid from './Grid.jsx';
import AttCalendar from './AttCalendar.jsx';
import { today, friendlyError } from '../lib/format.js';
import { t as tr } from '../lib/i18n.js';

const TZ = 'Africa/Abidjan';
const hm = (v) => (v ? new Date(v).toLocaleTimeString('fr-FR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }) : '');
const pad = (n) => String(n).padStart(2, '0');
const D10 = (v) => String(v).slice(0, 10);
const md = (d) => D10(d).slice(5);
export const ATT_ST = { ok: ['正常', 'green'], late: ['迟到', 'amber'], early: ['早退', 'amber'], offsite: ['地点不对', 'amber'], absent: ['没来', 'red'], leave: ['请假', 'gray'], longleave: ['休长假', 'gray'], holiday: ['放假', 'gray'] };
const PUNCHED = ['ok', 'late', 'early', 'offsite'];
const WARN = ['late', 'early', 'offsite'];
const tally = (rows) => { const c = { ok: 0, late: 0, early: 0, offsite: 0, absent: 0, leave: 0, longleave: 0, holiday: 0 }; for (const r of rows) c[r.status] = (c[r.status] || 0) + 1; return c; };

export function useHolidays() {
  const { org, tick } = useApp();
  const { data } = useData(() => q(`select id, from_day::text as from_day, to_day::text as to_day, name, note from app.holidays where org_id = $1 and voided_at is null and to_day >= (now() at time zone 'Africa/Abidjan')::date - 62 order by from_day`, [org]).catch(() => []), [org, tick]);
  return data || [];
}

// 所有人登录后顶上那一条：正在放的假 + 14 天内要放的假
export function HolidayBanner() {
  const hs = useHolidays(); const td = today();
  const soon = new Date(); soon.setDate(soon.getDate() + 14); const lim = `${soon.getFullYear()}-${pad(soon.getMonth() + 1)}-${pad(soon.getDate())}`;
  const show = hs.filter((h) => h.to_day >= td && h.from_day <= lim);
  if (!show.length) return null;
  return (
    <div className="hol-bar">{show.map((h) => (
      <div key={h.id} className="hol-line"><span className="pill gray">{tr(h.from_day <= td ? '放假中' : '放假')}</span>
        <b>{h.from_day === h.to_day ? md(h.from_day) : `${md(h.from_day)} → ${md(h.to_day)}`}</b><b>{tr(h.name)}</b>{h.note && <span className="muted">{h.note}</span>}</div>))}
    </div>);
}

const HOL_NAMES = ['元旦', '复活节', '劳动节', '独立日', '开斋节', '宰牲节', '圣诞节', '春节', '公司放假'];
export function HolidayModal({ onClose }) {
  const { org, role, toast, refresh } = useApp();
  const hs = useHolidays();
  const [f, setF] = useState({ from: today(), to: today(), name: '', note: '' });
  const [voiding, setVoiding] = useState(null);
  const days = f.from && f.to ? Math.round((new Date(f.to) - new Date(f.from)) / 864e5) + 1 : 0;
  const save = async () => {
    try { await call(role, `select app.holiday_save($1,$2)`, [org, JSON.stringify(f)]); toast('已发放假公告，所有人都看得到'); setF({ from: today(), to: today(), name: '', note: '' }); refresh(); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  const doVoid = async () => {
    try { await call(role, `select app.holiday_void($1,$2)`, [voiding.id, voiding.why]); toast('已撤掉这条公告'); setVoiding(null); refresh(); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <Modal title="放假公告" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>关闭</button><button type="button" className="btn primary" disabled={!f.name.trim() || !days} onClick={save}>{`发公告 ${days > 0 ? days : ''} 天`}</button></>}>
      <div className="stack">
        <div className="hint hi">发了以后所有人登录都看得到。放假的日子不用打卡、不算缺勤；按排班本来该上班的那几天算出勤，工资照发。</div>
        <div className="field req"><label>从哪天到哪天</label><RangePicker value={[f.from, f.to]} onChange={([a, b]) => setF({ ...f, from: a, to: b })} /></div>
        <div className="field req"><label>假期名字</label><input className="in" list="hol-names" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="例：元旦" />
          <datalist id="hol-names">{HOL_NAMES.map((n) => <option key={n} value={n} />)}</datalist></div>
        <div className="field"><label>说一句（可不写）</label><input className="in" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="例：1 月 4 日周一正常上班" /></div>
        {hs.length > 0 && <div className="stack" style={{ gap: 6 }}><div className="small muted">已经发的</div>
          {hs.map((h) => <div key={h.id} className="row" style={{ gap: 8, flexWrap: 'wrap' }}><b>{h.from_day === h.to_day ? h.from_day : `${h.from_day} → ${h.to_day}`}</b><span>{h.name}</span>{h.note && <span className="muted small">{h.note}</span>}<span className="grow" />
            {voiding?.id === h.id ? <><input className="in" style={{ maxWidth: 180 }} autoFocus value={voiding.why} onChange={(e) => setVoiding({ ...voiding, why: e.target.value })} placeholder="为什么撤" /><button type="button" className="btn sm" disabled={!voiding.why.trim()} onClick={doVoid}>确认撤掉</button></>
              : <button type="button" className="btn sm" onClick={() => setVoiding({ id: h.id, why: '' })}>撤掉</button>}</div>)}</div>}
      </div>
    </Modal>);
}

function StartModal({ start, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const [d, setD] = useState(start || today());
  const go = async () => { try { await call(role, `select app.att_start_set($1,$2)`, [org, d]); toast('已保存'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title="打卡从哪天开始算" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" onClick={go}>保存</button></>}>
      <div className="stack"><div className="hint hi">这一天以前的日子不算缺卡，看板和日历都从这天算起。</div>
        <div className="field req"><label>开始日期</label><DatePicker value={d} onChange={setD} /></div></div>
    </Modal>);
}

export default function AttBoard({ admin, day, setDay, dayGrid, extra }) {
  const { org, role, tick } = useApp();
  const P = usePeriod('attendance', 'day');
  const [calM, setCalM] = useState(null);          // 日历翻到哪个月（空 = 跟着日期条的结束日）
  const [open, setOpen] = useState(null);          // 点开的员工 → 他的日历
  const [hol, setHol] = useState(false);
  const [startOpen, setStartOpen] = useState(false);
  const month = calM || P.to.slice(0, 7);
  const [y, mo] = month.split('-').map(Number);
  const mFrom = `${month}-01`; const mTo = `${month}-${pad(new Date(y, mo, 0).getDate())}`;
  const from = P.from < mFrom ? P.from : mFrom; const to = P.to > mTo ? P.to : mTo;
  const { data } = useData(async () => {
    const [rows, st] = await Promise.all([
      call(role, `select employee_id, emp_no, short_name, department, position, day::text as day, status, in_at, out_at, early_note, reason from app.att_days($1,$2,$3)`, [org, from, to]),
      q(`select value from app.org_settings where org_id = $1 and key = 'att_start'`, [org]).catch(() => [])]);
    return { rows, start: st[0]?.value?.date || null };
  }, [org, role, from, to, tick]);
  const hs = useHolidays();
  const rows = data?.rows || [];
  const inP = useMemo(() => rows.filter((r) => r.day >= P.from && r.day <= P.to), [rows, P.from, P.to]);
  const c = useMemo(() => tally(inP), [inP]);
  const one = P.from === P.to; const unit = one ? '人' : '人次';
  const punched = c.ok + c.late + c.early + c.offsite; const due = punched + c.absent; const notP = c.absent + c.leave + c.longleave + c.holiday;
  const rate = due ? Math.round((punched / due) * 100) : null;
  const byDay = useMemo(() => { const m = {}; for (const r of rows) (m[r.day] = m[r.day] || []).push(r); return m; }, [rows]);
  const people = useMemo(() => { const m = new Map(); for (const r of inP) { let e = m.get(r.employee_id); if (!e) { e = { id: r.employee_id, emp_no: r.emp_no, short_name: r.short_name, department: r.department, due: 0, ok: 0, late: 0, early: 0, offsite: 0, absent: 0, leave: 0, longleave: 0, holiday: 0 }; m.set(r.employee_id, e); } e[r.status] += 1; if (!['leave', 'longleave', 'holiday'].includes(r.status)) e.due += 1; } return [...m.values()].sort((a, b) => b.absent - a.absent || (b.late + b.early + b.offsite) - (a.late + a.early + a.offsite) || String(a.emp_no).localeCompare(String(b.emp_no))); }, [inP]);
  const sel = day && byDay[day] ? day : (one ? P.from : null);
  const selRows = (sel && byDay[sel]) || [];
  const lead = (new Date(y, mo - 1, 1).getDay() + 6) % 7;
  const mdays = Array.from({ length: new Date(y, mo, 0).getDate() }, (_, i) => `${month}-${pad(i + 1)}`);
  const shift = (k) => { const d = new Date(y, mo - 1 + k, 1); setCalM(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`); };
  const td = today();
  const holOf = (d) => hs.find((h) => d >= h.from_day && d <= h.to_day);
  const before = data?.start && P.to < data.start;
  const n = (v) => (v == null ? '—' : v);
  const eCols = [
    { key: 'emp_no', label: '工号', w: 80, render: (e) => <span className="mono">{e.emp_no}</span> },
    { key: 'short_name', label: '谁', w: 130, render: (e) => <button type="button" className="linkbtn" onClick={(ev) => { ev.stopPropagation(); setOpen(e); }}>{e.short_name}</button> },
    { key: 'department', label: '部门', w: 120 },
    { key: 'due', label: '应到 天', w: 80, type: 'number' },
    { key: 'done', label: '出勤 天', w: 90, type: 'number', value: (e) => e.ok + e.late + e.early + e.offsite, render: (e) => { const v = e.ok + e.late + e.early + e.offsite; return <span className={`pill ${v >= e.due ? 'green' : v >= e.due - 1 ? 'amber' : 'red'}`}>{v} / {e.due}</span>; } },
    { key: 'late', label: '迟到', w: 70, type: 'number', render: (e) => (e.late ? <span className="amber-t2">{e.late}</span> : 0) },
    { key: 'early', label: '早退', w: 70, type: 'number', render: (e) => (e.early ? <span className="amber-t2">{e.early}</span> : 0) },
    { key: 'offsite', label: '地点不对', w: 90, type: 'number', render: (e) => (e.offsite ? <span className="amber-t2">{e.offsite}</span> : 0) },
    { key: 'absent', label: '没来', w: 70, type: 'number', render: (e) => (e.absent ? <span className="red-t2">{e.absent}</span> : 0) },
    { key: 'leave', label: '请假', w: 70, type: 'number', value: (e) => e.leave + e.longleave },
    { key: 'holiday', label: '放假', w: 70, type: 'number' },
  ];
  const sCols = [
    { key: 'emp_no', label: '工号', w: 80, render: (r) => <span className="mono">{r.emp_no}</span> },
    { key: 'short_name', label: '谁', w: 130, render: (r) => <button type="button" className="linkbtn" onClick={(ev) => { ev.stopPropagation(); setOpen({ id: r.employee_id, emp_no: r.emp_no, short_name: r.short_name }); }}>{r.short_name}</button> },
    { key: 'status', label: '结论', w: 110, value: (r) => ATT_ST[r.status]?.[0] || r.status, render: (r) => <Pill tone={ATT_ST[r.status]?.[1] || 'gray'}>{ATT_ST[r.status]?.[0] || r.status}</Pill> },
    { key: 'in_at', label: '上班', w: 80, value: (r) => hm(r.in_at) },
    { key: 'out_at', label: '下班', w: 80, value: (r) => hm(r.out_at) },
    { key: 'why', label: '原因', w: 240, value: (r) => r.reason || r.early_note || '' },
  ];
  return (
    <>
      <div className="row period-bar" style={{ justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        {admin && <button type="button" className="btn" onClick={() => setHol(true)}>放假公告</button>}
        <PeriodBar p={P} />
      </div>
      {!data ? <div className="empty">加载中…</div> : (
        <>
          <div className="card ab-top">
            <div className="ab-cell ab-main"><div className="ab-k">打卡率</div><div className={`ab-v ${rate == null ? '' : rate >= 95 ? 'g' : rate >= 85 ? 'a' : 'r'}`}>{rate == null ? '—' : `${rate}%`}</div>
              <div className="ab-s">{before ? `${data.start} 开始算` : due ? `应到 ${due} ${unit}` : '这段日子没有该上班的人'}</div></div>
            <div className="ab-cell"><div className="ab-k">已打卡</div><div className="ab-v2">{n(punched)}<small>{unit}</small></div>
              <div className="ab-tags">{due > 0 && <span className="pill green">正常 {c.ok}</span>}{c.late > 0 && <span className="pill amber">迟到 {c.late}</span>}{c.early > 0 && <span className="pill amber">早退 {c.early}</span>}{c.offsite > 0 && <span className="pill amber">地点不对 {c.offsite}</span>}</div></div>
            <div className="ab-cell"><div className="ab-k">未打卡</div><div className={`ab-v2 ${c.absent ? 'r' : ''}`}>{n(notP)}<small>{unit}</small></div>
              <div className="ab-tags">{c.absent > 0 && <span className="pill red">没来 {c.absent}</span>}{c.leave > 0 && <span className="pill gray">请假 {c.leave}</span>}{c.longleave > 0 && <span className="pill gray">休长假 {c.longleave}</span>}{c.holiday > 0 && <span className="pill gray">放假 {c.holiday}</span>}{!notP && due > 0 && <span className="pill green">都到了</span>}</div></div>
            {admin && <button type="button" className="ab-start linkbtn" onClick={() => setStartOpen(true)}>{data.start ? `${data.start} 开始算` : '从哪天开始算'} ⚙</button>}
          </div>

          <div className="card card-b" style={{ marginTop: 12 }}>
            <div className="row between" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
              <div className="row" style={{ gap: 6 }}><button type="button" className="btn sm" onClick={() => shift(-1)}>‹</button><b style={{ fontSize: 16, minWidth: 96, textAlign: 'center' }}>{`${y}-${pad(mo)}`}</b><button type="button" className="btn sm" onClick={() => shift(1)}>›</button></div>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}><span className="pill green">正常</span><span className="pill amber">迟到 / 早退 / 地点不对</span><span className="pill red">没来</span><Info>每天三个数：绿 = 正常打卡的人数，黄 = 迟到、早退或地点不对的人数，红 = 没来的人数。点某一天，下面出当天每个人的情况。</Info></div>
            </div>
            <div className="attgrid">
              {['周一', '周二', '周三', '周四', '周五', '周六', '周日'].map((w) => <div key={w} className="atthead">{w}</div>)}
              {Array.from({ length: lead }, (_, i) => <div key={'x' + i} />)}
              {mdays.map((d) => { const rs = byDay[d] || []; const k = tally(rs); const h = holOf(d); const warn = k.late + k.early + k.offsite; const any = k.ok + warn + k.absent;
                return (
                  <button type="button" key={d} className={`ab-day ${sel === d ? 'sel' : ''} ${d === td ? 'today' : ''} ${d > td ? 'fut' : ''}`} onClick={() => setDay(d)}>
                    <span className="n">{Number(d.slice(8))}</span>
                    {any > 0 ? <span className="ab-3"><i className="g">{k.ok}</i><i className={warn ? 'a' : 'z'}>{warn}</i><i className={k.absent ? 'r' : 'z'}>{k.absent}</i></span>
                      : h ? <span className="ab-hol">{tr('放假')}</span> : <span className="ab-3 none" />}
                  </button>); })}
            </div>
            {sel && (
              <div style={{ marginTop: 12 }}>
                <div className="pd-h">{`${sel} 当天`}{holOf(sel) && <span className="pill gray" style={{ marginLeft: 8 }}>{tr('放假')} · {tr(holOf(sel).name)}</span>}</div>
                <Grid id="att-day-st" columns={sCols} rows={[...selRows].sort((a, b) => (PUNCHED.includes(a.status) ? 1 : 0) - (PUNCHED.includes(b.status) ? 1 : 0) || (WARN.includes(b.status) ? 1 : 0) - (WARN.includes(a.status) ? 1 : 0))} empty={sel > td ? '这一天还没到' : '这一天没有该上班的人'} />
                {dayGrid}
              </div>)}
          </div>

          <div className="card" style={{ marginTop: 12 }}>
            <div className="card-h"><h2>每个人</h2><span className="small muted">{one ? P.from : `${P.from} → ${P.to}`}</span></div>
            <Grid id="att-people" columns={eCols} rows={people} onRowClick={(e) => setOpen(e)} empty={before ? '还没到开始算的日子' : '这段日子没有记录'} />
          </div>
          {extra}
        </>)}
      {open && <Drawer title={`${open.emp_no ? open.emp_no + ' · ' : ''}${open.short_name}`} onClose={() => setOpen(null)}><AttCalendar employeeId={open.id} month={(sel || P.to).slice(0, 7)} /></Drawer>}
      {hol && <HolidayModal onClose={() => setHol(false)} />}
      {startOpen && <StartModal start={data?.start} onClose={() => setStartOpen(false)} />}
    </>);
}
