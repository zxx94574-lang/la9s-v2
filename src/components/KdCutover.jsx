// 594（12-09 Frank）：金蝶切换 —— 五份金蝶表导进来以后，在这里两步：① 清掉模拟单据 ② 按金蝶对齐（库存 / 批次成本 / 期初欠款）。
// 第二步可以重复做（上线前再导一次新的表，再点一次）。下面是金蝶历史单据清单（只存不重放，不动库存和总账）。
import React, { useState } from 'react';
import { call } from '../db/client.js';
import { useApp, useData, Info, Assumed, Pill, ConfirmBtn, Modal } from './ui.jsx';
import Grid from './Grid.jsx';
import { money, dDate, dt, friendlyError } from '../lib/format.js';
import { ModelLink } from './Archives.jsx';

const N = (v) => Number(v || 0);
const n0 = (v) => Math.round(N(v)).toLocaleString('en-US');
const WH = [['LA', 'LA 仓'], ['9S', '9S 仓'], ['FOB', 'FOB 仓'], ['RECYCLE', '回收仓'], ['PENDING', '待检仓'], ['SCRAP', '报废 LA'], ['SCRAP-9S', '报废 9S']];
const DOCS = [['so', '销售订单'], ['out', '销售出库'], ['ret', '销售退货'], ['po', '采购订单'], ['grn', '采购入库']];

export default function KdCutover() {
  const { org, role, toast, refresh, tick } = useApp();
  const [res, setRes] = useState(null); const [busy, setBusy] = useState(''); const [word, setWord] = useState(''); const [wipe, setWipe] = useState(false);
  const { data: pv, error } = useData(async () => (role === 'admin' ? (await call(role, `select app.kd_cutover_preview($1) as r`, [org]))[0].r : null), [org, role, tick]);
  if (role !== 'admin') return null;
  if (error) return <div className="card card-b small red-t2">读切换数据出错：{friendlyError(error)}</div>;
  if (!pv) return null;
  const w = pv.wipe || {}; const hasSim = N(w.deals) + N(w.receipts) + N(w.fob) > 0; const hasStock = N(pv.stock_file_total) > 0;
  const last = res || pv.last;
  const doWipe = async () => {
    setBusy('wipe');
    try { const [{ r }] = await call(role, `select app.kd_cutover_wipe($1,$2) as r`, [org, word.trim()]); toast(`清掉了：订单 ${r.deals} 张、出库 ${r.shipments}、收款 ${r.receipts}、FOB ${r.fob}`); setWipe(false); setWord(''); refresh(); }
    catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(''); }
  };
  const doApply = async () => {
    setBusy('apply');
    try { const [{ r }] = await call(role, `select app.kd_apply3($1) as r`, [org]); setRes(r); toast(`对齐好了：库存 ${n0(r.stock_total)} 片`); refresh(); }
    catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(''); }
  };
  return (
    <div className="card card-b">
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}><b>金蝶切换</b>
        <Info>先把金蝶的「采购订单列表、采购入库单列表、即时库存、销售订单列表、销售出库单列表」五份表拖到上面导入，再做这里两步。历史单据只是存进来能查、能对账，不会重新扣一遍库存，也不会动总账。第二步可以重复做：上线前再导一次最新的表，再点一次。</Info>
        {pv.stock_as_of && <span className="small muted">即时库存是 {dDate(pv.stock_as_of)} 导的</span>}
        <span className="grow" /><UsdRates /></div>

      <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 10 }}>
        <Pill tone={hasSim ? 'amber' : 'green'}>第 1 步</Pill>
        {hasSim ? <><span>清掉模拟单据：订单 <b>{n0(w.deals)}</b> 张 · 出库单 {n0(w.shipments)} · 收款 {n0(w.receipts)} 笔 · 退货 {n0(w.returns)} · FOB 测试项目 {n0(w.fob)}（预占 {n0(w.reserved)} 片一起放掉）</span>
          <button type="button" className="btn sm soft-red" onClick={() => setWipe(true)}>清掉…</button></>
          : <span className="muted">没有模拟单据了</span>}
      </div>

      <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 10 }}>
        <Pill tone={last ? 'green' : 'amber'}>第 2 步</Pill>
        {hasStock ? <>
          <span>按金蝶对齐：库存 <b>{n0(pv.stock_now_total)}</b> → <b>{n0(pv.stock_file_total)}</b> 片
            {N(pv.new_codes) > 0 && <> · 新编码 <b>{n0(pv.new_codes)}</b> 个要建</>}
            {N(pv.unpaid_n) > 0 && <> · 没收清的销售订单 <b>{n0(pv.unpaid_n)}</b> 张 = {money(pv.unpaid_total)} 进期初欠款</>}</span>
          <ConfirmBtn className="btn sm primary" disabled={busy === 'apply'} risk="red" okText="按金蝶对齐"
            title="把库存改成金蝶即时库存？"
            body={`现在系统库存 ${n0(pv.stock_now_total)} 片，会改成金蝶的 ${n0(pv.stock_file_total)} 片（每个仓、每个编码都按金蝶的数）。\n\n同时：\n· 文件里有、系统里没有的 ${n0(pv.new_codes)} 个编码建成物料（种类自动认，认不出的放「未分类」）\n· 采购批次锁上入库当月的美元汇率，补上每片运费\n· 金蝶上线前就有的货，按最近一次进价记一批「期初估价」\n· ${n0(pv.unpaid_n)} 张没收清的销售订单（${money(pv.unpaid_total)}）记成客户期初欠款\n\n库存改了以后撤不回（只能再导一次金蝶库存再对齐）。${hasSim ? '\n\n⚠ 模拟单据还没清：有预占的编码不会被改小，建议先做第 1 步。' : ''}`}
            onOk={doApply}>{busy === 'apply' ? '对齐中…' : last ? '再对齐一次' : '按金蝶对齐'}</ConfirmBtn></>
          : <span className="muted">还没导入金蝶即时库存（把「即时库存」那份 Excel 拖到上面）</span>}
      </div>

      {hasStock && <div className="tscroll" style={{ marginTop: 10 }}><table className="t" style={{ width: 'auto' }}>
        <thead><tr><th>仓库</th>{WH.map(([k, l]) => <th key={k} style={{ textAlign: 'right' }}>{l}</th>)}<th style={{ textAlign: 'right' }}>合计</th></tr></thead>
        <tbody>
          <tr><td>系统现在</td>{WH.map(([k]) => <td key={k} style={{ textAlign: 'right' }}>{n0(pv.stock_now?.[k])}</td>)}<td style={{ textAlign: 'right' }}><b>{n0(pv.stock_now_total)}</b></td></tr>
          <tr><td>金蝶即时库存</td>{WH.map(([k]) => <td key={k} style={{ textAlign: 'right' }}>{n0(pv.stock_file?.[k])}</td>)}<td style={{ textAlign: 'right' }}><b>{n0(pv.stock_file_total)}</b></td></tr>
        </tbody></table></div>}
      {pv.unpaid_no_cust?.length > 0 && <div className="small red-t2" style={{ marginTop: 6 }}>这些金蝶客户编码在系统客户档案里找不到，他们的欠款进不来：{pv.unpaid_no_cust.join('、')}（先在客户档案里把编码对上，再对齐一次）</div>}

      {last && <div className="small" style={{ marginTop: 10, lineHeight: 1.7 }}>
        <b>上次对齐 {last.at ? dt(last.at) : ''}</b>：库存 {n0(last.stock_total)} 片（金蝶 {n0(last.file_total)}）
        {N(last.stock_total) === N(last.file_total) ? <Pill tone="green">对上</Pill> : <Pill tone="red">差 {n0(N(last.file_total) - N(last.stock_total))}</Pill>}
        {' '}· 新建物料 {n0(last.new_products)} · 锁汇率 {n0(last.rates_locked)} 批 · 补运费 {n0(last.freight_filled)} 批 · 期初估价 {n0(last.est_batches)} 个编码 {n0(last.est_qty)} 片
        {N(last.no_cost_codes) > 0 && <> · <span className="red-t2">{n0(last.no_cost_codes)} 个编码 {n0(last.no_cost_qty)} 片今年没进过货、没有成本</span></>}
        {' '}· 期初欠款 {n0(last.opening_n)} 张{last.opening_by_cur ? Object.entries(last.opening_by_cur).map(([c, v]) => ` · ${c === 'XOF' ? '西法' : c === 'CNY' ? '人民币' : c} ${n0(v)}`).join('') : ` ${money(last.opening_total)}`}
        {N(last.cny_orders) > 0 && <>（其中 {n0(last.cny_orders)} 张 FOB 单按人民币计价，按人民币记）</>}
        {N(last.price_fixed) > 0 && <> · 校正了 {n0(last.price_fixed)} 批单价</>}
        {res?.no_customer?.length > 0 && <div className="red-t2">{res.no_customer.length} 张订单的客户编码找不到，没进欠款：{[...new Set(res.no_customer.map((x) => `${x.code} ${x.name || ''}`))].slice(0, 12).join('、')}</div>}
        {res?.bad?.length > 0 && <div className="red-t2">{res.bad.length} 行库存没改：{res.bad.slice(0, 8).map((x) => `${x.code}（${x.why}）`).join('、')}{res.bad.length > 8 ? '…' : ''}</div>}
        <div><Assumed>我先这么定的：汇率按入库当月锁在批次上（1 月 585 → 12 月 620，按回收采购单的实际汇率填的，单批能在物料档案里改）；运费先按采购单的预估物流费 ÷ 整单片数；金蝶上线前就有的货按最近一次进价估；销售订单的「未收金额」整张记成期初欠款。</Assumed></div>
      </div>}

      {wipe && <Modal risk="red" title="清掉模拟单据？" onClose={() => setWipe(false)} footer={<><button type="button" className="btn" onClick={() => setWipe(false)}>先不动</button>
        <button type="button" className="btn primary" disabled={busy === 'wipe' || word.trim() !== '清掉模拟单据'} onClick={doWipe}>{busy === 'wipe' ? '清理中…' : '清掉'}</button></>}>
        <div className="small" style={{ whiteSpace: 'pre-wrap', lineHeight: 1.7 }}>{`会删掉（删了找不回来）：
· 订单 ${n0(w.deals)} 张，连同它们的明细、流程记录、出库单 ${n0(w.shipments)} 张、退货 ${n0(w.returns)} 张
· 收款 ${n0(w.receipts)} 笔，连同冲账记录、客户总账、对应的资金流水
· FOB 测试项目 ${n0(w.fob)} 个，连同订金 / 尾款记录
· 预占 ${n0(w.reserved)} 片放掉

不动：物料档案、客户档案、员工与工资、库位、采购单、打卡、所有设置。
只删 2026-12-11 之前建的单据；过了这天这个按钮什么都不会删。`}</div>
        <div className="field req" style={{ marginTop: 10 }}><label>输入「清掉模拟单据」确认</label><input value={word} onChange={(e) => setWord(e.target.value)} placeholder="清掉模拟单据" /></div>
      </Modal>}
    </div>);
}

// 金蝶历史单据：一张单一行，点单号看明细
export function KdDocs() {
  const { org, role, tick } = useApp();
  const [kind, setKind] = useState('so'); const [open, setOpen] = useState(null);
  const { data: rows } = useData(async () => call(role, `select * from app.kd_docs2($1,$2)`, [org, kind]).catch(() => []), [org, kind, tick]);
  const { data: lines } = useData(async () => (open ? call(role, `select k.code, coalesce(p.model, k.extra->>'model', k.extra->>'name') as model, k.wh, k.qty, k.amount, (k.extra->>'price')::numeric as price
      from app.kd_lines k left join app.products p on p.org_id = k.org_id and p.code = k.code where k.org_id = $1 and k.kind = $2 and k.doc_no = $3 order by k.id`, [org, kind, open]) : []), [org, kind, open]);
  const sales = kind === 'so' || kind === 'out' || kind === 'ret'; const usd = !sales;
  const amtC = (v, cur) => (cur === 'USD' ? `$${N(v).toLocaleString('en-US', { maximumFractionDigits: 2 })}` : cur === 'CNY' ? `¥${N(v).toLocaleString('en-US', { maximumFractionDigits: 2 })}` : money(v));
  const curOf = (r) => r?.currency || (usd ? 'USD' : 'XOF');
  const openCur = curOf((rows || []).find((r) => r.doc_no === open));
  const amt = (v) => amtC(v, openCur);
  const sumBy = (k) => { const m = {}; for (const r of rows || []) m[curOf(r)] = (m[curOf(r)] || 0) + N(r[k]); return Object.entries(m).filter(([, v]) => v).map(([c, v]) => amtC(v, c)).join(' + '); };
  return (
    <div className="card"><div className="card-h"><h2>金蝶历史单据 <Info>从金蝶导进来的原始单据，一张单一行。只是存着能查、能对账：不扣库存、不动总账。销售订单里「未收」大于 0 的，对齐时已经记成客户期初欠款。</Info></h2>
      <div className="al-seg">{DOCS.map(([k, l]) => <button type="button" key={k} className={kind === k ? 'on' : ''} onClick={() => { setKind(k); setOpen(null); }}>{l}</button>)}</div>
      {!!rows?.length && <span className="small muted">金额合计 {sumBy('amount')}{kind === 'so' && <> · 未收 <b className="red-t2">{sumBy('unpaid') || 0}</b></>}（不同币种分开加）</span>}</div>
      <Grid id={`kd-docs-${kind}`} rows={rows || []} rowKey={(r) => r.doc_no} maxHeight={520} empty="还没导入这种单据"
        columns={[
          { key: 'doc_no', label: '单号', w: 160, value: (r) => r.doc_no, render: (r) => <button type="button" className="linkbtn mono" onClick={() => setOpen(r.doc_no)}>{r.doc_no}</button> },
          { key: 'd', label: '日期', w: 100, value: (r) => dDate(r.d) || '' },
          { key: 'party', label: sales ? '客户' : '供应商', w: 220, value: (r) => `${r.party_code || ''} ${r.party_name || ''}`, render: (r) => <>{r.party_code && <span className="mono muted">{r.party_code} </span>}{r.party_name}</> },
          { key: 'n', label: '行数', w: 70, type: 'number', value: (r) => N(r.n) },
          { key: 'qty', label: '数量', w: 90, type: 'number', sum: true, value: (r) => N(r.qty), render: (r) => n0(r.qty) },
          { key: 'amount', label: usd ? '金额（美元）' : '金额', w: 140, type: 'number', value: (r) => N(r.amount), render: (r) => <>{amtC(r.amount, curOf(r))}{curOf(r) === 'CNY' && <> <Pill tone="amber">人民币</Pill></>}</> },
          ...(kind === 'so' ? [{ key: 'unpaid', label: '未收', w: 130, type: 'number', value: (r) => N(r.unpaid), render: (r) => (N(r.unpaid) > 0 ? <b className="red-t2">{amtC(r.unpaid, curOf(r))}</b> : <span className="muted">收清</span>) }] : []),
          ...(kind !== 'so' && kind !== 'po' ? [{ key: 'src_no', label: '来源单', w: 150, mono: true, value: (r) => r.src_no || '' }, { key: 'wh', label: '仓库', w: 100, value: (r) => r.wh || '' }] : [])]} />
      {open && <Modal wide title={`${DOCS.find((x) => x[0] === kind)?.[1]} · ${open}`} onClose={() => setOpen(null)}>
        <Grid id="kd-doc-lines" noTools rows={lines || []} maxHeight={480} empty="读取中…"
          columns={[{ key: 'code', label: '编码', w: 110, mono: true }, { key: 'model', label: '型号 / 名称', w: 260, fill: true }, { key: 'wh', label: '仓库', w: 170 },
            { key: 'qty', label: '数量', w: 80, type: 'number', sum: true, value: (r) => N(r.qty) }, { key: 'price', label: '单价', w: 100, type: 'number', value: (r) => N(r.price), render: (r) => (r.price == null ? '' : amt(r.price)) },
            { key: 'amount', label: '金额', w: 120, type: 'number', sum: true, value: (r) => N(r.amount), render: (r) => amt(r.amount) }]} />
      </Modal>}
    </div>);
}

// 同编码进价差很大的清单：最高价 ≥ 最低价 1.5 倍、且差 1 美元以上。系统判断不了哪一笔是真价，中方逐个看；点型号进物料档案改那一批。
export function PriceOutliers() {
  const { org, role, tick } = useApp();
  const { data: rows } = useData(async () => (role === 'admin' ? call(role, `select * from app.kd_price_outliers($1)`, [org]).catch(() => []) : []), [org, role, tick]);
  if (role !== 'admin' || !rows?.length) return null;
  const swing = rows.reduce((a, r) => a + N(r.in_stock) * (N(r.hi) - N(r.lo)), 0);
  return (
    <div className="card"><div className="card-h"><h2>同编码进价差很大 <Info>同一个编码，最高进价是最低进价的 1.5 倍以上、而且差 1 美元以上。可能是金蝶录错（整包价录成单价、币种不对），也可能是同一个编码进了不同档次的货。系统不替你改：点型号进物料档案，在「采购批次」里改那一批的单价。毛利按先进先出算，录错的那批卖出去时那一单会显示亏很多。</Info></h2>
      <span className="small muted">{rows.length} 个编码 · 在库 {n0(rows.reduce((a, r) => a + N(r.in_stock), 0))} 片 · 这些在库的片，按最高进价算比按最低进价算多 <b className="red-t2">${n0(swing)}</b></span></div>
      <Grid id="kd-price-outliers" rows={[...rows].sort((a, b) => (N(b.hi) - N(b.lo)) * Math.max(1, N(b.in_stock)) - (N(a.hi) - N(a.lo)) * Math.max(1, N(a.in_stock)))} rowKey={(r) => r.product_id} maxHeight={520} empty="没有"
        columns={[
          { key: 'model', label: '型号', w: 190, value: (r) => r.model, render: (r) => <ModelLink id={r.product_id} model={r.model} /> },
          { key: 'code', label: '编码', w: 100, mono: true }, { key: 'category', label: '种类', w: 110 },
          { key: 'ratio', label: '差几倍', w: 85, type: 'number', value: (r) => +(N(r.hi) / N(r.lo)).toFixed(1), render: (r) => { const x = N(r.hi) / N(r.lo); return <Pill tone={x >= 3 ? 'red' : 'amber'}>{x.toFixed(1)} 倍</Pill>; } },
          { key: 'lo', label: '最低 $', w: 85, type: 'number', value: (r) => +N(r.lo).toFixed(2) }, { key: 'mid', label: '中间 $', w: 85, type: 'number', value: (r) => +N(r.mid).toFixed(2) },
          { key: 'hi', label: '最高 $', w: 85, type: 'number', value: (r) => +N(r.hi).toFixed(2), render: (r) => <b className="red-t2">{N(r.hi).toFixed(2)}</b> },
          { key: 'in_stock', label: '在库', w: 80, type: 'number', sum: true, value: (r) => N(r.in_stock), render: (r) => n0(r.in_stock) },
          { key: 'detail', label: '每一笔（日期 采购单 片数 @ 美元）', type: 'text', w: 620, fill: true, value: (r) => r.detail }]} />
    </div>);
}

// 卖价低于进价（金蝶销售订单逐行）：卖价按币种折成西法，跟这个编码的进价比。本地单进价带运费，FOB 单不带。
export function LossLines() {
  const { org, role, tick } = useApp();
  const [only, setOnly] = useState('sure');
  const { data: all } = useData(async () => (role === 'admin' ? call(role, `select * from app.kd_loss_lines($1)`, [org]).catch(() => []) : []), [org, role, tick]);
  if (role !== 'admin' || !all?.length) return null;
  const sure = all.filter((r) => r.sure); const rows = only === 'sure' ? sure : all;
  const curP = (r) => (r.currency === 'CNY' ? `¥${N(r.price).toLocaleString('en-US')}` : r.currency === 'USD' ? `$${N(r.price).toLocaleString('en-US')}` : n0(r.price));
  return (
    <div className="card"><div className="card-h"><h2>卖价低于进价 <Info>金蝶销售订单的每一行，卖价折成西法以后跟这个编码的进价比。「肯定亏」= 比最便宜的那一批进价还低；「可能亏」= 比各批平均进价低。本地单的进价 = 美元单价 × 那批汇率 + 每片运费；FOB 单（客户名 FOB 开头）不算运费。人民币单价按当月美元汇率 ÷ 7.1 折。进价是现在各批的数，不是卖那天的；同一个编码进价差很大的（上面那张表）这里会标「进价存疑」，先把进价定了再看。清仓、赠送这类本来就低价卖的也会在里面。</Info></h2>
      <div className="al-seg">{[['sure', `肯定亏 ${sure.length} 行`], ['all', `加上可能亏 ${all.length} 行`]].map(([k, l]) => <button type="button" key={k} className={only === k ? 'on' : ''} onClick={() => setOnly(k)}>{l}</button>)}</div>
      <span className="small muted">{new Set(rows.map((r) => r.doc_no)).size} 张单 · 比平均进价少卖 <b className="red-t2">{money(rows.reduce((a, r) => a + N(r.loss), 0))}</b> <Assumed>进价用现在各批的平均</Assumed></span></div>
      <Grid id="kd-loss-lines" rows={[...rows].sort((a, b) => N(b.loss) - N(a.loss))} rowKey={(r, i) => `${r.doc_no}-${r.code}-${i}`} maxHeight={520} empty="没有"
        columns={[
          { key: 'doc_no', label: '销售订单', w: 140, mono: true }, { key: 'd', label: '日期', w: 95, value: (r) => dDate(r.d) || '' },
          { key: 'party_name', label: '客户', w: 150, render: (r) => <>{r.party_name}{r.fob && <> <Pill>FOB</Pill></>}</> },
          { key: 'model', label: '型号', w: 170, value: (r) => r.model, render: (r) => <ModelLink id={r.product_id} model={r.model} /> },
          { key: 'category', label: '种类', w: 90 },
          { key: 'qty', label: '数量', w: 75, type: 'number', sum: true, value: (r) => N(r.qty), render: (r) => n0(r.qty) },
          { key: 'price', label: '卖价', w: 95, type: 'number', value: (r) => N(r.price_xof), render: (r) => (r.currency === 'XOF' ? n0(r.price) : <span title={`折西法 ${n0(r.price_xof)}`}>{curP(r)} <span className="muted small">≈ {n0(r.price_xof)}</span></span>) },
          { key: 'cost_lo', label: '最低进价', w: 95, type: 'number', value: (r) => N(r.cost_lo), render: (r) => n0(r.cost_lo) },
          { key: 'cost_avg', label: '平均进价', w: 95, type: 'number', value: (r) => N(r.cost_avg), render: (r) => n0(r.cost_avg) },
          { key: 'loss', label: '少卖（西法）', w: 115, type: 'number', sum: true, value: (r) => N(r.loss), render: (r) => <b className="red-t2">{n0(r.loss)}</b> },
          { key: 'mark', label: '判断', type: 'text', w: 150, value: (r) => `${r.sure ? '肯定亏' : '可能亏'}${r.swing ? ' 进价存疑' : ''}`, render: (r) => <>{r.sure ? <Pill tone="red">肯定亏</Pill> : <Pill tone="amber">可能亏</Pill>}{r.swing && <> <Pill tone="amber">进价存疑</Pill></>}</> }]} />
    </div>);
}

// 每月美元汇率（1 美元 = 多少西法）：金蝶批次按入库当月的数锁汇率。能改；改的时候可以让这个月自动锁的批次一起换。
export function UsdRates() {
  const { org, role, toast, refresh, tick } = useApp();
  const [open, setOpen] = useState(false); const [ed, setEd] = useState({}); const [add, setAdd] = useState({ m: '', v: '' }); const [busy, setBusy] = useState('');
  const { data: rows } = useData(async () => (open ? call(role, `select * from app.usd_rate_table($1)`, [org]).catch(() => []) : null), [org, role, open, tick]);
  if (role !== 'admin') return null;
  const save = async (m, v, relock) => {
    setBusy(m);
    try { const [{ r }] = await call(role, `select app.usd_rate_set($1,$2,$3,$4) as r`, [org, m, Number(v), !!relock]); toast(`${m}：${n0(r.old)} → ${n0(r.new)}${relock ? `，${n0(r.batches)} 批跟着换了` : ''}`); setEd((x) => ({ ...x, [m]: undefined })); setAdd({ m: '', v: '' }); refresh(); }
    catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(''); }
  };
  return (<>
    <button type="button" className="linkbtn small" onClick={() => setOpen(true)}>每月美元汇率 ›</button>
    {open && <Modal title="每月美元汇率（1 美元 = 多少西法）" onClose={() => setOpen(false)}>
      <p className="small muted" style={{ marginTop: 0 }}>金蝶导进来的采购批次，按入库那个月的数锁汇率、算到岸成本。改了以后：新导入的批次用新数；这个月已经锁了旧数的批次，点「连批次一起换」才跟着变（在入库单里确认过成本的不动）。</p>
      <table className="t" style={{ width: '100%' }}><thead><tr><th style={{ textAlign: 'left' }}>月份</th><th style={{ textAlign: 'right' }}>汇率</th><th style={{ textAlign: 'right' }}>锁了这个数的批次</th><th /></tr></thead>
        <tbody>{(rows || []).map((r) => { const v = ed[r.month]; const ch = v !== undefined && v !== '' && Number(v) !== N(r.rate); return (
          <tr key={r.month}><td className="mono">{r.month}</td>
            <td style={{ textAlign: 'right' }}><input className="input sm" inputMode="decimal" style={{ width: 90, textAlign: 'right' }} value={v ?? N(r.rate)} onChange={(e) => setEd((x) => ({ ...x, [r.month]: e.target.value.replace(/[^\d.]/g, '') }))} /></td>
            <td style={{ textAlign: 'right' }}>{n0(r.batches)}</td>
            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{ch && <>
              <button type="button" className="btn sm" disabled={busy === r.month} onClick={() => save(r.month, v, false)}>只改以后的</button>{' '}
              {N(r.batches) > 0 && <ConfirmBtn className="btn sm primary" disabled={busy === r.month} risk="yellow" okText="一起换" title={`${r.month} 的 ${n0(r.batches)} 批一起换成 ${v}？`}
                body={`这 ${n0(r.batches)} 批的汇率从 ${n0(r.rate)} 换成 ${v}，每片运费按同样比例跟着变，这些型号的到岸成本、毛利都会变。\n在入库单里确认过成本的批次不动。`} onOk={() => save(r.month, v, true)}>连批次一起换</ConfirmBtn>}</>}</td></tr>); })}
          <tr><td><input className="input sm mono" placeholder="2027-01" style={{ width: 100 }} value={add.m} onChange={(e) => setAdd({ ...add, m: e.target.value.trim() })} /></td>
            <td style={{ textAlign: 'right' }}><input className="input sm" inputMode="decimal" placeholder="汇率" style={{ width: 90, textAlign: 'right' }} value={add.v} onChange={(e) => setAdd({ ...add, v: e.target.value.replace(/[^\d.]/g, '') })} /></td>
            <td /><td style={{ textAlign: 'right' }}><button type="button" className="btn sm" disabled={!/^\d{4}-\d{2}$/.test(add.m) || !Number(add.v) || busy === add.m} title="月份写成 2027-01，再填汇率" onClick={() => save(add.m, add.v, false)}>＋ 加一个月</button></td></tr>
        </tbody></table>
      {!rows && <div className="small muted">读取中…</div>}
    </Modal>}
  </>);
}
