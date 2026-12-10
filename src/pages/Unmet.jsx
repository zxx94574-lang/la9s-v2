import React, { useMemo, useState } from 'react';
import { q } from '../db/client.js';
import * as Q from '../db/queries.js';
import { useApp, useData, Info, usePeriod, PeriodBar } from '../components/ui.jsx';
import { can } from '../lib/domain.js';
import Grid from '../components/Grid.jsx';
import { qty, dDate } from '../lib/format.js';
import { ModelLink, CustLink, EmpLink, DealLink } from '../components/Archives.jsx';
import { WantsBoard } from '../components/Wants.jsx';

export default function Unmet() {
  const { org, go, role } = useApp();
  const { data } = useData(() => q(Q.unmet, [org]), [org]);
  const [kind, setKind] = useState('wants');
  // 607（Frank 12-10）：能看某个月缺了什么（默认全部，按记下来的日期筛）
  const P = usePeriod('unmet', 'all');
  const inP = (r) => { const t = new Date(r.created_at); const d = Number.isNaN(+t) ? '' : `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; return P.period === 'all' || (d >= P.from && d <= P.to); };
  const rows = (data || []).filter((r) => r.kind === kind && inP(r));
  // 汇总：同种类+型号合并，作为备货依据
  const summary = useMemo(() => {
    const m = new Map();
    for (const r of rows) {
      const k = `${r.category}|${r.model}`;
      const x = m.get(k) || { key: k, category: r.category, model: r.model, qty: 0, customers: new Set(), times: 0 };
      x.qty += Number(r.qty_unmet); if (r.product_id) x.product_id = r.product_id; x.customers.add(r.customer_name); x.times++; m.set(k, x);
    }
    return [...m.values()].sort((a, b) => b.qty - a.qty);
  }, [rows]);
  // 584：缺口 → 备货申请。不新做一套：把选的型号带进「新采购 / 物资申请」那张表，数量先填缺口数，人核对（改数量 / 删行）后再提交
  const canPr = can(role, 'purchase_request');
  const toPr = (list) => {
    const d = new Date(); const md = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const seed = { title: `${kind === 'no_code' ? '客户要的新型号' : '缺口补货'} ${md}`, kind: 'stock',
      lines: list.map((x) => ({ ...(x.product_id ? { product_id: x.product_id } : {}), item: x.model, spec: [x.category, kind === 'no_code' ? '没建档' : null, `${x.customers.size} 位客户问过 ${x.times} 次`].filter(Boolean).join(' · '), qty: String(x.qty) })) };
    try { sessionStorage.setItem('la9s.pr.seed', JSON.stringify(seed)); } catch { /* 存不了就算了 */ }
    go('purchase');
  };
  return (
    <>
      <div className="pagehead"><div><div className="eyebrow">Demande non satisfaite</div><h1>未满足需求</h1>
        <div className="sub">两类分开统计：客户要了但我们没建档的型号；有货但不够（要 100 给 60 的 40）。每一条都留底：哪天、哪个客户（游客也记）、哪个销售员、从哪里来的，是备货的依据。</div></div>
        <div className="seg">
          <button type="button" className={kind === 'wants' ? 'on' : ''} onClick={() => setKind('wants')}>想要 · 到货分配</button>
          <button type="button" className={kind === 'no_code' ? 'on' : ''} onClick={() => setKind('no_code')}>没建档的型号 {data && `(${data.filter((r) => r.kind === 'no_code' && inP(r)).length})`}</button>
          <button type="button" className={kind === 'short' ? 'on' : ''} onClick={() => setKind('short')}>有货但不够 {data && `(${data.filter((r) => r.kind === 'short' && inP(r)).length})`}</button>
        </div>
      </div>
      {kind === 'wants' ? <WantsBoard /> : <>
      <PeriodBar p={P} all />
      <div className="card">
        <div className="card-h"><h2>按型号汇总 {canPr && <Info>要补货：点右边「全部带进备货申请」，或在某一行上点「带进备货申请」。会打开一张新的备货申请，数量先填缺口数，你核对、改数量、删掉不要的，再提交。提交前什么都不会发生。</Info>}</h2>
          {canPr && summary.length > 0 && <button type="button" className="btn sm primary" onClick={() => toPr(summary)}>全部带进备货申请（{summary.length} 个型号）</button>}</div>
        <Grid id={'unmet-sum-' + kind} rowKey={(r) => r.key} rows={summary} rowActions={canPr ? [{ label: '带进备货申请', run: (r) => toPr([r]) }] : undefined} columns={[
          { key: 'category', label: '种类', w: 100 }, { key: 'model', label: '型号', w: 120, render: (r) => <b>{r.model}</b> },
          { key: 'qty', label: '缺口数量', w: 90, render: (r) => <b>{qty(r.qty)}</b> }, { key: 'times', label: '被问次数', w: 80 },
          { key: 'customers', label: '哪些客户要', w: 260, render: (r) => [...r.customers].join('、') },
        ]} foot={{ category: `${summary.length} 个型号`, qty: qty(summary.reduce((a, r) => a + r.qty, 0)) }} />
      </div>
      <div className="card">
        <div className="card-h"><h2>逐条来源</h2></div>
        <Grid id={'unmet-' + kind} rowKey={(r) => r.line_id} rows={rows} onRowClick={(r) => go('deal/' + r.deal_id)} columns={[
          { key: 'created_at', label: '日期', w: 100, render: (r) => dDate(r.created_at) },
          { key: 'biz_no', label: '订单', w: 150, render: (r) => <DealLink id={r.deal_id} no={r.biz_no} /> },
          { key: 'source', label: '来源', w: 90, value: (r) => ({ guest: '游客询价', portal: '客户下单端', staff: '员工建单' })[r.source] || r.source,
            render: (r) => <span className={`pill ${r.source === 'guest' ? 'amber' : r.source === 'portal' ? 'blue' : 'gray'}`}>{({ guest: '游客询价', portal: '客户下单端', staff: '员工建单' })[r.source] || r.source}</span> },
          { key: 'customer_name', label: '客户', w: 170, render: (r) => <><CustLink id={r.customer_id} name={r.customer_name} /> <span className="muted small">{r.cust_code} · {r.city}{r.customer_status === 'prospect' ? ' · 潜客' : ''}</span></> },
          { key: 'owner_name', label: '销售员', w: 100, value: (r) => [r.owner_no, r.owner_name].filter(Boolean).join(' · '), render: (r) => <EmpLink id={r.owner_employee_id} name={[r.owner_no, r.owner_name].filter(Boolean).join(' · ')} /> },
          { key: 'category', label: '种类', w: 100 }, { key: 'model', label: '型号', w: 110, render: (r) => <ModelLink id={r.product_id} model={r.model} /> },
          { key: 'qty_unmet', label: '缺口', w: 70, render: (r) => qty(r.qty_unmet) },
        ]} />
      </div>
      </>}
    </>
  );
}
