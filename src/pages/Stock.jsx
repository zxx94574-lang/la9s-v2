import { prodHit } from '../lib/compat.js';
import SumBar from '../components/SumBar.jsx';
import { hasAny, can } from '../lib/domain.js';
import StockSheet from '../components/StockSheet.jsx';
import { NewInTag } from './Arrivals.jsx';
import React, { useEffect, useMemo, useState } from 'react';
import { q } from '../db/client.js';
import * as Q from '../db/queries.js';
import { useApp, useData, Shared, Pill } from '../components/ui.jsx';
import Grid from '../components/Grid.jsx';
import { qty } from '../lib/format.js';
import { ModelLink } from '../components/Archives.jsx';

import { HoldsCard, FreezeModal } from '../components/Batch2.jsx';
import { hideQty, stockLevel } from '../lib/stockLevel.js';
import { CountTodo } from './Count.jsx';
export default function Stock() {
  const { org } = useApp();
  const { data } = useData(() => q(Q.stock, [org]), [org]);
  const [wh, setWh] = useState('local');
  const [text, setText] = useState(() => { try { const v = sessionStorage.getItem('la9s.stock.q'); sessionStorage.removeItem('la9s.stock.q'); return v || ''; } catch { return ''; } });
  // 智能搜索跳过来（已经在库存页也生效）
  useEffect(() => { const f = () => { try { const v = sessionStorage.getItem('la9s.stock.q'); sessionStorage.removeItem('la9s.stock.q'); if (v != null) setText(v); } catch { /* ignore */ } };
    window.addEventListener('la9s-stock-q', f); return () => window.removeEventListener('la9s-stock-q', f); }, []);
  const [pick, setPick] = useState(new Set()); const [freeze, setFreeze] = useState(null);
  const { role, go } = useApp();
  const hq = hideQty(role); const [img, setImg] = useState(false);
  // 销售岗位：在途（即将到货）+「少量」的线
  const { data: lv } = useData(() => (hq ? Promise.all([
    q(`select product_id, coalesce(sum(remaining - fob_remaining), 0)::int as r from app.v_in_transit group by product_id`).catch(() => []),
    q(`select value from app.org_settings where org_id = $1 and key = 'guest_rules'`, [org]).catch(() => []),
  ]).then(([t, g]) => ({ tr: Object.fromEntries(t.map((x) => [x.product_id, x.r])), low: Number(g[0]?.value?.low) || 50 })) : Promise.resolve(null)), [hq, org]);
  const lvOf = (r) => stockLevel(r.qty_available, lv?.tr?.[r.product_id], lv?.low);
  const [sf, setSf] = useState('');   // 11-25 顶上小总览点了筛：预占的 / 断货的
  const rows0 = useMemo(() => (data || []).filter((r) => (wh === 'all' || (wh === 'local' ? r.warehouse_kind === 'local' : r.warehouse_kind !== 'local'))
    && (!text || prodHit({ ...r, model: [r.model, r.category, r.bin].join('|') }, text))), [data, wh, text]);
  const nLv = (ks) => { const m = {}; rows0.forEach((r) => { m[r.product_id] = (m[r.product_id] || 0) + Math.max(0, Number(r.qty_available) || 0); }); return Object.entries(m).filter(([id, a]) => ks.includes(stockLevel(a, lv?.tr?.[id], lv?.low)[0])).length; };
  const SF0 = hq ? { soon: (r) => lvOf(r)[0] === 'soon', none: (r) => lvOf(r)[0] === 'none' } : {};
  const SF = { ...SF0, res: (r) => Number(r.qty_reserved) > 0, out: (r) => Number(r.qty_available) <= 0, ok: (r) => Number(r.qty_available) > 0 };
  const rows = useMemo(() => (sf ? rows0.filter(SF[sf]) : rows0), [rows0, sf]);   // eslint-disable-line react-hooks/exhaustive-deps
  const s0 = (f) => rows0.reduce((a, r) => a + Number(r[f]), 0);
  const s = (f) => rows.reduce((a, r) => a + Number(r[f]), 0);
  const LV_TONE = { green: 'green', amber: 'amber', blue: 'blue', red: 'red' };
  const cols = hq ? [
    { key: 'warehouse', label: '仓库', w: 70, render: (r) => <Pill tone={r.warehouse_kind === 'local' ? 'blue' : 'gray'}>{r.warehouse_name}</Pill> },
    { key: 'code', label: '编码', w: 64, render: (r) => <span className="mono">{r.code}</span> },
    { key: 'category', label: '种类', w: 100 },
    { key: 'model', label: '型号', w: 90, render: (r) => <ModelLink id={r.product_id} model={r.model} /> },
    { key: 'shared', label: '通用性', w: 160, render: (r) => <Shared list={r.shared_models} /> },
    { key: 'level', label: '有没有货', w: 90, value: (r) => lvOf(r)[1], render: (r) => { const l = lvOf(r); return <Pill tone={LV_TONE[l[2]]}>{l[1]}</Pill>; } },
  ] : [
    { key: 'warehouse', label: '仓库', w: 70, render: (r) => <Pill tone={r.warehouse_kind === 'local' ? 'blue' : 'gray'}>{r.warehouse_name}</Pill> },
    { key: 'bin', label: '库位 · 片数', w: 150, value: (r) => r.bins || r.bin || '', render: (r) => <span className="small row" style={{ gap: 4, flexWrap: 'wrap' }} data-tip={r.bins ? `放在：${r.bins}` : undefined}><b>{r.bins || r.bin || ''}</b><NewInTag productId={r.product_id} unbinned={r.unbinned} newIn={r.new_in} hide={hideQty(role)} /></span> },   // 11-25: 盘点 / 上架后的真实库位
    { key: 'code', label: '编码', w: 64, render: (r) => <span className="mono">{r.code}</span> },
    { key: 'category', label: '种类', w: 100 },
    { key: 'model', label: '型号', w: 90, render: (r) => <ModelLink id={r.product_id} model={r.model} /> },
    { key: 'shared', label: '通用性', w: 160, render: (r) => <Shared list={r.shared_models} /> },
    { key: 'qty_on_hand', label: '实存', w: 70, render: (r) => qty(r.qty_on_hand) },
    { key: 'qty_reserved', label: '预占', w: 70, render: (r) => (Number(r.qty_reserved) ? <b style={{ color: 'var(--amber)' }}>{qty(r.qty_reserved)}</b> : '0') },
    { key: 'qty_available', label: '可售', w: 70, render: (r) => <b style={{ color: Number(r.qty_available) <= 0 ? 'var(--red)' : '' }}>{qty(r.qty_available)}</b> },
  ];
  return (
    <>
      {img && <StockSheet rows={data || []} onClose={() => setImg(false)} />}
      <div className="xmod"><CountTodo go={go} /></div>
      <div className="pagehead"><div><div className="eyebrow">Stock</div><h1>库存</h1>
        <div className="sub">{hq ? '只显示有没有货：有货 / 少量 / 即将到货（在路上）/ 无货。要具体片数问仓库。' : '可售 = 实存 − 预占。'}{hq ? '' : '本地出货只用 LA / 9S；FOB、待检、报废仓永不自动参与匹配。库存变动只能由出库、退货检验、采购入库产生。'}</div></div>
        <div className="row">
          {can(role, 'stock_image') && <button type="button" className="btn primary" disabled={!data} onClick={() => setImg(true)}>🖼 库存清单出图</button>}
          <div className="seg">{[['local', 'LA + 9S 本地仓'], ['other', 'FOB / 待检 / 报废'], ['all', '全部']].map(([k, l]) => <button type="button" key={k} className={wh === k ? 'on' : ''} onClick={() => setWh(k)}>{l}</button>)}</div>
          <input className="in ph-search" style={{ width: 220 }} placeholder="⌕ 型号 / 编码 / 库位 / 通用型号" value={text} onChange={(e) => setText(e.target.value)} />{text && <button type="button" className="btn sm" onClick={() => setText('')}>清除筛选</button>}
        </div>
      </div>
      {hq ? <SumBar items={[
        { k: '可用机型', v: qty(nLv(['ok', 'low'])), unit: '个', sub: '现在有货', on: sf === 'ok', onClick: () => setSf(sf === 'ok' ? '' : 'ok') },
        { k: '即将到货', v: qty(nLv(['soon'])), unit: '个', sub: '现在没有，在路上', on: sf === 'soon', onClick: () => setSf(sf === 'soon' ? '' : 'soon') },
        { k: '无货', v: qty(nLv(['none'])), unit: '个', tone: nLv(['none']) ? 'red' : null, on: sf === 'none', onClick: () => setSf(sf === 'none' ? '' : 'none') },
      ]} /> : <SumBar items={[
        { k: '编码', v: qty(new Set(rows0.map((r) => r.product_id)).size), unit: '个', sub: `${rows0.length} 行（同一编码在几个仓算几行）` },
        { k: '实存', v: qty(s0('qty_on_hand')), unit: '片' },
        { k: '可售', v: qty(s0('qty_available')), unit: '片', sub: '实存 − 预占' },
        { k: '预占（已有单要走）', v: qty(s0('qty_reserved')), unit: '片', sub: `${rows0.filter(SF.res).length} 行`, tone: 'amber', on: sf === 'res', onClick: () => setSf(sf === 'res' ? '' : 'res') },
        { k: '可售为 0', v: qty(rows0.filter(SF.out).length), unit: '行', sub: '断货或全被预占', tone: rows0.some(SF.out) ? 'red' : null, on: sf === 'out', onClick: () => setSf(sf === 'out' ? '' : 'out') },
      ]} />}
      <HoldsCard />
      <div className="card">
        {hasAny(role, ['admin', 'manager']) && <div className="card-h"><h2>库存</h2><button type="button" className="btn sm soft-red" disabled={pick.size !== 1} title={pick.size === 1 ? '' : '先在下面勾选一行'} onClick={() => setFreeze(rows.find((r) => pick.has(r.stock_item_id)))}>⏸ 暂停出库（问题库存）</button></div>}
        {freeze && <FreezeModal row={freeze} onClose={() => { setFreeze(null); setPick(new Set()); }} />}
        <Grid id="stock" table="stock_items" pin="model" mFirst={hq ? ['category', 'level', 'warehouse'] : ['category', 'qty_available', 'qty_on_hand', 'warehouse', 'bin']} columns={cols} rows={rows} rowKey={(r) => r.stock_item_id} selectable={hasAny(role, ['admin', 'manager']) ? { selected: pick, onChange: setPick } : undefined} rowClass={(r) => (Number(r.qty_available) <= 0 ? 'warn' : '')}
          foot={hq ? { warehouse: `${rows.length} 行` } : { warehouse: `${rows.length} 行`, qty_on_hand: qty(s('qty_on_hand')), qty_reserved: qty(s('qty_reserved')), qty_available: qty(s('qty_available')) }} />
      </div>
    </>
  );
}
