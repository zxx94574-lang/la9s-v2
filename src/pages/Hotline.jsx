// 热线回访 (Frank 2026-10-29): 热线每天打开就看到「今天要打谁」，打完点一下记结果，不用再录飞书.
// 今天要打 = 约好今天或更早跟进的 + 正式客户 14 天没联系也没下单的 (沉睡). 备件、回收分开.
import ScopeChip from '../components/ScopeChip.jsx';
import { fmtPhone, telHref } from '../lib/phone.js';
import React, { useEffect, useMemo, useState } from 'react';
import { takeWorkCust } from '../lib/dirWork.js';
import { q } from '../db/client.js';
import * as Q from '../db/queries.js';
import { useApp, useData, Pill, usePeriod, PeriodBar } from '../components/ui.jsx';
import Grid from '../components/Grid.jsx';
import { CustLink } from '../components/Archives.jsx';
import { CallModal, ProspectModal, ResultPill, KIND, CALL_RESULTS, resultName } from '../components/Crm.jsx';
import { CustomerDrawer } from './Customers.jsx';
import { can } from '../lib/domain.js';
import { dDate, dt, today } from '../lib/format.js';

const SLEEP_DAYS = 14;
const daysSince = (v) => (v ? Math.floor((Date.now() - new Date(v).getTime()) / 864e5) : null);

import { CallLists } from '../components/Batch2.jsx';
import { MetricStrip } from '../components/Metric.jsx';
export default function Hotline() {
  const { org, role } = useApp();
  const [tab, setTab] = useState('queue');
  const [line, setLine] = useState('spare');
  const P = usePeriod('hotline'); const range = [P.from, P.to];
  const [callFor, setCallFor] = useState(null);
  const [open, setOpen] = useState(null);
  const [newP, setNewP] = useState(false);
  const [who, setWho] = useState('');   // 607 按人看：点了人名，回访记录只看他的
  const { data } = useData(async () => {
    const [cust, calls] = await Promise.all([q(Q.customerProfiles, [org]), q(Q.hotlineCalls, [org, range[0], range[1]])]);
    return { cust, calls };
  }, [org, range[0], range[1]]);
  // 508: 从指令「去做」跳过来 → 直接打开这个客户的热线记录
  useEffect(() => { if (!data) return; const c = takeWorkCust('hotline'); const x = c && data.cust.find((y) => y.id === c); if (x) setCallFor(x); }, [data]);
  const td = today();
  const queue = useMemo(() => {
    if (!data) return [];
    return data.cust.filter((c) => c.status !== 'inactive' && (line === 'spare' ? c.kind !== 'recycle' : c.kind !== 'spare' || c.next_recycle)).map((c) => {
      // 每条线各算各的: 备件看备件回访 + 拜访约的日期, 回收只看回收回访
      const next = line === 'spare' ? [c.next_spare, c.next_follow].filter(Boolean).sort()[0] : c.next_recycle;
      const due = next && dDate(next) <= td;
      const quiet = daysSince(line === 'spare' ? c.last_contact : c.last_recycle), idle = daysSince(c.last_deal);
      const sleep = c.status === 'active' && (quiet == null || quiet >= SLEEP_DAYS) && (line === 'recycle' || idle == null || idle >= SLEEP_DAYS);
      const why = due ? `约了 ${dDate(next)} 跟进` : sleep ? `${quiet == null ? '从没回访' : `${quiet} 天没联系`}${line === 'recycle' ? '' : idle == null ? '、没下过单' : `、${idle} 天没下单`}` : null;
      return why ? { ...c, why, next, rank: due ? 0 : 1 } : null;
    }).filter(Boolean).sort((a, b) => a.rank - b.rank || String(a.next || '').localeCompare(String(b.next || '')));
  }, [data, line, td]);
  if (!data) return <div className="empty">加载中…</div>;
  const todayCalls = data.calls.filter((c) => dDate(c.at) === td);
  const qCols = [
    { key: 'code', label: '编码', w: 90, value: (c) => c.code || c.temp_code, render: (c) => <span className="mono">{c.code || c.temp_code}</span> },
    { key: 'name', label: '客户', w: 170, render: (c) => <CustLink id={c.id} name={c.name} /> },
    { key: 'city', label: '城市', w: 90 },
    { key: 'phone', label: '电话', w: 140, render: (c) => (c.phone ? <a href={telHref(c.phone)} onClick={(e) => e.stopPropagation()}>{fmtPhone(c.phone)}</a> : '—') },
    { key: 'why', label: '为什么要打', w: 200, render: (c) => (c.rank === 0 ? <Pill tone="red">{c.why}</Pill> : <span className="muted">{c.why}</span>) },
    { key: 'kind', label: '类型', w: 90, value: (c) => (c.status === 'prospect' ? '潜客' : KIND[c.kind]), render: (c) => (c.status === 'prospect' ? <Pill tone="amber">潜客</Pill> : KIND[c.kind]) },
  ];
  const lCols = [
    { key: 'at', label: '时间', w: 130, value: (r) => r.at, render: (r) => dt(r.at) },
    { key: 'name', label: '客户', w: 170, value: (r) => `${r.code || r.temp_code} ${r.name}`, render: (r) => <><span className="mono muted">{r.code || r.temp_code}</span> <CustLink id={r.customer_id} name={r.name} /></> },
    { key: 'line', label: '线', w: 60, value: (r) => (r.line === 'recycle' ? '回收' : '备件') },
    { key: 'channel', label: '方式', w: 80, value: (r) => ({ call: '电话', whatsapp: 'WhatsApp', visit: '上门' })[r.channel] },
    { key: 'result', label: '结果', w: 100, value: (r) => resultName(r.result), render: (r) => <ResultPill v={r.result} /> },
    { key: 'note', label: '说明', w: 240 },
    { key: 'next_follow_on', label: '下次跟进', w: 100, render: (r) => dDate(r.next_follow_on) },
    { key: 'staff', label: '回访人', w: 80 },
  ];
  // 607（Frank 12-10）：按人看 —— 这段时间每个人回访几通、联系上几通、下单 / 要报价
  const ppl = (() => {
    const m = new Map();
    for (const r of data.calls) { const id = r.staff_id || ''; const x = m.get(id) || { id, name: r.staff || '没挂人', n: 0, ok: 0, order: 0, quote: 0, next: 0 }; x.n++; if (r.result !== 'no_answer') x.ok++; if (r.result === 'order') x.order++; if (r.result === 'quote') x.quote++; if (r.next_follow_on) x.next++; m.set(id, x); }
    const rows = [...m.values()].map((x) => ({ ...x, rate: x.n ? `${Math.round(((x.order + x.quote) / x.n) * 100)}%` : '—' })).sort((a, b) => b.n - a.n);
    if (rows.length < 2) return null;
    const S = (k) => rows.reduce((a, x) => a + x[k], 0);
    return { title: '按人看', pick: who, onPick: (id) => { setWho(id); setTab('log'); }, rows,
      cols: [{ key: 'name', label: '谁', w: 140 }, { key: 'n', label: '回访', w: 70, type: 'number' }, { key: 'ok', label: '联系上', w: 80, type: 'number' }, { key: 'order', label: '下单', w: 70, type: 'number' }, { key: 'quote', label: '要报价', w: 70, type: 'number' }, { key: 'next', label: '约了下次', w: 80, type: 'number' }, { key: 'rate', label: '转化率', w: 80 }],
      foot: { name: `${rows.length} 人合计`, n: S('n'), ok: S('ok'), order: S('order'), quote: S('quote'), next: S('next'), rate: S('n') ? `${Math.round(((S('order') + S('quote')) / S('n')) * 100)}%` : '—' } };
  })();
  const byResult = Object.fromEntries(CALL_RESULTS.map(([k]) => [k, todayCalls.filter((c) => c.result === k).length]));
  return (
    <>
      <div className="pagehead"><div><div className="eyebrow">Suivi hotline</div><h1>热线回访 <ScopeChip kind="cust" /></h1>
        <div className="sub">今天要打：约了今天（或更早）跟进的，加上 {SLEEP_DAYS} 天没联系也没下单的正式客户。打完点「记结果」，选一下结果就行。</div></div>
        <PeriodBar p={P}>{can(role, 'prospect') && <button type="button" className="btn" onClick={() => setNewP(true)}>＋ 新潜客</button>}</PeriodBar>
      </div>
      <MetricStrip tag={P.period === 'month' ? '本月' : P.label} ids={['quote.open', 'hotline.same', 'hotline.follow']} from={P.from} to={P.to} people={ppl} />
      <div className="card">
        <div className="tabs">
          <button type="button" className={tab === 'queue' ? 'on' : ''} onClick={() => setTab('queue')}>今天要打 <span className="queue-n">{queue.length}</span></button>
          <button type="button" className={tab === 'log' ? 'on' : ''} onClick={() => setTab('log')}>回访记录</button>
          <button type="button" className={tab === 'lists' ? 'on' : ''} onClick={() => setTab('lists')}>打电话名单</button>
          <span className="grow" />
          <span className="small muted" style={{ alignSelf: 'center' }}>今天已打 <b>{todayCalls.length}</b>{todayCalls.length > 0 && <>：下单 {byResult.order}，要报价 {byResult.quote}，没接 {byResult.no_answer}</>}</span>
        </div>
        {tab === 'lists' ? <div className="card-b"><CallLists /></div> : tab === 'queue' ? (<>
          <Grid id="hotline-queue" listCard={{ title: 'name', right: 'phone', tags: ['why'], foot: ['code', 'city', 'kind'] }} table="deals" columns={qCols} rows={queue} onRowClick={(c) => setOpen(c.id)} rowActions={can(role, 'prospect') ? [{ label: '☎ 记这通电话的结果', run: (c) => setCallFor(c) }] : undefined} empty="今天没有要打的 👍"
            tools={<div className="seg">{[['spare', '备件'], ['recycle', '回收']].map(([v, l]) => <button type="button" key={v} className={line === v ? 'on' : ''} onClick={() => setLine(v)}>{l}</button>)}</div>} />
        </>) : (<>
          <Grid id="hotline-log" listCard={{ title: 'name', right: 'result', tags: ['note'], foot: ['at', 'channel', 'staff', 'next_follow_on'] }} table="hotline_calls" columns={lCols} rows={who ? data.calls.filter((r) => (r.staff_id || '') === who) : data.calls} onRowClick={(r) => setOpen(r.customer_id)} empty="这段时间没有回访记录"
            tools={<span className="small muted">联系记录按右上角选的时间段列</span>} />
        </>)}
      </div>
      {callFor && <CallModal customer={callFor} onClose={() => setCallFor(null)} />}
      {open && <CustomerDrawer id={open} onClose={() => setOpen(null)} />}
      {newP && <ProspectModal kind={line} onClose={() => setNewP(false)} onDone={(c) => setOpen(c.id)} />}
    </>
  );
}
