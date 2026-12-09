import { ordersJump } from '../lib/dirWork.js';
// 物料档案 (点型号弹出; 订单里、物料与定价页都打开这一个, 以后档案怎么调各入口一起变).
// 员工: 基本信息 + 库存 + 这单客户档位的价. 中方 (see_cost):
//   分块 (Frank 11-11 206): ① 基本信息 ② 成本 (采购价 + 运费 = 到岸, 实际值 → 进位) ③ 利润 ④ 各档售价 ⑤ 采购批次 ⑥ 库存 ⑦ 修改记录
//   档案里直接改: 「✎ 修改」解锁一次 → 改几项 → 保存前列出 改前 → 改后 + 自检 (低于成本红 / 运费没填黄 / 档位倒挂黄 / 改动太大黄) → 确认后存 + 留记录, 自动锁回
import { hideQty, stockLevel } from '../lib/stockLevel.js';
import { sumMargin, MarginPill, MarginKpis, useMarginRules } from './Margin.jsx';
import React, { useState } from 'react';
import { ProductSales } from './SalesStats.jsx';
import { q, call } from '../db/client.js';
import { PoLink } from '../pages/Po.jsx';
import { TierPill, TierText, useApp, useData, Drawer, Pill, BigNum, DatePicker, Modal, Info, Bang, MoneyIn, ConfirmBtn } from './ui.jsx';
import { TIERS, can } from '../lib/domain.js';
import Grid from './Grid.jsx';
import { DealLink } from './Archives.jsx';
import { money, qty, dDate, dt, friendlyError, today } from '../lib/format.js';

const N = (v) => Number(v || 0);
const fromDeal0 = () => { const m = String(window.location.hash).match(/deal\/([0-9a-f-]{36})/); return m ? m[1] : null; };   // 343: 从哪张单点开的
const FEE = { S: 'fee_s', WHOLESALE: 'fee_a', RETAIL: 'fee_b', REPAIR: 'fee_c' };
const TIER_ORDER = ['S', 'WHOLESALE', 'RETAIL', 'REPAIR'];
const ceilTo = (v, s) => Math.ceil(v / s) * s;
const BIG_CHANGE = 0.2;   // 改动超过 20% 黄色提醒

// 成本口径 (和数据库 app.landed_cost / app.batch_freight 一致): 到岸 = 采购价折西法 + 每片运费, 向上进到 round_to; 批次每片运费 = 总运费 ÷ 总片数 向上进 50
export function costModel(p, ps, batches = []) {
  const rate = N(ps?.rmb_per_xof) || 0.0107, usd = N(ps?.xof_per_usd) || 600, step = N(ps?.round_to) || 100;
  const defFreight = p.freight_xof != null && p.freight_xof !== '' ? N(p.freight_xof) : null;
  const rmb = p.rmb_cost != null && p.rmb_cost !== '' ? N(p.rmb_cost) : null;
  const rawXof = rmb != null ? rmb / rate : null;
  const raw = rmb != null ? rawXof + (defFreight ?? 0) : null;
  const landed = raw != null ? ceilTo(raw, step) : null;
  const toXofNow = (b) => (b.currency === 'USD' ? N(b.unit_price) * usd : b.currency === 'XOF' ? N(b.unit_price) : N(b.unit_price) / rate);
  const toXofPaid = (b) => (b.currency !== 'XOF' && N(b.pay_rate) > 0 ? N(b.unit_price) * N(b.pay_rate) : 0);
  // 329: 按付款时实际汇率 和 按最新定价汇率 两种都算，取贵的（保守定价）
  const toXof = (b) => Math.max(toXofNow(b), toXofPaid(b));
  const bFreight = (b) => (N(b.freight_total) > 0 && N(b.freight_pieces) > 0 ? { v: ceilTo(N(b.freight_total) / N(b.freight_pieces), 50), how: 'batch' }
    : b.freight_xof != null ? { v: N(b.freight_xof), how: 'piece' } : defFreight != null ? { v: defFreight, how: 'default' } : { v: 0, how: 'none' });
  const bRaw = (b) => toXof(b) + bFreight(b).v;
  const bLanded = (b) => ceilTo(bRaw(b), step);
  const maxB = batches.length ? batches.reduce((m, b) => (bLanded(b) > bLanded(m) ? b : m), batches[0]) : null;
  return { rate, usd, step, defFreight, rmb, rawXof, raw, landed, toXof, toXofNow, toXofPaid, bFreight, bRaw, bLanded, maxB, maxCost: maxB ? bLanded(maxB) : null };
}

// 594：两种成本并排 —— 在库平均（财务口径：还在库的各批按片数加权）和 所有批次平均；下面表里是每一批的明细
function AvgCost({ batches, cm }) {
  if (!batches.length) return null;
  const wavg = (xs, w) => { const t = xs.reduce((a, b) => a + w(b), 0); return t > 0 ? xs.reduce((a, b) => a + cm.bRaw(b) * w(b), 0) / t : null; };
  const known = batches.some((b) => b.in_stock != null);
  const inQty = batches.reduce((a, b) => a + N(b.in_stock), 0);
  const avgIn = known ? wavg(batches, (b) => N(b.in_stock)) : null; const avgAll = wavg(batches, (b) => N(b.qty));
  const odd = batches.some((b) => b.currency === 'USD' && N(b.unit_price) > 1000);
  return (
    <div className="row small" style={{ gap: 14, flexWrap: 'wrap', margin: '4px 0 8px' }}>
      {avgIn != null && <span>在库平均成本 <b>{money(Math.round(avgIn))}</b> <span className="muted">/ 片（还在库的 {qty(inQty)} 片，各批按片数加权）</span></span>}
      {known && inQty === 0 && <span className="muted">这个编码现在没有库存</span>}
      {avgAll != null && <span className="muted">所有批次平均 {money(Math.round(avgAll))}</span>}
      {odd && <span className="pill red">有一批进价超过 1,000 美元，要核对</span>}
    </div>);
}

// 自检: 红 = 肯定有问题, 黄 = 可能有问题 (Frank 11-11 208 三色)
export function priceChecks(prices, cm, old = {}) {
  const out = [];
  const worst = Math.max(cm.landed ?? 0, cm.maxCost ?? 0) || null;
  if (cm.defFreight == null) out.push({ tone: 'amber', msg: '每片运费没填，成本里没算运费（不当 0 算）' });
  for (const t of TIER_ORDER) {
    const v = prices[t]; if (v == null || v === '') continue;
    if (worst != null && N(v) < worst) out.push({ tone: 'red', msg: `${TIERS[t]} ${money(v)} 低于成本 ${money(worst)}（实际 ${money(Math.round(Math.max(cm.raw ?? 0, cm.maxB ? cm.bRaw(cm.maxB) : 0)))}），会亏` });
    if (old[t] != null && N(old[t]) > 0 && Math.abs(N(v) - N(old[t])) / N(old[t]) > BIG_CHANGE) out.push({ tone: 'amber', msg: `${TIERS[t]} 从 ${money(old[t])} 改到 ${money(v)}，变动超过 ${BIG_CHANGE * 100}%` });
  }
  for (let i = 1; i < TIER_ORDER.length; i += 1) {
    const a = prices[TIER_ORDER[i - 1]], b = prices[TIER_ORDER[i]];
    if (a != null && b != null && a !== '' && b !== '' && N(b) < N(a)) out.push({ tone: 'amber', msg: `档位倒挂：${TIERS[TIER_ORDER[i]]} ${money(b)} 比 ${TIERS[TIER_ORDER[i - 1]]} ${money(a)} 还便宜` });
  }
  return out;
}

export default function ProductDrawer({ product, tier, onClose }) {
  const { org, role, toast, refresh, go, openArchive } = useApp();
  const seeAll = can(role, 'see_cost');
  const seeTier = can(role, 'see_tier_price');
  const [tick, setTick] = useState(0);
  const { data, error: loadErr } = useData(async () => {
    if (!product?.id) return null;
    const [[p], recent, batches, [ps], cats, hist, transit] = await Promise.all([
      // 589 (12-07)：不能写 p.*——服务器上成本列收回了（0115），整句会被数据库拒，档案就是空的。成本走 v_cost_products（能看成本的人才取）
      q(`select p.id, p.org_id, p.code, p.kingdee_code, p.category_id, p.model, p.shared_models, p.photo_path, p.active, p.created_at, p.brand, p.brand_group, p.bin_default, p.freight_xof, p.fee_s, p.fee_a, p.fee_b, p.fee_c,
           p.repair_bulk_discount, p.variant, p.kingdee_name, p.unify_code, p.unify_status, p.unify_note, ${seeAll ? 'vc.rmb_cost, vc.cost_owner, vc.cost_updated_at, vc.fob_rmb' : 'null::numeric as rmb_cost'}, c.name as category,
           coalesce((select jsonb_object_agg(pp.tier, jsonb_build_object('price', pp.price, 'locked', pp.locked)) from app.product_prices pp where pp.product_id = p.id and pp.currency = 'XOF'), '{}') as prices,
           (select string_agg(b.code || ' ' || i.qty, ' · ' order by i.qty desc) from app.bin_items i join app.bins b on b.id = i.bin_id where b.org_id = p.org_id and i.product_id = p.id and i.qty > 0) as bins_at,
           (select jsonb_build_object('no', c2.no, 'at', c2.closed_at, 'diff', d.diff) from app.count_diffs d join app.counts c2 on c2.id = d.count_id where d.product_id = p.id and c2.status = 'closed' order by c2.closed_at desc limit 1) as last_count,
           coalesce((select jsonb_agg(jsonb_build_object('warehouse', w.code, 'bin', s.bin, 'on_hand', s.qty_on_hand, 'reserved', s.qty_reserved) order by w.code)
             from app.stock_items s join app.warehouses w on w.id = s.warehouse_id where s.product_id = p.id), '[]') as stock
         from app.products p join app.categories c on c.id = p.category_id ${seeAll ? 'left join app.v_cost_products vc on vc.product_id = p.id' : ''} where p.id = $1`, [product.id]),
      seeAll ? q(`select d.biz_no, d.id as deal_id, cu.name as customer, cu.tier, dl.unit_price, dl.qty_supply, d.created_at
                  from app.deal_lines dl join app.deals d on d.id = dl.deal_id join app.customers cu on cu.id = d.customer_id
                  where dl.product_id = $1 and d.status in ('shipped','partial') order by d.created_at desc limit 8`, [product.id]) : [],
      seeAll ? q(`select * from app.product_batches where product_id = $1 order by ordered_on desc nulls last, created_at desc`, [product.id]) : [],
      seeAll ? q(`select * from app.price_settings where org_id = $1`, [org]) : [null],
      role === 'admin' ? q(`select id, name from app.categories where org_id = $1 order by sort, name`, [org]) : [],
      seeAll ? call(role, `select * from app.archive_history($1,'product',$2)`, [org, product.id]).catch(() => []) : [],
      ['admin', 'cn_support'].includes(role) ? q(`select * from app.v_in_transit where product_id = $1 and remaining > 0 order by eta nulls last`, [product.id]).catch(() => []) : [],   // 467: 在途数量只中方 + 国内采购看
    ]);
    // 594：每批还剩多少在库（先进先出倒推）→ 算在库平均成本
    const layers = seeAll && batches.length ? await q(`select id, in_stock from app.v_batch_layers_cn where product_id = $1`, [product.id]).catch(() => []) : [];
    const inStock = Object.fromEntries(layers.map((x) => [x.id, Number(x.in_stock || 0)]));
    return { p, recent, batches: batches.map((b) => ({ ...b, in_stock: inStock[b.id] ?? null })), cats, hist, transit, ps: ps || { rmb_per_xof: 0.0107, xof_per_usd: 600, round_to: 100 } };
  }, [product?.id, org, tick]);
  const [ed, setEd] = useState(null);       // 解锁后的草稿
  const [confirm, setConfirm] = useState(null);
  if (!product) return null;
  const p = data?.p || product;
  const stock = Array.isArray(p.stock) ? p.stock : [];
  const avail = stock.filter((s) => ['LA', '9S'].includes(s.warehouse)).reduce((a, s) => a + (N(s.on_hand) - N(s.reserved)), 0);
  const priceOf = (t) => { const v = p.prices?.[t]; return v == null ? null : typeof v === 'object' ? N(v.price) : N(v); };
  const lockedOf = (t) => !!(p.prices?.[t] && typeof p.prices[t] === 'object' && p.prices[t].locked);
  const canEdit = role === 'admin' && !!data;
  const changed = () => { setTick((x) => x + 1); refresh(); };

  const unlock = () => setEd({
    code: p.code || '', model: p.model || '', kingdee_name: p.kingdee_name || '', category_id: p.category_id, brand: p.brand || '', variant: p.variant || '', shared: (p.shared_models || []).join(' / '),
    rmb_cost: p.rmb_cost ?? '', freight_xof: p.freight_xof ?? '', fee_s: p.fee_s ?? '', fee_a: p.fee_a ?? '', fee_b: p.fee_b ?? '', fee_c: p.fee_c ?? '',
    prices: Object.fromEntries(TIER_ORDER.map((t) => [t, priceOf(t) ?? ''])),
  });
  // 保存前: 改前 → 改后 + 自检
  const review = () => {
    const rows = [];
    const cat = (id) => data.cats.find((c) => c.id === id)?.name || p.category;
    const cmp = (label, a, b, fmt = (x) => (x === '' || x == null ? '—' : String(x))) => { if (String(a ?? '') !== String(b ?? '')) rows.push([label, fmt(a), fmt(b)]); };
    cmp('编码', p.code || '', ed.code.trim()); cmp('型号', p.model || '', ed.model.trim()); cmp('金蝶名称', p.kingdee_name || '', ed.kingdee_name.trim());
    cmp('种类', p.category, cat(ed.category_id));
    cmp('品牌', p.brand || '', ed.brand); cmp('区分', p.variant || '', ed.variant); cmp('通用性', (p.shared_models || []).join(' / '), ed.shared);
    cmp('人民币成本', p.rmb_cost ?? '', ed.rmb_cost); cmp('每片运费', p.freight_xof ?? '', ed.freight_xof);
    for (const t of TIER_ORDER) cmp(`${TIERS[t]} 加价`, p[FEE[t]] ?? '', ed[FEE[t]]);
    for (const t of TIER_ORDER) cmp(`${TIERS[t]} 售价`, priceOf(t) ?? '', ed.prices[t], (x) => (x === '' || x == null ? '—' : money(x)));
    if (!rows.length) { setEd(null); return toast('没有改动，已锁回'); }
    const cm = costModel({ ...p, rmb_cost: ed.rmb_cost, freight_xof: ed.freight_xof }, data.ps, data.batches);
    // 售价: 手填的 = 一口价; 没手改的跟新公式 (到岸 + 加价)
    const next = Object.fromEntries(TIER_ORDER.map((t) => {
      const manual = String(ed.prices[t]) !== String(priceOf(t) ?? '');
      const formula = cm.landed != null && ed[FEE[t]] !== '' ? cm.landed + N(ed[FEE[t]]) : priceOf(t);
      return [t, manual ? ed.prices[t] : lockedOf(t) ? priceOf(t) : formula];
    }));
    const checks = priceChecks(next, cm, Object.fromEntries(TIER_ORDER.map((t) => [t, priceOf(t)])));
    if ((p.code || '') !== ed.code.trim()) checks.unshift({ tone: 'amber', msg: `编码从 ${p.code} 改成 ${ed.code.trim()}：金蝶里这个物料也要改成同一个编码，不然导入 / 对账对不上` });
    setConfirm({ rows, checks, next });
  };
  const save = async (reason) => {
    const { rows, checks } = confirm;
    try {
      const info = {};
      if ((p.code || '') !== ed.code.trim()) info.code = ed.code.trim();
      if ((p.model || '') !== ed.model.trim()) info.model = ed.model.trim();
      if ((p.kingdee_name || '') !== ed.kingdee_name.trim()) info.kingdee_name = ed.kingdee_name.trim();
      if (ed.category_id !== p.category_id) info.category_id = ed.category_id;
      if ((p.brand || '') !== ed.brand) info.brand = ed.brand;
      if ((p.variant || '') !== ed.variant) info.variant = ed.variant;
      if ((p.shared_models || []).join(' / ') !== ed.shared) info.shared_models = ed.shared.split(/[/,，、]/).map((x) => x.trim()).filter(Boolean);
      if (Object.keys(info).length) await call(role, `select app.edit_product_info($1,$2)`, [p.id, JSON.stringify(info)]);
      const costKeys = ['rmb_cost', 'freight_xof', 'fee_s', 'fee_a', 'fee_b', 'fee_c'];
      if (costKeys.some((k) => String(p[k] ?? '') !== String(ed[k] ?? ''))) {
        const nn = (k) => (ed[k] === '' ? null : Number(ed[k]));
        await call(role, `select app.set_product_cost($1,$2,$3,$4,$5,$6,$7)`, [p.id, nn('rmb_cost'), nn('freight_xof'), nn('fee_s'), nn('fee_a'), nn('fee_b'), nn('fee_c')]);
      }
      for (const t of TIER_ORDER) {
        if (String(ed.prices[t]) !== String(priceOf(t) ?? '') && ed.prices[t] !== '') await call(role, `select app.set_tier_price($1,$2,$3,true)`, [p.id, t, Number(ed.prices[t])]);
      }
      await call(role, `select app.log_archive_edit($1,'product',$2,$3,$4,$5)`, [org, p.id, JSON.stringify(Object.fromEntries(rows.map(([l, a, b]) => [l, [a, b]]))), JSON.stringify(checks.map((c) => `${c.tone === 'red' ? '红' : '黄'}：${c.msg}`)), reason || null]);
      toast(`已保存 ${rows.length} 项，档案已锁回`); setConfirm(null); setEd(null); changed();
    } catch (e) { toast(friendlyError(e), 'err'); }
  };

  return (
    <Drawer title={<span>{p.model} <span className="muted small mono">{p.code}</span></span>} onClose={onClose}
      actions={canEdit && seeAll ? (ed ? <><button type="button" className="btn sm" onClick={() => setEd(null)}>取消修改</button><button type="button" className="btn sm primary" onClick={review}>保存修改…</button></>
        : <button type="button" className="btn sm" onClick={unlock} title="解锁后可以在档案里直接改；保存前会列出改了什么并自检">✎ 修改</button>) : null}>
      <div className="stack" style={{ gap: 12 }}>
        {loadErr && <div className="banner">档案没取到：{friendlyError(loadErr)}。刷新再试；还不行把这句话发给 Claude。</div>}
        {ed && <div className="banner info">已解锁：改完点右上角「保存修改…」，会先列出改了什么、做自检，确认后才存；存完自动锁回。</div>}
        {/* ① 基本信息 */}
        <section className="pd-sec">
          <div className="pd-h">① 基本信息</div>
          {ed ? (
            <div className="pd-form">
              <label>编码<input className="in mono" value={ed.code} onChange={(e) => setEd({ ...ed, code: e.target.value.toUpperCase().replace(/\s/g, '') })} /></label>
              <label>型号<input className="in" value={ed.model} onChange={(e) => setEd({ ...ed, model: e.target.value.toUpperCase() })} /></label>
              <label>种类<select className="in" value={ed.category_id} onChange={(e) => setEd({ ...ed, category_id: e.target.value })}>{data.cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
              <label>品牌<input className="in" value={ed.brand} onChange={(e) => setEd({ ...ed, brand: e.target.value.toUpperCase() })} placeholder="TECNO / ITEL / SS…" /></label>
              <label>区分<input className="in" value={ed.variant} onChange={(e) => setEd({ ...ed, variant: e.target.value })} /></label>
              <label className="wide">金蝶名称<input className="in" value={ed.kingdee_name} onChange={(e) => setEd({ ...ed, kingdee_name: e.target.value })} /></label>
              <label className="wide">通用性（用 / 隔开）<input className="in" value={ed.shared} onChange={(e) => setEd({ ...ed, shared: e.target.value.toUpperCase() })} /></label>
            </div>
          ) : (
            <div className="kv">
              <div><div className="k">种类</div><div className="v">{p.category}</div></div>
              <div><div className="k">品牌 / 区分</div><div className="v">{p.brand || '—'}{p.variant ? ` · ${p.variant}` : ''}</div></div>
              <div><div className="k">金蝶名称</div><div className="v small">{p.kingdee_name || '—'}</div></div>
              <div><div className="k">通用性</div><div className="v">{(p.shared_models || []).length ? (p.shared_models || []).join(' / ') : '—'}</div></div>
            </div>
          )}
        </section>
        {seeAll && data ? <CostBlocks p={p} ps={data.ps} batches={data.batches} tier={tier} priceOf={priceOf} lockedOf={lockedOf} ed={ed} setEd={setEd}
          onChanged={changed} toast={toast} role={role} />
          : seeTier && tier ? (
            <section className="pd-sec"><div className="kv"><div><div className="k">本单客户档位价 <TierPill tier={tier} /></div><div className="v" style={{ fontSize: 18 }}>{priceOf(tier) != null ? `${money(priceOf(tier))} XOF` : <Pill tone="amber">没定价，等中方</Pill>}</div></div></div></section>
          ) : <div className="hint">价格只有中方看得到。</div>}
        {/* ⑥ 库存 —— 12-04 Frank：销售岗位只看有没有货 + 预计哪天到 */}
        {hideQty(role) ? <section className="pd-sec">
          <div className="pd-h">⑥ 库存 {(() => { const tr = (data?.transit || []).reduce((x, t) => x + N(t.remaining) - N(t.fob_remaining), 0); const l = stockLevel(avail, tr); return <span className={`pill ${l[2]}`}>{l[1]}</span>; })()}</div>
          {(data?.transit || []).some((t) => N(t.remaining) - N(t.fob_remaining) > 0) && <div className="small"><span className="muted">在路上，预计到：</span>{(data.transit || []).filter((t) => N(t.remaining) - N(t.fob_remaining) > 0).map((t) => dDate(t.eta) || '日期未定').join('、')}</div>}
        </section> : <section className="pd-sec">
          <div className="pd-h">⑥ 库存 <span className="muted small">LA / 9S 可售 <b>{qty(avail)}</b></span></div>
          <div className="small" style={{ margin: '2px 0 6px' }}><span className="muted">放在：</span><b className="mono">{data?.p?.bins_at || '还没上架到库位'}</b>{data?.p?.last_count && <span className="muted">　上次盘点 {data.p.last_count.no}{Number(data.p.last_count.diff) ? `，系统比实物${Number(data.p.last_count.diff) > 0 ? '多' : '少'} ${qty(Math.abs(Number(data.p.last_count.diff)))} 片` : '，对上了'}</span>}</div>
          <Grid id="pd-stock" compactTools rows={stock} rowKey={(x) => x.warehouse + (x.bin || '')} empty="没有库存记录" columns={[
            { key: 'warehouse', label: '仓库', w: 100 }, { key: 'bin', label: '库位', w: 90, render: (x) => <span className="mono">{x.bin || ''}</span> },
            { key: 'on_hand', label: '实存', w: 90, type: 'number', render: (x) => qty(x.on_hand) }, { key: 'reserved', label: '预占', w: 90, type: 'number', render: (x) => qty(x.reserved) },
            { key: 'avail', label: '可售', w: 90, type: 'number', value: (x) => N(x.on_hand) - N(x.reserved), render: (x) => <b>{qty(N(x.on_hand) - N(x.reserved))}</b> }]} />
          {data?.transit?.length > 0 && <>
            <div className="pd-h" style={{ marginTop: 10 }}>在途 <span className="muted small">本地 <b>{qty(data.transit.reduce((a, t) => a + N(t.remaining) - N(t.fob_remaining), 0))}</b> · FOB <b>{qty(data.transit.reduce((a, t) => a + N(t.fob_remaining), 0))}</b>（FOB 的到了也不进本地可售）</span></div>
            <Grid id="pd-transit" noTools rows={data.transit} rowKey={(t) => t.po_id} columns={[
              { key: 'po_no', label: '采购单', w: 170, render: (t) => <PoLink id={t.po_id} no={t.po_no} /> },
              { key: 'purpose', label: '用途', w: 80, value: (t) => (t.purpose === 'fob' ? 'FOB' : '本地') },
              { key: 'remaining', label: '在途', w: 80, type: 'number', render: (t) => <b>{qty(t.remaining)}</b> },
              { key: 'eta', label: '预计到', w: 100, render: (t) => dDate(t.eta) }]} />
          </>}
        </section>}
        {seeAll && data?.recent?.length > 0 && (
          <section className="pd-sec">
            <div className="pd-h row" style={{ gap: 8 }}>最近成交（出库）<span className="grow" /><button type="button" className="linkbtn small" data-tip="去订单总览，自动筛这个机型" onClick={() => ordersJump(go, { model: data.p?.model || product.model }, openArchive)}>看这个机型的全部订单 ↗</button></div>
            <Grid id="pd-recent" compactTools rows={[...data.recent].sort((x, y) => (y.deal_id === fromDeal0()) - (x.deal_id === fromDeal0()))} rowKey={(x) => String(x.created_at) + x.customer + x.qty_supply} columns={[
              { key: 'biz_no', label: '订单', w: 190, value: (x) => x.biz_no, render: (x) => <>{x.deal_id === fromDeal0() && <span className="pill blue" style={{ marginRight: 4 }}>本单</span>}<DealLink id={x.deal_id} no={x.biz_no} /></> },
              { key: 'created_at', label: '日期', w: 110, value: (x) => dDate(x.created_at) }, { key: 'customer', label: '客户', w: 170 },
              { key: 'tier', label: '档', w: 110, value: (x) => TIERS[x.tier] || '', render: (x) => <TierPill tier={x.tier} /> },
              { key: 'qty_supply', label: '数量', w: 90, type: 'number', render: (x) => qty(x.qty_supply) }, { key: 'unit_price', label: '单价', w: 100, type: 'number', render: (x) => money(x.unit_price) }]} />
          </section>
        )}
        {product?.id && role !== 'picker' && <ProductSales productId={product.id} />}
        {role === 'admin' && product?.id && <ProductMargin productId={product.id} />}
        {seeAll && data && <HistoryBlock hist={data.hist} />}
      </div>
      {confirm && <ConfirmEdit c={confirm} onBack={() => setConfirm(null)} onSave={save} />}
    </Drawer>
  );
}

// 保存前确认: 改前 → 改后 + 自检; 有红色的必须写原因
export function ConfirmEdit({ c, onBack, onSave, title = '确认修改档案' }) {
  const [reason, setReason] = useState('');
  const red = c.checks.some((x) => x.tone === 'red');
  return (
    <Modal title={title} onClose={onBack}
      footer={<><button type="button" className="btn" onClick={onBack}>回去再改</button><span className="grow" />{red && !reason.trim() && <span className="why">有红色报警，写原因才能存</span>}
        <button type="button" className="btn primary" disabled={red && !reason.trim()} onClick={() => onSave(reason.trim())}>确认保存</button></>}>
      <div className="stack">
        <table className="t"><thead><tr><th>项目</th><th>改前</th><th>改后</th></tr></thead>
          <tbody>{c.rows.map(([l, a, b]) => <tr key={l}><td><TierText>{l}</TierText></td><td className="muted"><TierText>{a}</TierText></td><td><b><TierText>{b}</TierText></b></td></tr>)}</tbody></table>
        <div className="pd-h">自检 {c.checks.length === 0 && <span className="pill green">没发现问题</span>}</div>
        {c.checks.map((x, i) => <div key={i} className={`pill ${x.tone}`} style={{ display: 'block', whiteSpace: 'normal' }}>{x.tone === 'red' ? '✕ ' : '⚠ '}<TierText>{x.msg}</TierText></div>)}
        <label className="field"><span>原因{red ? '（必填）' : '（可不填）'}</span><input className="in" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="例如 新批次到货，成本变了" /></label>
      </div>
    </Modal>
  );
}

export function HistoryBlock({ hist, title = '⑦ 修改记录' }) {
  const [all, setAll] = useState(false);
  const rows = (hist || []).filter((h) => h.action === 'archive_edit' || h.action === 'save_product_batch');
  const shown = all ? rows : rows.slice(0, 5);
  return (
    <section className="pd-sec">
      <div className="pd-h">{title} <span className="muted small">{rows.length} 次</span></div>
      {rows.length === 0 ? <div className="muted small">还没有修改记录</div> : (
        <div className="stack" style={{ gap: 6 }}>
          {shown.map((h, i) => (
            <div key={i} className="hist-row">
              <div className="small muted">{dt(h.at)} · <b>{h.by_name}</b>{h.detail?.reason ? ` · 原因：${h.detail.reason}` : ''}</div>
              {h.action === 'save_product_batch' ? <div className="small">记了一批采购 {h.detail?.po_no || ''}</div>
                : Object.entries(h.detail?.changes || {}).map(([k, [a, b]]) => <div key={k} className="small">{k}：<span className="muted">{a}</span> → <b>{b}</b></div>)}
              {(h.detail?.warnings || []).map((w, j) => <div key={j} className={`small ${w.startsWith('红') ? 'red-t2' : 'amber-t'}`}>{w}</div>)}
            </div>
          ))}
          {rows.length > 5 && <button type="button" className="btn sm ghost" onClick={() => setAll(!all)}>{all ? '收起' : `看全部 ${rows.length} 次`}</button>}
        </div>
      )}
    </section>
  );
}

function CostBlocks({ p, ps, batches, tier, priceOf, lockedOf, ed, setEd, onChanged, toast, role }) {
  const cm = costModel(ed ? { ...p, rmb_cost: ed.rmb_cost, freight_xof: ed.freight_xof } : p, ps, batches);
  const { rate, usd, rmb, rawXof, raw, landed, defFreight, maxB, maxCost } = cm;
  const worst = Math.max(landed ?? 0, maxCost ?? 0) || null;
  const floor = priceOf('S');
  const floorLoss = floor != null && worst != null && floor < worst;
  const [adding, setAdding] = useState(null);
  const [bsel, setBsel] = useState(new Set());
  const numIn = (k, w = 90) => <MoneyIn className="in sm" inputMode="decimal" style={{ width: w }} value={ed[k]} onChange={(e) => setEd({ ...ed, [k]: e.target.value.replace(/[^\d.]/g, '') })} />;

  return (
    <>
      {/* ② 成本 */}
      <section className="pd-sec">
        <div className="pd-h">② 成本 <Info>到岸成本 = 人民币采购价 ÷ 汇率 + 每片运费，向上进到 {cm.step}（417 → 500）。批次运费 = 这批总运费 ÷ 总片数，每片向上进 50。</Info></div>
        {ed && (
          <div className="pd-form">
            <label>人民币成本 ¥{numIn('rmb_cost')}</label>
            <label>每片运费 XOF{numIn('freight_xof')}</label>
          </div>
        )}
        <div className="pd-sum">
          <div><div className="k">到岸成本</div><BigNum size={24}>{landed != null ? <>{money(landed)} <small>XOF</small></> : <span className="muted">缺成本</span>}</BigNum>
            <div className="small muted">{rmb != null ? <>¥{rmb} ÷ {rate} ≈ {money(Math.round(rawXof))} + 运费 {defFreight != null ? money(defFreight) : <span className="pill amber">没填</span>}</> : '去「物料与定价」填人民币成本'}</div>
            {raw != null && <div className="small">实际 <b>{money(Math.round(raw))}</b> → 进到 <b>{money(landed)}</b>（+{money(landed - Math.round(raw))}）</div>}</div>
          <div><div className="k">最低底价（S 档）</div><BigNum size={24} style={{ color: floorLoss ? 'var(--red)' : undefined }}>{floor != null ? <>{money(floor)} <small>XOF</small></> : <span className="muted">没定价</span>}</BigNum>
            <div className="small muted">{floor != null && landed != null ? <>比成本多赚 <b>{money(floor - landed)}</b>{floorLoss ? '，但低于最贵一批成本，会亏' : ''}</> : ''}</div></div>
          <div><div className="k">最贵一批成本</div><BigNum size={24}>{maxCost != null ? <>{money(maxCost)} <small>XOF</small></> : <span className="muted">没有批次</span>}</BigNum>
            <div className="small muted">{maxB ? <>{maxB.po_no || '手录'} · {dDate(maxB.ordered_on) || ''} · 实际 {money(Math.round(cm.bRaw(maxB)))}{cm.bFreight(maxB).how === 'none' && <span className="pill amber">运费没填</span>}</> : '下面「采购批次」里加'}</div></div>
        </div>
        {defFreight == null && <div className="pill amber" style={{ display: 'block', whiteSpace: 'normal', marginTop: 6 }}>⚠ 每片运费没填：成本里没算运费，售价可能偏低</div>}
        {floorLoss && <div className="pill red" style={{ display: 'block', whiteSpace: 'normal', marginTop: 6 }}>✕ S 档价 {money(floor)} 低于最贵一批的成本 {money(worst)}：按这批货卖会亏</div>}
      </section>

      {/* ③ 利润 */}
      <section className="pd-sec">
        <div className="pd-h">③ 各档利润与加价 <Info>利润 = 售价 − 到岸成本；括号里是按最贵一批算。加价率 = 利润 ÷ 成本（定价用）；毛利率 = 利润 ÷ 售价（和订单、看板、金蝶同一个口径）</Info></div>
        <table className="t"><thead><tr><th>档位</th><th style={{ textAlign: 'right' }}>加价（FEE）</th><th style={{ textAlign: 'right' }}>利润</th><th style={{ textAlign: 'right' }}>加价率</th><th style={{ textAlign: 'right' }}>毛利率</th></tr></thead>
          <tbody>{TIER_ORDER.map((t) => {
            const pr = priceOf(t); const prof = pr != null && landed != null ? pr - landed : null; const profW = pr != null && maxCost != null ? pr - maxCost : null;
            return (<tr key={t} className={tier === t ? 'pd-cur' : ''}><td><TierPill tier={t} />{tier === t ? ' ← 本单' : ''}</td>
              <td style={{ textAlign: 'right' }}>{ed ? numIn(FEE[t], 80) : p[FEE[t]] != null ? money(p[FEE[t]]) : '—'}</td>
              <td style={{ textAlign: 'right' }}>{prof != null ? <b className={prof < 0 ? 'red-t2' : ''}>{money(prof)}</b> : '—'}{profW != null && profW !== prof && <span className={`small ${profW < 0 ? 'red-t2' : 'muted'}`}>（{money(profW)}）</span>}</td>
              <td style={{ textAlign: 'right' }}>{prof != null && landed ? `${(prof / landed * 100).toFixed(1)}%` : '—'}</td>
              <td style={{ textAlign: 'right' }}>{prof != null && pr ? `${(prof / pr * 100).toFixed(1)}%` : '—'}</td></tr>);
          })}</tbody></table>
      </section>

      {/* ④ 各档售价 */}
      <section className="pd-sec">
        <div className="pd-h">④ 各档售价 <Info>= 到岸成本 + 加价；🔒 = 一口价，不跟成本变。解锁后直接填售价 = 锁成一口价。</Info></div>
        <table className="t"><thead><tr>{TIER_ORDER.map((t) => <th key={t} style={{ textAlign: 'right' }}><TierPill tier={t} />{tier === t ? ' ←本单' : ''}</th>)}</tr></thead>
          <tbody><tr>{TIER_ORDER.map((t) => <td key={t} style={{ textAlign: 'right', fontWeight: tier === t ? 700 : 400, fontSize: 16 }}>
            {ed ? <MoneyIn className="in sm" inputMode="decimal" style={{ width: 90, textAlign: 'right' }} value={ed.prices[t]} onChange={(e) => setEd({ ...ed, prices: { ...ed.prices, [t]: e.target.value.replace(/[^\d.]/g, '') } })} />
              : priceOf(t) != null ? <>{lockedOf(t) && '🔒 '}{money(priceOf(t))}{worst != null && priceOf(t) < worst && <Bang tone="red">{`低于最贵一批的到岸成本：成本 ${money(worst)}，这个价 ${money(priceOf(t))}，每片低 ${money(worst - priceOf(t))}`}</Bang>}</> : <span className="muted">没定价</span>}</td>)}</tr></tbody></table>
        <div className="small muted" style={{ marginTop: 4 }}>{p.cost_updated_at ? `成本更新 ${dDate(p.cost_updated_at)} · ` : ''}汇率 1 XOF = {rate} RMB · 1 USD = {money(usd)} XOF（在「物料与定价 → 汇率与取整」改）</div>
      </section>

      {/* ⑤ 采购批次 */}
      <section className="pd-sec">
        <div className="pd-h row between"><span>⑤ 采购批次 <Info>每批单价按最新汇率折成西法（金蝶采购单是美元）；每片运费 = 这批总运费 ÷ 总片数，向上进 50</Info></span>
          {role === 'admin' && !adding && <button type="button" className="btn sm" onClick={() => setAdding({ po_no: '', ordered_on: today(), qty: '', currency: 'CNY', unit_price: '', freight_total: '', freight_pieces: '' })}>＋ 加一批</button>}</div>
        <AvgCost batches={batches} cm={cm} />
        {adding && <div className="tscroll"><table className="t"><tbody><BatchForm p={p} f={adding} setF={setAdding} role={role} toast={toast} onDone={() => { setAdding(null); onChanged(); }} /></tbody></table></div>}
        {role === 'admin' && batches.length > 0 && <div className="row" style={{ gap: 6, margin: '6px 0' }}>
          <button type="button" className="btn sm" disabled={bsel.size !== 1} title={bsel.size === 1 ? '' : '先勾选一批'} onClick={() => { const b = batches.find((x) => bsel.has(x.id)); setAdding({ ...b, id: b.id, freight_total: b.freight_total ?? '', freight_pieces: b.freight_pieces ?? '', pay_rate: b.pay_rate ?? '', unit_price: String(b.unit_price), qty: String(b.qty) }); }}>改这批（运费 / 汇率）</button>
          <ConfirmBtn className="btn sm soft-red" disabled={bsel.size !== 1} tip={bsel.size === 1 ? '' : '先勾选一批'} title="删掉这一批采购记录？" body={'删了找不回来。这个型号的到岸成本会按剩下的批次重新算，挂牌价可能跟着变。'} okText="确认删掉" risk="red" onOk={async () => { const b = batches.find((x) => bsel.has(x.id)); try { await call(role, `select app.delete_product_batch($1)`, [b.id]); toast('已删掉这批'); setBsel(new Set()); onChanged(); } catch (e) { toast(friendlyError(e), 'err'); } }}>删掉这批</ConfirmBtn>
          <span className="small muted">默认按日期，最新的在最上面</span></div>}
        <Grid id="pd-batches" compactTools rows={[...batches].sort((a, b) => String(dDate(b.ordered_on) || '').localeCompare(String(dDate(a.ordered_on) || '')))} empty="还没有批次。点「＋ 加一批」，或在「数据导入 → 采购批次」导金蝶采购订单。"
          selectable={role === 'admin' ? { selected: bsel, onChange: setBsel } : undefined} rowClass={(b) => (maxB && b.id === maxB.id && batches.length > 1 ? 'pd-max' : '')} columns={[
            { key: 'po_no', label: '采购单号', w: 170, value: (b) => b.po_no || '', render: (b) => <span className="mono">{b.po_no ? <button type="button" className="linkbtn" title="看这张采购单的货卖了多少、赚了多少" onClick={() => { try { localStorage.setItem('la9s.poProfit', b.po_no); } catch { /* */ } window.location.hash = '#/poprofit'; }}>{b.po_no}</button> : '—'}{b.source === 'kingdee' && <span className="muted small"> 金蝶</span>}</span> },
            { key: 'ordered_on', label: '日期', w: 110, value: (b) => dDate(b.ordered_on) || '' },
            { key: 'qty', label: '数量', w: 90, type: 'number', render: (b) => qty(b.qty) },
            { key: 'in_stock', label: '还在库', w: 90, type: 'number', value: (b) => (b.in_stock == null ? null : N(b.in_stock)), render: (b) => (b.in_stock == null ? '' : N(b.in_stock) > 0 ? <b>{qty(b.in_stock)}</b> : <span className="muted">卖完</span>) },
            { key: 'unit_price', label: '采购单价', w: 110, value: (b) => N(b.unit_price), type: 'number', render: (b) => { const us = batches.filter((x) => x.currency === b.currency && N(x.unit_price) > 0 && x.po_no !== '期初估价').map((x) => N(x.unit_price)).sort((p, q) => p - q); const mid = us.length > 1 ? us[Math.floor((us.length - 1) / 2)] : 0; const u = N(b.unit_price);
              return <>{b.currency === 'USD' ? '$' : b.currency === 'CNY' ? '¥' : ''}{+u.toFixed(b.currency === 'USD' ? 4 : 2)}{mid > 0 && u >= mid * 2 && u - mid >= 1 && <span className="pill amber" title={`这个编码别的批次中间价 ${mid.toFixed(2)}，这批高出一倍以上：核对是不是录错`}>偏高</span>}{u === 0 && <span className="pill red">没进价</span>}</>; } },
            { key: 'pay_rate', label: '付款汇率', w: 110, type: 'number', value: (b) => N(b.pay_rate) || null, render: (b) => (b.currency === 'XOF' ? '—' : N(b.pay_rate) > 0 ? <span title={`1 ${b.currency} = ${b.pay_rate} XOF（付这批货款时的实际汇率）`}>{+N(b.pay_rate).toFixed(2)}</span> : <span className="pill amber" title="没填就只按最新定价汇率算">没填</span>) },
            { key: 'xof', label: '折合 XOF', w: 130, type: 'number', value: (b) => Math.round(cm.toXof(b)), render: (b) => { const now = cm.toXofNow(b), paid = cm.toXofPaid(b); return <span title={`按最新汇率 ${money(Math.round(now))}${paid ? ` · 按付款汇率 ${money(Math.round(paid))}` : ''}，取贵的`}>{money(Math.round(cm.toXof(b)))}{paid > 0 && <span className="small muted"> {paid >= now ? '付款价' : '新汇率'}</span>}</span>; } },
            { key: 'freight', label: '每片运费', w: 110, type: 'number', value: (b) => cm.bFreight(b).v, render: (b) => { const fr = cm.bFreight(b); return fr.how === 'none' ? <span className="pill amber">没填</span> : <span title={fr.how === 'batch' ? `${money(b.freight_total)} ÷ ${qty(b.freight_pieces)} 片 → 进到 ${money(fr.v)}` : ''}>{money(fr.v)}{fr.how === 'default' && <span className="small muted"> 默认</span>}</span>; } },
            { key: 'landed', label: '到岸', w: 130, type: 'number', value: (b) => cm.bLanded(b), render: (b) => <><b>{money(cm.bLanded(b))}</b> <span className="small muted">实际 {money(Math.round(cm.bRaw(b)))}</span>{maxB && b.id === maxB.id && batches.length > 1 && <span className="small red-t2"> 最贵</span>}</> },
            { key: 'delta', label: '比当前成本', w: 110, type: 'number', value: (b) => (landed != null ? cm.bLanded(b) - landed : null), render: (b) => { const d = landed != null ? cm.bLanded(b) - landed : null; return <span className={d > 0 ? 'red-t2' : d < 0 ? 'green-t2' : ''}>{d == null ? '—' : d === 0 ? '持平' : `${d > 0 ? '+' : ''}${money(d)}`}</span>; } },
          ]} />
      </section>
    </>
  );
}

function BatchForm({ p, f, setF, role, toast, onDone }) {
  const set = (k) => (e) => setF({ ...f, [k]: typeof e === 'string' ? e : e.target.value });
  const num = (k, re = /[^\d.]/g) => (e) => setF({ ...f, [k]: e.target.value.replace(re, '') });
  const per = N(f.freight_total) > 0 && N(f.freight_pieces) > 0 ? ceilTo(N(f.freight_total) / N(f.freight_pieces), 50) : null;
  const save = async () => {
    const payload = { po_no: f.po_no, ordered_on: f.ordered_on ? String(f.ordered_on).slice(0, 10) : '', qty: Number(f.qty), currency: f.currency, unit_price: Number(f.unit_price),
      freight_xof: f.freight_xof === '' || f.freight_xof == null ? null : Number(f.freight_xof), freight_total: f.freight_total === '' ? null : Number(f.freight_total), freight_pieces: f.freight_pieces === '' ? null : Number(f.freight_pieces), note: f.note || '', pay_rate: f.pay_rate === '' || f.pay_rate == null ? null : Number(f.pay_rate) };
    try { await call(role, `select app.save_product_batch($1,$2,$3)`, [p.id, f.id || null, JSON.stringify(payload)]); toast(f.id ? '这批已更新' : '这批已记下'); onDone(); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <tr className="pd-add">
      <td><input className="in sm" value={f.po_no || ''} onChange={set('po_no')} placeholder="PO…" /></td>
      <td><DatePicker value={f.ordered_on ? String(f.ordered_on).slice(0, 10) : ''} onChange={set('ordered_on')} /></td>
      <td><MoneyIn className="in sm" inputMode="numeric" value={f.qty} onChange={num('qty', /\D/g)} style={{ width: 70 }} /></td>
      <td><span className="row" style={{ gap: 4 }}><select className="in sm" value={f.currency} onChange={set('currency')}><option value="CNY">¥</option><option value="USD">$</option><option value="XOF">XOF</option></select>
        <MoneyIn className="in sm" inputMode="decimal" value={f.unit_price} onChange={num('unit_price')} style={{ width: 80 }} /></span></td>
      <td>{f.currency !== 'XOF' && <MoneyIn className="in sm" inputMode="decimal" value={f.pay_rate ?? ''} onChange={num('pay_rate')} placeholder={`1 ${f.currency} = ? XOF`} title="付这批货款时的实际汇率；不知道就空着" style={{ width: 96 }} />}</td>
      <td colSpan={3}><span className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
        <MoneyIn className="in sm" inputMode="decimal" value={f.freight_total} onChange={num('freight_total')} placeholder="这批总运费" style={{ width: 100 }} />÷
        <MoneyIn className="in sm" inputMode="numeric" value={f.freight_pieces} onChange={num('freight_pieces', /\D/g)} placeholder="总片数" style={{ width: 80 }} />
        {per != null ? <span className="small">= 每片 <b>{money(per)}</b></span> : <span className="small muted">空 = 用默认 {p.freight_xof ?? '（没填）'}</span>}</span></td>
      <td colSpan={2}><span className="row" style={{ gap: 4 }}><button type="button" className="btn sm primary" disabled={!(Number(f.qty) > 0) || f.unit_price === ''} onClick={save}>{f.id ? '保存' : '记下'}</button><button type="button" className="btn sm ghost" onClick={() => setF(null)}>取消</button></span></td>
    </tr>
  );
}

// 328: 这个型号实际卖出去的毛利 (只中方): 全部 + 按档位
function ProductMargin({ productId }) {
  const { org, role } = useApp();
  const { lowPct } = useMarginRules();
  const { data } = useData(() => call(role, `select * from app.margin_rows($1) where product_id = $2`, [org, productId]), [org, role, productId]);
  if (!data?.length) return null;
  const by = {}; for (const r of data) (by[r.tier || ''] ||= []).push(r);
  const rows = ['S', 'WHOLESALE', 'RETAIL', 'REPAIR', ''].filter((k) => by[k]).map((k) => ({ id: k || 'none', tier: k, ...sumMargin(by[k]) }));
  const all = sumMargin(data);
  return (
    <section className="pd-sec">
      <div className="pd-h">实际毛利（已出货） <span className="pill gray">只中方</span> <Info>出库时锁定的成本，退货 / 调整 / 运费 / 手续费已扣；毛利率 = 利润 ÷ 销售额，加权</Info></div>
      <MarginKpis t={all} lowPct={lowPct} compact />
      <Grid id="pd-margin" compactTools rows={rows} columns={[
        { key: 'tier', label: '档位', w: 110, value: (r) => TIERS[r.tier] || '（没档位）', render: (r) => <TierPill tier={r.tier} /> },
        { key: 'qty', label: '数量', w: 80, type: 'number', render: (r) => qty(r.qty) },
        { key: 'revenue', label: '销售额', w: 110, type: 'number', render: (r) => money(Math.round(r.revenue)) },
        { key: 'profit', label: '利润', w: 110, type: 'number', render: (r) => money(Math.round(r.profit)) },
        { key: 'pct', label: '毛利率', w: 90, type: 'number', render: (r) => <MarginPill pct={r.pct} lowPct={lowPct} missing={!r.revKnown} /> },
      ]} />
    </section>
  );
}
