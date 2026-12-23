// 12-09（规划第二批 · 8）：金蝶历史单据能点开看 —— 只读。哪里出现金蝶单号（期初欠款、客户档案、智能搜索、对账页）都开同一个窗口。
// 只有 中方 / 财务 看得到（kd_lines 的读权限）；别的岗位单号照样显示，只是点不开。
import React, { useState } from 'react';
import { call } from '../db/client.js';
import { useApp, useData, Modal, Pill, Info } from './ui.jsx';
import { hasAny } from '../lib/domain.js';
import Grid from './Grid.jsx';
import { money, dDate } from '../lib/format.js';

const N = (v) => Number(v || 0);
const n0 = (v) => Math.round(N(v)).toLocaleString('en-US');
export const KD_KIND = { so: '销售订单', out: '销售出库', ret: '销售退货', po: '采购订单', grn: '采购入库' };
export const kdAmt = (v, cur) => (cur === 'USD' ? `$${N(v).toLocaleString('en-US', { maximumFractionDigits: 2 })}` : cur === 'CNY' ? `¥${N(v).toLocaleString('en-US', { maximumFractionDigits: 2 })}` : money(v));
export const isKdNo = (no) => /^CISO\d{6,}/.test(String(no || ''));
export const canKd = (role) => hasAny(role, ['admin', 'finance', 'cn_finance']);

export function KdDocModal({ kind = 'so', no, onClose }) {
  const { org, role } = useApp();
  const [sub, setSub] = useState(null);
  const { data } = useData(async () => {
    const lines = await call(role, `select k.code, coalesce(p.model, k.extra->>'model', k.extra->>'name') as model, p.id as product_id, k.wh, k.qty, k.amount, (k.extra->>'price')::numeric as price,
        k.d, k.party_code, k.party_name, k.src_no, k.currency, (k.extra->>'unpaid')::numeric as unpaid, (k.extra->>'shipped')::numeric as shipped
      from app.kd_lines k left join app.products p on p.org_id = k.org_id and p.code = k.code where k.org_id = $1 and k.kind = $2 and k.doc_no = $3 order by k.id`, [org, kind, no]);
    const rel = kind === 'so' ? await call(role, `select k.kind, k.doc_no, min(k.d) as d, sum(k.qty) as qty, sum(k.amount) as amount from app.kd_lines k
      where k.org_id = $1 and k.kind in ('out', 'ret') and k.src_no = $2 group by 1, 2 order by 3`, [org, no]).catch(() => []) : [];
    return { lines, rel };
  }, [org, role, kind, no]);
  const L = data?.lines || []; const h = L[0] || {}; const usd = kind === 'po' || kind === 'grn';
  const cur = h.currency || (usd ? 'USD' : 'XOF'); const amt = (v) => kdAmt(v, cur);
  return (
    <Modal wide title={`金蝶${KD_KIND[kind] || '单据'} · ${no}`} onClose={onClose}>
      {!data ? <div className="small muted">读取中…</div> : !L.length ? <div className="small muted">没找到这张单（没导入，或者这个账号看不了金蝶历史单据）。</div> : <>
        <div className="row small" style={{ gap: 14, flexWrap: 'wrap', marginBottom: 10 }}>
          <span>{dDate(h.d)}</span>
          {h.party_name && <span>{h.party_code && <span className="mono muted">{h.party_code} </span>}<b>{h.party_name}</b></span>}
          {cur === 'CNY' && <Pill tone="amber">人民币</Pill>}
          <span>合计 <b>{amt(L.reduce((a, r) => a + N(r.amount), 0))}</b> · {n0(L.reduce((a, r) => a + N(r.qty), 0))} 片</span>
          {kind === 'so' && (N(h.unpaid) > 0 ? <span>未收 <b className="red-t2">{amt(h.unpaid)}</b></span> : <Pill tone="green">收清</Pill>)}
          {h.src_no && <span className="muted">来源单 {h.src_no}</span>}
          <span className="grow" /><span className="muted">金蝶导入的历史单据，只能看 <Info>这是从金蝶导进来的原始单据，存着查账用：不扣库存、不动总账、不能改。「未收」是导入那天金蝶上的数；后来在系统里收的钱记在这位客户的期初欠款上，看客户档案。</Info></span>
        </div>
        <Grid id="kd-doc-lines" noTools rows={L} maxHeight={420} empty="没有明细"
          columns={[{ key: 'code', label: '编码', w: 110, mono: true }, { key: 'model', label: '型号 / 名称', w: 240, fill: true }, ...(L.some((r) => r.wh) ? [{ key: 'wh', label: '仓库', w: 160 }] : []),
            { key: 'qty', label: '数量', w: 80, type: 'number', sum: true, value: (r) => N(r.qty) },
            ...(kind === 'so' ? [{ key: 'shipped', label: '已出库', w: 80, type: 'number', value: (r) => N(r.shipped), render: (r) => (r.shipped == null ? '' : N(r.shipped) < N(r.qty) ? <b className="amber-t2">{n0(r.shipped)}</b> : n0(r.shipped)) }] : []),
            { key: 'price', label: '单价', w: 100, type: 'number', value: (r) => N(r.price), render: (r) => (r.price == null ? '' : amt(r.price)) },
            { key: 'amount', label: '金额', w: 120, type: 'number', value: (r) => N(r.amount), render: (r) => amt(r.amount) }]} />
        {!!data.rel.length && <div className="small" style={{ marginTop: 10 }}><span className="muted">这张单的出库 / 退货：</span>
          {data.rel.map((r) => <button type="button" key={r.kind + r.doc_no} className="linkbtn mono" style={{ marginLeft: 10 }} onClick={() => setSub(r)}>{r.kind === 'ret' ? '退 ' : ''}{r.doc_no}</button>)}
          {data.rel.map((r) => <span key={'s' + r.kind + r.doc_no} className="muted"> · {dDate(r.d)} {n0(r.qty)} 片</span>)}</div>}
      </>}
      {sub && <KdDocModal kind={sub.kind} no={sub.doc_no} onClose={() => setSub(null)} />}
    </Modal>);
}

// 金蝶单号：能看的人点了开窗口，别人只显示号
export function KdDocLink({ no, kind = 'so', children }) {
  const { role, openArchive } = useApp();
  if (!no) return null;
  if (!canKd(role) || !openArchive) return <span className="mono">{children ?? no}</span>;
  return <button type="button" className="linkbtn mono" title="打开金蝶历史单据（只读）" onClick={(e) => { e.stopPropagation(); openArchive({ kind: 'kd', doc: kind, no }); }}>{children ?? no}</button>;
}

// 期初欠款那一行的名字：金蝶来的带上订单号
export function OpeningName({ no }) {
  if (/^OLD-/.test(String(no || ''))) return <span><b>旧货退货</b> <span className="mono small">{String(no).slice(4)}</span></span>;
  return isKdNo(no) ? <span><b>期初欠款</b> <KdDocLink no={no} /></span> : <b>期初欠款</b>;
}
export const openingText = (no) => (/^OLD-/.test(String(no || '')) ? `旧货退货 ${String(no).slice(4)}` : isKdNo(no) ? `期初欠款 ${no}` : '期初欠款');

// 客户档案里：这位客户在金蝶的历史销售订单
export function KdCustOrders({ id }) {
  const { org, role, tick } = useApp();
  const { data: rows } = useData(async () => (canKd(role) ? call(role, `select k.doc_no, min(k.d) as d, count(*)::int as n, sum(k.qty) as qty, sum(k.amount) as amount, max((k.extra->>'unpaid')::numeric) as unpaid, coalesce(max(k.currency), 'XOF') as currency
      from app.kd_lines k join app.customers c on c.org_id = k.org_id and c.code = k.party_code
      where k.org_id = $1 and c.id = $2 and k.kind = 'so' group by k.doc_no order by 2 desc`, [org, id]).catch(() => []) : []), [org, role, id, tick]);
  if (!rows?.length) return null;
  const by = (k) => { const m = {}; for (const r of rows) m[r.currency] = (m[r.currency] || 0) + N(r[k]); return Object.entries(m).filter(([, v]) => v).map(([c, v]) => kdAmt(v, c)).join(' + '); };
  return (
    <div className="card"><div className="card-h"><h2>金蝶历史订单 <span className="muted small">上线前在金蝶里的销售订单，只能看</span></h2>
      <span className="small muted">{rows.length} 张 · {by('amount')}{by('unpaid') && <> · 导入时未收 <b className="red-t2">{by('unpaid')}</b></>}</span></div>
      <Grid id="cust-kd-orders" rows={rows} rowKey={(r) => r.doc_no} maxHeight={360} empty="没有"
        columns={[
          { key: 'doc_no', label: '订单', w: 150, value: (r) => r.doc_no, render: (r) => <KdDocLink no={r.doc_no} /> },
          { key: 'd', label: '日期', w: 100, value: (r) => dDate(r.d) || '' },
          { key: 'n', label: '行数', w: 70, type: 'number', value: (r) => N(r.n) },
          { key: 'qty', label: '数量', w: 90, type: 'number', sum: true, value: (r) => N(r.qty), render: (r) => n0(r.qty) },
          { key: 'amount', label: '金额', w: 140, type: 'number', value: (r) => N(r.amount), render: (r) => <>{kdAmt(r.amount, r.currency)}{r.currency === 'CNY' && <> <Pill tone="amber">人民币</Pill></>}</> },
          { key: 'unpaid', label: '导入时未收', w: 130, type: 'number', value: (r) => N(r.unpaid), render: (r) => (N(r.unpaid) > 0 ? <b className="red-t2">{kdAmt(r.unpaid, r.currency)}</b> : <span className="muted">收清</span>) }]} />
    </div>);
}
