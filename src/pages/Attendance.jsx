// 上班打卡 (Frank 10-31): 带定位, 不拍照. 销售看是不是在市场; 办公室 / 仓库员工看是不是在仓库地址.
// 手机打开 → 点「上班打卡 / 下班打卡」→ 浏览器给定位 → 系统找最近的工作地点, 记「在 / 不在」, 第一次上班卡超过上班时间算迟到.
// 中方: 今天谁打了卡、在不在地方; 每月汇总 (出勤天数、迟到、不在地方); 维护工作地点 (仓库 / 办公室 / 各个市场, 可以站在那里点「用我现在的位置」).
import ScopeChip from '../components/ScopeChip.jsx';
import { hasAny } from '../lib/domain.js';
import { baseOf } from '../lib/optRegistry.js';
import { readIntent, useIntent } from '../components/MobileSheet.jsx';
import React, { useState, useEffect } from 'react';
import { t as tr } from '../lib/i18n.js';
import AttCalendar from '../components/AttCalendar.jsx';
import { q, call, myUid } from '../db/client.js';
import * as Q from '../db/queries.js';
import { useApp, useData, Pill, Modal, DatePicker, MonthPicker, Drawer, MoneyIn, Choice, PhotoInput, FRow, ConfirmBtn, RangePicker, Info, useKeep, clearKeep } from '../components/ui.jsx';
import { OptNote, OptChoice } from '../components/Opts.jsx';
import { parseCoord } from '../lib/coords.js';
import { RuleGear } from '../components/Rules.jsx';
import { staffOptions, optLabel } from '../lib/staffOptions.js';
import { EmpLink } from '../components/Archives.jsx';
import Grid from '../components/Grid.jsx';
import { todoFor, todoLevel } from './Todo.jsx';
import { dt, today, friendlyError } from '../lib/format.js';
import { MetricStrip } from '../components/Metric.jsx';
import { LongLeavePanel, LongLeaveModal } from '../components/LongLeave.jsx';
import { periodRange } from '../lib/format.js';

const mapUrl = (lat, lng) => `https://www.google.com/maps?q=${Number(lat).toFixed(6)},${Number(lng).toFixed(6)}`;
const MapLink = ({ lat, lng }) => (lat == null ? null : <a href={mapUrl(lat, lng)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title="在地图上看">地图 ↗</a>);
// 654（12-31 Frank）：打卡的位置离开仓库 / 办公室的范围（默认 100 米）→ 这条记录自动带一个谷歌地图的地址，证明他当时在哪；在范围里的不用
const distM = (la1, lo1, la2, lo2) => { const R = 6371000, k = Math.PI / 180; const x = Math.sin((la2 - la1) * k / 2) ** 2 + Math.cos(la1 * k) * Math.cos(la2 * k) * Math.sin((lo2 - lo1) * k / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };
const awayFromBase = (a, sites) => { if (a.lat == null) return false; const ws = (sites || []).filter((w) => w.active !== false && w.kind !== 'market'); return ws.every((w) => distM(Number(a.lat), Number(a.lng), Number(w.lat), Number(w.lng)) > Number(w.radius_m || 100)); };
const AwayLink = ({ a, sites }) => (awayFromBase(a, sites) ? <a className="pill amber" href={mapUrl(a.lat, a.lng)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>📍 Google Maps ↗</a> : null);

const KIND = { warehouse: '仓库', office: '办公室', market: '市场' };
const hm = (v) => (v ? new Date(v).toTimeString().slice(0, 5) : '');
// 这个月到今天 (或月底) 为止的工作日数: 周一到周六
const workdaysSoFar = (month) => { const [y, m] = month.split('-').map(Number); const last = new Date(y, m, 0); const until = new Date() < last ? new Date() : last; let n = 0; for (let d = new Date(y, m - 1, 1); d <= until; d.setDate(d.getDate() + 1)) if (d.getDay() !== 0) n += 1; return n; };

function locate() {
  return new Promise((res, rej) => {
    if (!navigator.geolocation) { rej(new Error('这个浏览器不支持定位')); return; }
    navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
      (e) => rej(Object.assign(new Error(e.code === 1 ? '没允许定位' : '拿不到定位，到窗边或室外再试'), { denied: e.code === 1 })), { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  });
}

export default function Attendance() {
  const { org, role, toast, refresh, go } = useApp();
  const [tab, setTab] = useState('me');
  const [day, setDay] = useState(today());
  const [month, setMonth] = useState(today().slice(0, 7));
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState(null);
  const [site, setSite] = useState(null);
  const [early, setEarly] = useState(null);   // 450: 提前下班 → 弹窗写原因
  const [leave, setLeave] = useState(() => readIntent('leave'));
  useIntent(['leave'], () => setLeave(true));   // 501 / 610: 请假 / 报备（一个按钮）
  const [stats, setStats] = useState(null);   // 609：日历算出来的本月异常（没申诉的）
  // 654：定位权限是必须的。一进打卡页先问浏览器：已经被拒 → 直接教他怎么开；还没问过 → 提前说一声「要点允许」
  const [perm, setPerm] = useState(null);
  useEffect(() => { let p0; const on = () => { setPerm(p0.state); if (p0.state === 'denied') setFail('denied'); else setFail((f) => (f === 'denied' ? null : f)); };
    navigator.permissions?.query({ name: 'geolocation' }).then((p) => { p0 = p; on(); p.onchange = on; }).catch(() => {});
    return () => { if (p0) p0.onchange = null; }; }, []);
  const onStats = (x) => setStats((p) => (p && p.todo === x.todo && p.first === x.first && p.month === x.month ? p : x));
  const admin = role === 'admin';
  // 608 (Frank 12-12)：今天 / 月汇总 / 按员工看 / 申诉 只给主管级以上；主管只看手下（app.sees_emp）；执行层只有「我打卡」
  const sup = hasAny(role, ['admin', 'country_manager', 'manager', 'sales_manager', 'recycle_manager']);
  const { data } = useData(async () => {
    const since = new Date(); since.setMonth(since.getMonth() - 2);
    const [myLv, dayLv, myRep] = await Promise.all([
      q(`select l.* from app.leaves l where l.org_id = $1 and l.user_id = $2 and l.day >= date_trunc('month', current_date)::date order by l.day`, [org, myUid(role)]),
      sup ? q(`select l.*, coalesce(e.short_name, e.full_name) as short_name from app.leaves l join app.employees e on e.id = l.employee_id where l.org_id = $1 and l.day = $2::date order by e.short_name`, [org, day]) : [],
      q(`select r.day from app.late_reports r where r.org_id = $1 and r.user_id = $2 and r.day = (now() at time zone 'Africa/Abidjan')::date`, [org, myUid(role)])]);
    const [mine, sites, dayRows0, monthRows0, [st], myAp, allAp0, visRows, roam, sopt] = await Promise.all([q(Q.attendanceMine, [org, myUid(role)]), q(Q.workSites, [org]),
      sup ? q(Q.attendanceDay, [org, day]) : [], sup ? q(Q.attendanceMonth, [org, month]) : [], q(Q.attendanceSettings, [org]),
      q(Q.myAppeals, [org, myUid(role)]), sup ? q(Q.appeals, [org, since.toISOString().slice(0, 10)]) : [],
      sup && !admin ? q(`select id from app.employees where org_id = $1 and app.sees_emp($1, id)`, [org]).catch(() => null) : null,
      q(`select value from app.org_settings where org_id = $1 and key = 'att_roaming'`, [org]).catch(() => []),
      admin ? q(`select value from app.org_settings where org_id = $1 and key = 'staff_options'`, [org]).catch(() => []) : []]);
    const vis = visRows ? new Set(visRows.map((r) => r.id)) : null;   // 主管：只看手下 + 自己
    const dayRows = vis ? dayRows0.filter((a) => vis.has(a.employee_id)) : dayRows0;
    const monthRows = vis ? monthRows0.filter((e) => vis.has(e.employee_id || e.id)) : monthRows0;
    const allAp = vis ? allAp0.filter((a) => vis.has(a.employee_id)) : allAp0;
    const [{ ps }] = await call(role, `select app.punch_state($1) as ps`, [org]);
    // 448: 下班打卡时提示还有几件待办没做完 (紧急 + 进行中, 按这个岗位算)
    const left = ps?.next === 'out' ? (await q(Q.orders, [org, '2000-01-01', '2999-12-31'])).filter((d) => todoFor(role, d) && todoLevel(d) !== 'green').length : 0;
    return { mine, sites, dayRows, monthRows, st, myAp, allAp, ps, left, myLv, dayLv, reported: myRep.length > 0, roam: roam[0]?.value || [], positions: staffOptions(sopt[0]?.value).positions || [] };
  }, [org, role, day, month, sup]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return <div className="empty">加载中…</div>;
  // 450: 只有一个按键. 这一下是上班还是下班, 后台按今天的状态定 (app.punch), 不按钟点.
  const ps = data.ps || { next: 'in' };
  const punch = async (pos, note) => {
    if (ps.next === 'out' && (ps.early || data.left > 0) && note == null) { setEarly({ pos: pos || null, note: '' }); return; }
    setBusy(true); setFail(null);
    try {
      const p = pos || await locate();
      const [{ r }] = await call(role, `select app.punch($1,$2,$3,$4,$5) as r`, [org, p.lat, p.lng, p.acc, note || null]);
      const nm = tr(r.kind === 'in' ? '打卡' : '下班打卡'); const tail = `${r.late ? ` · ${tr('迟到')}` : ''}${r.early ? ` · ${tr('早退')}` : ''}`;
      toast(r.new_site ? `${nm} ✓ · ${tr('新地点（第一次来，等中方起名）')}${tail}` : r.ok ? `${nm} ✓ · ${r.site}（${r.distance} m）${tail}` : `${nm} ✓ · ${tr('不在规定地点')}（${r.site || tr('没设地点')} ${r.distance ?? ''} m）`, r.ok ? undefined : 'err');
      if (r.kind === 'out') await call(role, `select app.punch_left($1,$2)`, [org, data.left || 0]).catch(() => {});
      if (r.kind === 'out') setTimeout(() => window.dispatchEvent(new Event('la9s:punched')), 1800);   // 0106: 下班卡 → 锁系统 (先让人看到「下班打卡成功」)
      setEarly(null); refresh();
    } catch (e) { setFail(e.denied ? 'denied' : e.message); if (!e.denied) toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  const todayMine = data.mine.filter((a) => dt(a.at).slice(0, 10) === today());
  const dCols = [
    { key: 'short_name', label: '员工', w: 100, render: (a) => <b><EmpLink id={a.employee_id} name={a.short_name || '—'} /></b> }, { key: 'department', label: '部门', w: 80 },
    { key: 'kind', label: '', w: 60, value: (a) => (a.kind === 'in' ? '上班' : '下班') },
    { key: 'at', label: '时间', w: 80, render: (a) => hm(a.at) },
    { key: 'site_name', label: '地点', w: 170, value: (a) => `${a.site_name || '—'}${a.distance_m != null ? ` · ${a.distance_m} 米` : ''}`,
      render: (a) => <span className="row" style={{ gap: 4 }}>{a.site_name || '—'}{a.site_named === false && <Pill tone="amber">待起名</Pill>}{a.distance_m > 0 && <span className="muted small">{a.distance_m} 米</span>}</span> },
    { key: 'ok', label: '在不在', w: 90, value: (a) => (a.ok ? '在' : '不在'), render: (a) => (a.ok ? <Pill tone="green">在</Pill> : <Pill tone="red">不在</Pill>) },
    { key: 'late', label: '迟到 / 早退', w: 100, value: (a) => (a.late ? '迟到' : a.early ? '早退' : ''), render: (a) => (a.late ? <Pill tone="amber">迟到</Pill> : a.early ? <Pill tone="red">早退</Pill> : null) },
    { key: 'early_note', label: '早退原因', w: 160 },
    { key: 'todo_left', label: '待办没做完', w: 100, type: 'number', render: (a) => (Number(a.todo_left) > 0 ? <Pill tone="red">{a.todo_left} 件</Pill> : null) },
    { key: 'emp_city', label: '负责城市', w: 90 },
    { key: 'usual_dist', label: '离常去点', w: 100, value: (a) => (a.usual_dist == null ? '' : `${a.usual_dist} 米`), render: (a) => (a.usual_dist == null ? <span className="muted small">—</span> : a.usual_dist > 2000 ? <Pill tone="amber">{(a.usual_dist / 1000).toFixed(1)} 公里</Pill> : `${a.usual_dist} 米`) },
    { key: 'acc', label: '定位精度', w: 90, value: (a) => (a.accuracy_m ? `±${Math.round(a.accuracy_m)} 米` : '') },
  ];
  dCols.splice(5, 0, { key: 'map', label: '打卡位置', w: 150, value: (a) => (awayFromBase(a, data.sites) ? mapUrl(a.lat, a.lng) : ''), render: (a) => <AwayLink a={a} sites={data.sites} /> });
  const apCols = [
    { key: 'day', label: '日期', w: 100, value: (a) => String(a.day).slice(0, 10) },
    ...(admin ? [{ key: 'short_name', label: '员工', w: 110, render: (a) => <b><EmpLink id={a.employee_id} name={a.short_name} /></b> }] : []),
    { key: 'reason', label: '理由', w: 300 },
    { key: 'status', label: '状态', w: 100, value: (a) => ({ pending: '待处理', approved: '已批准', rejected: '不通过' })[a.status], render: (a) => <Pill tone={{ pending: 'amber', approved: 'green', rejected: 'red' }[a.status]}>{{ pending: '待处理', approved: '已批准', rejected: '不通过' }[a.status]}</Pill> },
    { key: 'decision_note', label: '中方说明', w: 200 },
    ...(admin ? [{ key: 'act', label: '', w: 170, render: (a) => a.status === 'pending' && <span className="row" style={{ gap: 4 }}>
      <button type="button" className="btn sm primary" onClick={(e) => { e.stopPropagation(); decide(a.id, true); }}>批准</button>
      <button type="button" className="btn sm" onClick={(e) => { e.stopPropagation(); decide(a.id, false); }}>不通过</button></span> }] : []),
  ];
  const decide = async (id, ok) => { try { await call(role, `select app.decide_appeal($1,$2)`, [id, ok]); toast(ok ? '已批准，那天算出勤' : '已记为不通过'); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  const mCols = [
    { key: 'short_name', label: '员工', w: 100, render: (e) => <b><EmpLink id={e.employee_id || e.id} name={e.short_name} /></b> }, { key: 'department', label: '部门', w: 80 },
    { key: 'days', label: '出勤天数', w: 110, value: (e) => Number(e.days), render: (e) => { const due = workdaysSoFar(month); const n = Number(e.days); return <span className={`pill ${n >= due ? 'green' : n >= due - 2 ? 'amber' : 'red'}`} title={`到今天应到 ${due} 天`}>{n} / {due}</span>; } }, { key: 'late', label: '迟到次数', w: 90, value: (e) => Number(e.late), render: (e) => (Number(e.late) ? <span className="amber-t2">{e.late}</span> : 0) },
    { key: 'worked', label: '算出勤 天', w: 100, type: 'number', value: (e) => Number(e.worked), render: (e) => <b>{Number(e.worked)}</b> },
    { key: 'leave_days', label: '请假 天', w: 90, type: 'number', value: (e) => Number(e.leave_days), render: (e) => (Number(e.leave_days) ? Number(e.leave_days) : '') },
    { key: 'late_rep', label: '迟到报备 次', w: 110, type: 'number', value: (e) => Number(e.late_rep), render: (e) => (Number(e.late_rep) ? <Pill tone="amber">{e.late_rep}</Pill> : '') },
    { key: 'off_site', label: '不在地点次数', w: 110, value: (e) => Number(e.off_site), render: (e) => (Number(e.off_site) ? <span className="red-t2">{e.off_site}</span> : 0) },
  ];
  const sCols = [
    { key: 'name', label: '地点', w: 200, render: (s) => <span className="row" style={{ gap: 6 }}><b>{s.name}</b>{!s.named && <Pill tone="amber">待起名</Pill>}</span> }, { key: 'kind', label: '类型', w: 80, value: (s) => KIND[s.kind] },
    { key: 'pos', label: '坐标', w: 190, value: (s) => `${Number(s.lat).toFixed(5)}, ${Number(s.lng).toFixed(5)}` }, { key: 'radius_m', label: '范围（米）', w: 90, value: (s) => s.radius_m },
    { key: 'positions', label: '哪些职位在这打卡', w: 220, value: (s) => (s.kind === 'market' ? '不固定（自动归点）' : (s.positions || []).length ? s.positions.map((v) => optLabel(data.positions, v)).join('、') : '所有职位') },
    { key: 'auto', label: '来源', w: 90, value: (s) => (s.auto ? '打卡自动' : '手动') },
    { key: 'active', label: '', w: 70, value: (s) => (s.active ? '启用' : '停用') },
    { key: 'map', label: '', w: 60, render: (s) => <MapLink lat={s.lat} lng={s.lng} /> },
  ];
  const unnamed = data.sites.filter((s) => !s.named);
  return (
    <>
      <div className="pagehead"><div><div className="eyebrow">Pointage</div><h1>打卡 <ScopeChip kind="own" /></h1>
        <div className="sub">{`上班 ${data.st?.start_time?.slice(0, 5) || '08:30'}，晚 ${data.st?.grace_min ?? 10} 分钟以上算迟到`} <Info>用手机打卡，要允许定位，不用拍照。每个工作地点写明哪些职位在那里打卡（「工作地点」页签，中方设）；销售、回收员这类不固定的，在哪打都记下位置，200 米内自动归成同一个点。</Info></div></div></div>
      {admin && <MetricStrip tag="本月" ids={['staff.ok']} from={periodRange('month')[0]} to={periodRange('month')[1]} />}
      {sup && (() => { const pend = data.allAp.filter((a) => a.status === 'pending').length; const tabs = [['me', '我打卡'], ['day', '今天'], ['month', '月汇总'], ['cal', '按员工看日历'], ...(pend || tab === 'appeals' ? [['appeals', <>申诉{pend ? <span className="pill red" style={{ marginLeft: 6 }}>{pend}</span> : null}</>]] : []), ...(admin ? [['sites', <>工作地点{unnamed.length ? <span className="pill amber" style={{ marginLeft: 6 }}>{unnamed.length} 待起名</span> : null}</>]] : [])];
        return <div className="tabs" style={{ padding: 0 }}>{tabs.map(([k, l]) => <button type="button" key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>; })()}
      {tab === 'me' && (
        <div className="portal">
          {/* 609：自己本月有没申诉的异常才出这一块，点了到下面日历那一天 */}
          {stats?.todo > 0 && <button type="button" className="att-alert" style={{ marginBottom: 10 }} onClick={() => document.getElementById('att-mycal')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
            <span>本月 {stats.todo} 次异常（迟到 / 没打卡 / 地点不对），有原因的话点日历上那一天申诉</span><span className="grow" /><span>去申诉 ›</span></button>}
          <div className="card card-b stack" style={{ textAlign: 'center', gap: 14 }}>
            <div style={{ fontSize: 34, fontWeight: 800 }}>{new Date().toTimeString().slice(0, 5)}</div>
            {ps.next !== 'done'
              ? <div><button type="button" className={`btn lg ${ps.next === 'in' ? 'primary' : ''}`} style={{ minWidth: 180, minHeight: 56, fontSize: 18 }} disabled={busy} onClick={() => punch()}>{ps.next === 'in' ? '打卡' : '下班打卡'}</button></div>
              : <div className="muted small">今天的卡打完了</div>}
            <div className="row" style={{ justifyContent: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn" onClick={() => setLeave(true)}>请假 / 报备</button>
              {data.reported && <Pill tone="amber">今天的迟到已报备</Pill>}
              {admin && <RuleGear ids={['att.late_free', 'att.late_deduct']} title="迟到规则" />}
            </div>
            {ps.next === 'out' && ps.early && <div className="small muted">还没到下班时间（{String(ps.end_time || '').slice(0, 5)}）。现在打下班卡要写原因，会记一次早退。</div>}
            {busy && <div className="muted small">正在拿定位…</div>}
            {perm === 'prompt' && !busy && !fail && ps.next !== 'done' && <div className="small muted">第一次打卡，手机会问能不能用你的位置，一定要点「允许」，不然打不了卡。</div>}
            {fail === 'denied' ? <LocHelp onRetry={() => punch(null, early?.note)} /> : fail && <div className="banner warn">{fail}</div>}
            <div className="stack" style={{ gap: 6, textAlign: 'left' }}>
              {todayMine.length === 0 && <div className="muted small" style={{ textAlign: 'center' }}>今天还没打卡</div>}
              {todayMine.map((a) => <div key={a.id} className="row" style={{ gap: 8 }}><b>{a.kind === 'in' ? '打卡' : '下班'}</b><span>{hm(a.at)}</span><span className="muted small">{a.site_name} {a.distance_m != null ? `${a.distance_m} 米` : ''}</span>
                <AwayLink a={a} sites={data.sites} /><span className="grow" />{a.ok ? <Pill tone="green">在地点</Pill> : <Pill tone="red">不在地点</Pill>}{a.late && <Pill tone="amber">迟到</Pill>}{a.early && <Pill tone="red">早退</Pill>}</div>)}
            </div>
          </div>
          {/* 611：我的月历 —— 绿正常 / 黄迟到 / 红缺卡 / 灰请假；点某天看明细、直接申诉，申诉中 / 已认 / 没认标在那一天上 */}
          <div className="card card-b" style={{ marginTop: 12 }} id="att-mycal"><div className="pd-h">我的打卡日历</div><AttCalendar compact onStats={onStats} /></div>
          <MyLeaves rows={data.myLv} />
          <LongLeavePanel mine={!admin} />
        </div>)}
      {tab === 'cal' && <EmpCalList />}
      {tab === 'day' && data.dayLv.length > 0 && <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 8 }}><span className="small muted">这天请假：</span>{data.dayLv.map((l) => <span key={l.id} className="pill gray" title={l.reason || ''}>{l.short_name} · {LV_KIND(l)}</span>)}</div>}
      {tab === 'day' && hasAny(role, ['country_manager']) && <OffhoursCard />}
      {tab === 'day' && <div className="card"><Grid id="att-day" table="attendance" columns={dCols} rows={data.dayRows} empty="这一天没人打卡" tools={<DatePicker value={day} onChange={setDay} />} /></div>}
      {tab === 'month' && <div className="card"><Grid id="att-month" columns={mCols} rows={data.monthRows} tools={<MonthPicker value={month} onChange={setMonth} label="月份" />} /></div>}
      {tab === 'appeals' && sup && <div className="card">
        {!admin && <div className="small muted" style={{ padding: '10px 14px' }}>申诉由中方批；这里能看到你手下的人提了什么。</div>}
        <Grid id="att-appeals" columns={apCols} rows={data.allAp} empty="最近两个月没有申诉" /></div>}
      {tab === 'sites' && admin && <RoamCard roam={data.roam} positions={data.positions} />}
      {tab === 'sites' && admin && <div className="card">
        {unnamed.length > 0 && <div className="banner info small" style={{ margin: 10 }}>有 {unnamed.length} 个销售打卡自动记下的新地点等你起名。起一次名，以后落在 {data.st?.cluster_m ?? 200} 米内的打卡都自动叫这个名字。</div>}
        <Grid id="att-sites2" table="sites" columns={sCols} rows={data.sites} onRowClick={(s) => setSite(s)} empty="还没设工作地点"
        tools={<>{admin && <button type="button" className="btn sm primary" onClick={() => setSite({})}>＋ 新地点</button>}{admin && <button type="button" className="btn sm" onClick={() => setSite('rules')}>打卡规则</button>}</>} /></div>}
      {site && site !== 'rules' && (admin ? <SiteModal s={site} positions={data.positions} onClose={() => setSite(null)} /> : <NameModal s={site} onClose={() => setSite(null)} />)}
      {leave && <LeaveModal onClose={() => setLeave(false)} reported={data.reported} />}
      {early && <Modal title={ps.early ? '提前下班' : '下班打卡'} risk="yellow" onClose={() => setEarly(null)} footer={<><button type="button" className="btn" onClick={() => setEarly(null)}>先不打</button>{data.left > 0 && <button type="button" className="btn" onClick={() => { setEarly(null); go('todo'); }}>去待办</button>}<button type="button" className="btn primary" disabled={busy || (ps.early && !early.note.trim())} onClick={() => punch(early.pos, early.note.trim())}>确认下班打卡</button></>}>
        {data.left > 0 && <div className="banner warn">还有 <b>{data.left}</b> 件待办没做完（紧急 + 进行中）。今天的事今天做完；现在下班，没做完的明天会升成紧急，中方看得到。</div>}
        {ps.early && <><div className="hint">还没到下班时间（{String(ps.end_time || '').slice(0, 5)}）。可以打，但要写原因，这一天会记「早退」，算一次异常。</div>
          <div className="field"><label>原因</label><input className="in" autoFocus value={early.note} onChange={(e) => setEarly({ ...early, note: e.target.value })} placeholder="例：去医院 / 送货到客户那里直接回家" /></div></>}
      </Modal>}
      {site === 'rules' && <RulesModal st={data.st} onClose={() => setSite(null)} />}
    </>
  );
}

// 501 (Frank 11-23): 请假 —— 全天 / 半天 / 按小时, 自己填不用批; 请的那部分不算出勤
const LV_KIND = (l) => ({ full: '全天', am: '上午', pm: '下午' })[l.kind] || `${String(l.from_time || '').slice(0, 5)}–${String(l.to_time || '').slice(0, 5)}（${Number(l.hours)} 小时）`;
// 610 (Frank 12-12)：请假 + 迟到报备合成一个「请假 / 报备」。类型 ⚙ 可加减：
//   请假 = 一段日期 + 全天 / 上午 / 下午（或几个小时），不用批；迟到（今天的）= 报备，前几次不扣；
//   早退 / 忘打卡 / 迟到（以前的）/ 自己加的类型 = 申诉某一天，等中方批。超过 3 天提示走长假申请。
const REPORT_KINDS = [['leave', '请假'], ['late', '迟到'], ['early', '早退'], ['forgot', '忘打卡']];
function LeaveModal({ onClose, reported }) {
  const { org, role, toast, refresh } = useApp();
  const [type, setType] = useKeep('leave', 'type', 'leave');
  const [f, setF] = useKeep('leave', 'f', { kind: 'full', from: today(), to: today(), from_time: '10:00', to_time: '12:00', reason: '' });
  const [rp, setRp] = useKeep('leave', 'rp', { day: today(), time: '', reason: '' });
  const [proof, setProof] = useState(null);
  const [longOpen, setLongOpen] = useState(false);
  const span = f.kind === 'am' || f.kind === 'pm' ? 'half' : f.kind;
  const hrs = f.kind === 'hours' ? (new Date(`2000-01-01T${f.to_time}`) - new Date(`2000-01-01T${f.from_time}`)) / 36e5 : 0;
  const days = f.kind === 'full' && f.from && f.to ? Math.round((new Date(f.to) - new Date(f.from)) / 864e5) + 1 : 0;
  const isLeave = type === 'leave';
  const lateToday = type === 'late' && rp.day === today();
  const ok = isLeave ? f.from && (f.kind === 'full' ? f.to >= f.from : f.kind === 'hours' ? hrs > 0 : true) && f.reason.trim() : rp.day && rp.day <= today() && rp.reason.trim() && !(lateToday && reported);
  const label = (REPORT_KINDS.find((k) => k[0] === type) || [type, type])[1];
  const go = async () => {
    try {
      if (isLeave) { const body = f.kind === 'full' ? f : { ...f, to: f.from }; const [{ n }] = await call(role, `select app.take_leave($1,$2) as n`, [org, JSON.stringify(body)]); toast(`已登记请假 ${n} 天`); }
      else if (lateToday) { await call(role, `select app.report_late($1,$2,$3)`, [org, `${rp.time ? '大概 ' + rp.time + ' 到 · ' : ''}${rp.reason}`, proof]); toast('已报备今天的迟到'); }
      else { await call(role, `select app.appeal_attendance($1,$2,$3)`, [org, rp.day, `【${label}】${rp.time ? '大概 ' + rp.time + ' · ' : ''}${rp.reason}`]); toast('已提交，等中方处理'); }
      clearKeep('leave'); refresh(); onClose();
    } catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (<>
    <Modal title="请假 / 报备" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!ok} onClick={go}>{isLeave ? `登记${days > 0 ? ` ${days} 天` : f.kind === 'hours' && hrs > 0 ? ` ${hrs} 小时` : span === 'half' ? ' 半天' : ''}` : lateToday ? '报备' : '提交申诉'}</button></>}>
      <div className="stack">
        <FRow label="什么事" req><OptChoice optKey="att.report_kind" title="请假 / 报备的类型" value={type} onChange={setType} options={REPORT_KINDS} /></FRow>
        {isLeave ? <>
          <FRow label="请多久" req><Choice value={span} onChange={(v) => setF({ ...f, kind: v === 'half' ? (f.kind === 'pm' ? 'pm' : 'am') : v, to: v === 'full' ? f.to : f.from })} options={[['full', '一天或几天'], ['half', '半天'], ['hours', '几个小时']]} /></FRow>
          {f.kind === 'full'
            ? <FRow label="哪几天" req><span className="row" style={{ gap: 8, flexWrap: 'wrap' }}><RangePicker value={[f.from, f.to]} onChange={([a, b]) => setF({ ...f, from: a, to: b })} />{days > 0 && <b>{days} 天</b>}<Info>点开日历，点第一天再点最后一天；只请一天就同一天点两下。</Info></span></FRow>
            : <FRow label="哪天" req><DatePicker value={f.from} onChange={(v) => setF({ ...f, from: v, to: v })} /></FRow>}
          {days > 3 && <div className="banner warn small">请 {days} 天比较长：产假、长病假这种要中方批（带不带薪由中方定），请用<button type="button" className="linkbtn" onClick={() => setLongOpen(true)}>长假申请 ›</button>；只是几天事假照这里登记就行。</div>}
          {span === 'half' && <FRow label="上午还是下午" req><Choice value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={[['am', '上午'], ['pm', '下午']]} /></FRow>}
          {f.kind === 'hours' && <FRow label="几点到几点" req><span className="row" style={{ gap: 6 }}><input type="time" className="in" value={f.from_time} onChange={(e) => setF({ ...f, from_time: e.target.value })} /><span>到</span><input type="time" className="in" value={f.to_time} onChange={(e) => setF({ ...f, to_time: e.target.value })} />{hrs > 0 && <b>{hrs} 小时</b>}</span></FRow>}
          <FRow label={<>原因 <Info>不用审批，登记了就生效。请假的那部分不算出勤（全天不算、半天算半天、按小时折算），当天没打卡不算异常。</Info></>} req><OptNote optKey="att.leave_reason" title="请假原因" options={['生病', '家里有事', '办事', '其他']} value={f.reason} onChange={(v) => setF({ ...f, reason: v })} placeholder="写一句" /></FRow>
        </> : <>
          <FRow label="哪天" req><DatePicker value={rp.day} onChange={(v) => setRp({ ...rp, day: v })} /></FRow>
          {['late', 'early'].includes(type) && <FRow label={type === 'late' ? '大概几点到' : '大概几点走'}><input type="time" className="in" value={rp.time} onChange={(e) => setRp({ ...rp, time: e.target.value })} style={{ maxWidth: 140 }} /></FRow>}
          <FRow label="原因" req><OptNote optKey={type === 'late' ? 'att.late_reason' : 'att.appeal_reason'} title="原因" options={type === 'late' ? ['堵车', '下雨', '车坏了', '家里有事', '其他'] : ['去客户那里送货', '手机没电', '忘了', '其他']} value={rp.reason} onChange={(v) => setRp({ ...rp, reason: v })} placeholder="写一句" /></FRow>
          {lateToday && <FRow label="截图（可以不传）"><PhotoInput value={proof} onChange={setProof} label="拍照 / 截图" /></FRow>}
          <div className="hint">{lateToday ? (reported ? '今天的迟到已经报备过了。' : '今天的迟到报备不用批：报备过的迟到每个月前几次不扣，没报备的扣当天。') : '这个要中方批：批了那天算出勤，日历上那天会标「已认」；没批标「没认」。'}</div>
        </>}
      </div>
    </Modal>
    {longOpen && <LongLeaveModal onClose={() => { setLongOpen(false); onClose(); }} />}
  </>);
}
// 611：我请的假 —— 连着的几天合成一条，「撤掉」紧挨着（只撤今天以后的那几天）
function MyLeaves({ rows }) {
  const { role, toast, refresh } = useApp();
  if (!rows?.length) return null;
  const groups = [];
  for (const l of [...rows].sort((a, b) => String(a.day).localeCompare(String(b.day)))) {
    const d = String(l.day).slice(0, 10); const g = groups[groups.length - 1];
    const prev = g && new Date(g.to + 'T12:00:00'); if (prev) prev.setDate(prev.getDate() + 1);
    const nextDay = prev && prev.toISOString().slice(0, 10);
    const gap = g && nextDay !== d && !(new Date(nextDay + 'T12:00:00').getDay() === 0 && (() => { const x = new Date(nextDay + 'T12:00:00'); x.setDate(x.getDate() + 1); return x.toISOString().slice(0, 10) === d; })());
    if (g && !gap && g.kind === LV_KIND(l) && (g.reason || '') === (l.reason || '')) { g.to = d; g.ids.push(l); }
    else groups.push({ from: d, to: d, kind: LV_KIND(l), reason: l.reason || '', ids: [l] });
  }
  const cancel = async (g) => { try { for (const l of g.ids.filter((x) => String(x.day).slice(0, 10) >= today())) await call(role, `select app.cancel_leave($1)`, [l.id]); toast('已撤掉'); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <div className="card card-b" style={{ marginTop: 12 }}><div className="pd-h">我这个月的请假</div>
      <div className="stack" style={{ gap: 6 }}>{groups.map((g) => { const left = g.ids.filter((x) => String(x.day).slice(0, 10) >= today()).length; return (
        <div key={g.from} className="row" style={{ gap: 8, flexWrap: 'wrap' }}><b>{g.from.slice(5)}{g.to !== g.from ? ` → ${g.to.slice(5)}` : ''}</b><span className="muted small">{g.ids.length} 天</span><Pill tone="gray">{g.kind}</Pill><span className="muted small">{g.reason}</span>
          {left > 0 && <ConfirmBtn className="btn sm ghost" title="撤掉这段请假？" body={`今天以后的 ${left} 天撤掉，那几天照常要打卡；已经过去的不动。`} okText="确认撤掉" onOk={() => cancel(g)}>撤掉</ConfirmBtn>}</div>); })}</div></div>);
}
// 11-26 Frank：定位没开怎么办 —— 网页没法直接跳到手机设置（苹果 / 安卓都不让），只能按他的手机一步一步告诉他，改完点「再试一次」
function LocHelp({ onRetry }) {
  const ua = navigator.userAgent || ''; const ios = /iPhone|iPad|iPod/i.test(ua); const android = /Android/i.test(ua);
  const chrome = /CriOS|Chrome/i.test(ua) && !/Edg/i.test(ua); let framed = false; try { framed = window.self !== window.top; } catch { framed = true; }
  const steps = framed ? ['现在是在 Claude 里打开的系统，手机不让嵌在里面的网页拿定位，不是你设置错了。', '正式上线后用网址（la9s.com）在浏览器里打开，或者加到主屏幕，第一次点打卡时手机会弹「允许定位」，点「允许」就行，以后不用再管。']
    : ios && chrome ? ['打开手机「设置」→ 往下找到「Chrome」→「位置」→ 选「使用 App 期间」。', '「设置」→「隐私与安全性」→「定位服务」要是开着的。', '回到这里点下面「再试一次」。']
    : ios ? ['打开手机「设置」→「隐私与安全性」→「定位服务」→ 打开；往下找到「Safari 浏览器网站」→ 选「使用 App 期间」。', '回到 Safari，点地址栏左边「大小」→「网站设置」→「位置」→ 选「允许」。', '回到这里点下面「再试一次」。']
    : android ? ['点浏览器地址栏左边的小锁 🔒 →「权限」→「位置」→ 选「允许」。', '手机顶部往下拉，把「位置 / 定位」打开。', '回到这里点下面「再试一次」。']
    : ['点浏览器地址栏左边的小锁 →「位置」→ 选「允许」，电脑系统设置里也要允许浏览器用位置。', '点下面「再试一次」。'];
  return (
    <div className="banner warn" style={{ textAlign: 'left' }}>
      <b>拿不到你的位置，打不了卡</b>
      <ol style={{ margin: '6px 0 8px', paddingLeft: 20 }}>{steps.map((x, i) => <li key={i} style={{ marginBottom: 4 }}>{x}</li>)}</ol>
      {!framed && <button type="button" className="btn primary" onClick={onRetry}>再试一次</button>}
    </div>);
}
// 612 (Frank 12-12)：工作地点 = 名称 / 坐标（谷歌地图链接、十进制、度分秒、「用我现在的位置」都行）/ 范围 / 哪些职位在这打卡。只中方改，进变更记录。
function SiteModal({ s, positions, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const [f, setF] = useState({ name: s.name || '', kind: s.kind || 'warehouse', coord: s.lat != null ? `${s.lat}, ${s.lng}` : '', radius: String(s.radius_m || 100), active: s.active !== false, positions: s.positions || [] });
  const pc = parseCoord(f.coord);
  const here = async () => { try { const p = await locate(); setF((x) => ({ ...x, coord: `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}` })); toast(`已取当前位置（±${Math.round(p.acc)} 米）`); } catch (e) { toast(e.message, 'err'); } };
  const r = Number(f.radius);
  const ok = f.name.trim() && pc && r >= 20 && r <= 5000;
  const go = async () => { try {
    await call(role, `select app.upsert_site2($1,$2,$3)`, [org, s.id || null, JSON.stringify({ name: f.name, kind: f.kind, lat: pc.lat, lng: pc.lng, radius: r, active: f.active, positions: f.kind === 'market' ? [] : f.positions })]);
    toast('已保存'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  const togglePos = (v) => setF({ ...f, positions: f.positions.includes(v) ? f.positions.filter((x) => x !== v) : [...f.positions, v] });
  return (
    <Modal title={s.id ? `地点 · ${s.name}` : '新工作地点'} onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!ok} onClick={go}>保存</button></>}>
      <div className="stack">
        {s.named === false && <div className="banner info small">这是销售打卡自动记下的地点，改个名字保存就行；坐标是第一次打卡的位置。</div>}
        <FRow label="名字" req><input className="in" autoFocus={s.named === false} value={f.name} placeholder="例：LA 仓 / Adjamé Roxy 市场" onChange={(e) => setF({ ...f, name: e.target.value })} /></FRow>
        <FRow label="类型"><Choice value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={Object.entries(KIND)} /></FRow>
        <FRow label={<>坐标 <Info>在谷歌地图上找到地方 → 右键点一下 → 点最上面那串数字就复制了，粘到这里。整条谷歌地图链接、「5°23'17.0"N 4°00'09.3"W」这种也认。人站在那里时点「用我现在的位置」最准。</Info></>} req>
          <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}><input className="in" style={{ flex: '1 1 220px' }} placeholder="粘谷歌地图链接或坐标" value={f.coord} onChange={(e) => setF({ ...f, coord: e.target.value })} />
            <button type="button" className="btn sm" onClick={here}>⌖ 用我现在的位置</button></span>
          {f.coord && <div className="small" style={{ marginTop: 4 }}>{pc ? <>认出来：{pc.lat}, {pc.lng} · <MapLink lat={pc.lat} lng={pc.lng} /></> : <span className="red-t2">认不出来，换个写法（例：5.388056, -4.002583）</span>}</div>}</FRow>
        <FRow label="范围（米）" req><span className="row" style={{ gap: 6, flexWrap: 'wrap' }}><MoneyIn className="in" inputMode="numeric" style={{ width: 100 }} value={f.radius} onChange={(e) => setF({ ...f, radius: e.target.value.replace(/\D/g, '') })} />
          <span className="chips">{['100', '150', '300', '500'].map((x) => <button type="button" key={x} className={`chip ${f.radius === x ? 'on' : ''}`} onClick={() => setF({ ...f, radius: x })}>{x}</button>)}</span></span></FRow>
        {f.kind !== 'market' && <FRow label={<>打卡职位 <Info>按员工档案里的「职位」。一个都不选 = 所有固定职位都能在这里打。销售、回收员这类「不固定」的职位在上面那块设，不用选在这里。</Info></>}>
          <div className="chips">{positions.map((p) => <button type="button" key={p.v} className={`chip ${f.positions.includes(p.v) ? 'on' : ''}`} onClick={() => togglePos(p.v)}>{p.l}</button>)}</div></FRow>}
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />启用</label>
      </div>
    </Modal>
  );
}
// 612：哪些职位「不固定」（在哪打卡都记下位置，200 米内自动归成同一个点）
function RoamCard({ roam, positions }) {
  const { org, role, toast, refresh } = useApp();
  const [v, setV] = useState(null); const cur = v || roam || [];
  const save = async () => { try { await call(role, `select app.set_att_roaming($1,$2)`, [org, JSON.stringify(cur)]); toast('已保存'); setV(null); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <div className="card card-b" style={{ marginBottom: 10 }}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><b>不固定地点的职位</b><Info>这些职位（销售、回收员这类）在哪打卡都算，位置记下来；200 米内的打卡自动归成同一个点，第一次出现的点等你起名。别的职位只认下面表里给他职位设的地点。</Info>
        <span className="chips">{positions.map((p) => <button type="button" key={p.v} className={`chip ${cur.includes(p.v) ? 'on' : ''}`} onClick={() => setV(cur.includes(p.v) ? cur.filter((x) => x !== p.v) : [...cur, p.v])}>{p.l}</button>)}</span>
        {v && <button type="button" className="btn sm primary" onClick={save}>保存</button>}</div>
    </div>);
}

function RulesModal({ st, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const [f, setF] = useState({ start_time: st?.start_time?.slice(0, 5) || '08:30', end_time: st?.end_time?.slice(0, 5) || '18:00', grace_min: String(st?.grace_min ?? 10), late_absent_min: String(st?.late_absent_min ?? 120), cluster_m: String(st?.cluster_m ?? 200) });
  const num = (k) => (e) => setF({ ...f, [k]: e.target.value.replace(/\D/g, '') });
  const go = async () => { try { await call(role, `select app.set_attendance_rules($1,$2)`, [org, JSON.stringify(f)]); toast('已保存'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title="打卡规则（随时可调，立即生效）" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" onClick={go}>保存</button></>}>
      <div className="grid2">
        <div className="field"><label>上班</label><input type="time" className="in" value={f.start_time} onChange={(e) => setF({ ...f, start_time: e.target.value })} /></div>
        <div className="field"><label>下班</label><input type="time" className="in" value={f.end_time} onChange={(e) => setF({ ...f, end_time: e.target.value })} /></div>
        <div className="field"><label>晚几分钟内不算迟到</label><MoneyIn className="in" inputMode="numeric" value={f.grace_min} onChange={num('grace_min')} /></div>
        <div className="field"><label>迟到超过几分钟按旷工（当天不算出勤）</label><MoneyIn className="in" inputMode="numeric" value={f.late_absent_min} onChange={num('late_absent_min')} /></div>
        <div className="field"><label>市场打卡多少米内算同一个地点</label><MoneyIn className="in" inputMode="numeric" value={f.cluster_m} onChange={num('cluster_m')} /></div>
      </div>
      <div className="hint hi">工资的实到工作日 = 当月有上班打卡的天（迟到超过上面分钟数的那天不算）+ 批准的申诉天。</div>
    </Modal>
  );
}

// 主管 / 销售主管只能起名, 不能改坐标
function NameModal({ s, onClose }) {
  const { role, toast, refresh } = useApp();
  const [name, setName] = useState(s.named ? s.name : '');
  const go = async () => { try { await call(role, `select app.name_site($1,$2)`, [s.id, name]); toast('已起名'); refresh(); onClose(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title="给地点起名" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={!name.trim()} onClick={go}>保存</button></>}>
      <div className="stack"><div className="field req"><label>名字</label><input className="in" autoFocus value={name} placeholder="例：Adjamé Roxy 市场" onChange={(e) => setName(e.target.value)} /></div>
        <div className="small muted">坐标 {Number(s.lat).toFixed(5)}, {Number(s.lng).toFixed(5)} · <MapLink lat={s.lat} lng={s.lng} /></div></div>
    </Modal>
  );
}

// 246 (Frank 11-12): 「按员工看日历」不一上来铺所有人 —— 先出一张可筛选的员工清单 (工号 / 全名 / 简称 / 部门 / 职位), 点谁看谁的月历
function EmpCalList() {
  const { org } = useApp();
  const [open, setOpen] = useState(null);
  const { data } = useData(async () => {
    const [emps, opt] = await Promise.all([
      q(`select id, emp_no, full_name, short_name, department, position from app.employees where org_id = $1 and active order by emp_no nulls last, short_name`, [org]),
      q(`select value from app.org_settings where org_id = $1 and key = 'staff_options'`, [org])]);
    return { emps, opts: staffOptions(opt[0]?.value) };
  }, [org]);
  if (!data) return <div className="empty">加载中…</div>;
  return (
    <div className="card">
      <div className="card-h"><h2>按员工看日历</h2><span className="small muted">用表头的漏斗筛部门 / 职位，点行号旁的 ↗ 或名字看这个人的月历</span></div>
      <Grid id="att-emps" rows={data.emps} empty="没有在职员工" onRowClick={(e) => setOpen(e)} columns={[
        { key: 'emp_no', label: '工号', w: 90, render: (e) => <span className="mono">{e.emp_no || '—'}</span> },
        { key: 'full_name', label: '全名', w: 220, render: (e) => <button type="button" className="linkbtn" onClick={(ev) => { ev.stopPropagation(); setOpen(e); }}>{e.full_name || e.short_name}</button> },
        { key: 'short_name', label: '简称', w: 120 },
        { key: 'department', label: '部门', w: 130, value: (e) => optLabel(data.opts.departments, e.department) },
        { key: 'position', label: '职位', w: 150, value: (e) => optLabel(data.opts.positions, e.position) },
      ]} />
      {open && <Drawer title={`${open.emp_no ? open.emp_no + ' · ' : ''}${open.full_name || open.short_name} 的打卡日历`} onClose={() => setOpen(null)}><AttCalendar employeeId={open.id} /></Drawer>}
    </div>
  );
}

// 0106 (Frank 11-27): 下班后锁系统 —— 中方看今天谁打了下班卡被锁, 要加班的放行一次 (写原因, 留记录)
function OffhoursCard() {
  const { org, role, toast, refresh, tick } = useApp();
  const [who, setWho] = useState(null); const [why, setWhy] = useState('');
  const { data } = useData(() => call(role, `select * from app.offhours_today($1)`, [org]).catch(() => null), [org, tick]);
  if (!data) return null;
  const locked = data.filter((r) => r.out_at && !r.unlocked);
  const freed = data.filter((r) => r.unlocked);
  return (
    <div className="card" style={{ marginBottom: 10 }}>
      <div className="card-h"><h2>下班后锁系统</h2>{locked.length ? <Pill tone="gray">{locked.length} 人已锁</Pill> : <Pill tone="green">今天还没人下班</Pill>}
        <Info>本地员工打了下班卡就自动退出、当天进不了系统，第二天早上再登；忘了打下班卡的到晚上截止时间也锁。中方、国家经理、国内不锁。今晚有人确实要用（盘点、急单）→ 点「放行」写原因，只放今天一天。</Info>
        <span className="grow" /><RuleGear ids={['off.on', 'off.cutoff', 'off.reopen']} title="下班后锁系统" /></div>
      {(locked.length > 0 || freed.length > 0) && <div className="card-b stack" style={{ gap: 6 }}>
        {locked.map((r) => <div key={r.employee_id} className="row" style={{ gap: 8 }}><b>{r.name}</b><span className="small muted">{dt(r.out_at).slice(11, 16)} 打下班卡 · 已锁</span><span className="grow" /><button type="button" className="btn sm" onClick={() => { setWho(r); setWhy(''); }}>放行今天</button></div>)}
        {freed.map((r) => <div key={r.employee_id} className="row" style={{ gap: 8 }}><b>{r.name}</b><Pill tone="blue">今天已放行</Pill><span className="small muted">{r.unlock_reason}</span></div>)}
      </div>}
      {who && <Modal title={`放行 ${who.name}（只今天）`} onClose={() => setWho(null)}
        footer={<><button type="button" className="btn" onClick={() => setWho(null)}>取消</button><span className="grow" /><button type="button" className="btn primary" disabled={!why.trim()} onClick={async () => {
          try { await call(role, `select app.grant_access_unlock($1,$2,$3)`, [org, who.employee_id, why]); toast(`已放行 ${who.name}，今天能再登录`); setWho(null); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } }}>放行</button></>}>
        <div className="field req"><label>为什么放行</label><OptNote optKey="unlock_reason" value={why} onChange={setWhy} options={baseOf('unlock_reason')} placeholder="例：今晚盘点" /></div>
      </Modal>}
    </div>
  );
}
