import DebtBanner from '../components/DebtBanner.jsx';
import { useLastPrices, diffRows, LastPriceBar, PriceHistory } from '../components/LastPrice.jsx';
import React, { useEffect, useRef, useState } from 'react';
import { q, call, callValue, myUid } from '../db/client.js';
import * as Q from '../db/queries.js';
import { useApp, useData, useNarrowScreen, DatePicker, Modal, RateInput, Info, PageGear, Choice, PhotoInput, ConfirmBtn } from '../components/ui.jsx';
import { useWip, WipBar } from '../components/Wip.jsx';
import ProductDrawer from '../components/ProductDrawer.jsx';
import { CustomerDrawer } from './Customers.jsx';
import { STEPS } from '../lib/domain.js';
import LineEntry, { lineTotals, finalizeLines, tierPrice, usePromos } from '../components/LineEntry.jsx';
import CustomerSelect from '../components/CustomerSelect.jsx';
import { can, whoCan, seesPriceList } from '../lib/domain.js';
import { LayoutGrid, setLayoutEdit, useLayoutEdit } from '../components/Layout.jsx';
import { money, qty, today, friendlyError, dt } from '../lib/format.js';

// 草稿 (Frank 11-13 294): 选了客户、填够 N 行 (规则参数 draft_rules.min_lines, 默认 5) 才自动存进系统; 一人一个客户只有一张;
// 订单总览「草稿」里能看到、点开接着做; 保存报价 = 草稿删掉, 单子进「进行中」; N 天没动自动删 (draft_rules.days).
export const OPEN_DRAFT = 'la9s.quote.openDraft';

export default function QuoteNew() {
  const { org, role, go, toast, refresh } = useApp();
  const edit = useLayoutEdit(); const narrow = useNarrowScreen(); const [headMore, setHeadMore] = useState(false);   // 651：手机上不常改的（日期 / 币种 / 备注）收成一行
  const { data } = useData(async () => {
    const [customers, catalog, categories, [ord], dealt] = await Promise.all([q(Q.customers, [org]), q(Q.catalog, [org]), q(Q.categories, [org]),
      q(`select value from app.org_settings where org_id = $1 and key = 'cat_order'`, [org]),
      q(`select customer_id from app.dealt_customers($1)`, [org]).catch(() => null)]);
    // 种类条顺序 (Frank 11-09 第 1 条): 中方排, 所有人同款; 没排的按原顺序接在后面
    const order = Array.isArray(ord?.value) ? ord.value : [];
    const sorted = [...categories].sort((a, b) => { const ia = order.indexOf(a.id), ib = order.indexOf(b.id); return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib) || 0; });
    return { customers, catalog, categories: sorted, dealt: dealt ? new Set(dealt.map((r) => r.customer_id)) : null };
  }, [org]);

  const [date, setDate] = useState(today());
  const [customer, setCustomer] = useState(() => { try { const v = sessionStorage.getItem('la9s.quote.customer'); sessionStorage.removeItem('la9s.quote.customer'); return v || ''; } catch { return ''; } });   // 402: 已出库的单「客户还要加货 → 开新单」带客户过来
  const [custOk, setCustOk] = useState(customer);   // 12-16 Frank：选了客户先核对是不是这位（同名 / 选错），带着客户进来的算已确认
  const [currency, setCurrency] = useState('XOF');
  const [fxIn, setFxIn] = useState('');   // 外币报价: 汇率每张单手填 (1 CNY / USD = ? XOF), 不自动带
  const fx = currency !== 'XOF' && Number(fxIn) > 0 ? Number(fxIn) : null;
  const priced = currency === 'XOF' || !!fx;   // 外币没填汇率前不显示价格
  const [lines, setLines] = useState([]);
  const [priceOk, setPriceOk] = useState(false);   // 中方改价保存前提示过一次
  const [note, setNote] = useState('');
  const [errs, setErrs] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cellErrs, setCellErrs] = useState(null);     // {rowKey: {col: msg}} → 表格里红框 (Frank 11-09 第 4 条)
  const [prodOpen, setProdOpen] = useState(null);
  const [custOpen, setCustOpen] = useState(false);

  const realLines = lines.filter((l) => l.product || l.model);
  // 12-03 Frank：不要草稿箱。每人只有一张没建完的订单：填一项存一项（服务器 + 本机），走开 / 断网回来还是这个界面；
  // 不确定 / 有急单 → 作废这张（写原因）再开新的
  const W = useWip('quote', null, (v) => !v || (!v.customer && !(v.lines || []).length && !v.note));
  // 上次成交价 (11-14): 这个客户以前谈好的价, 和现在行上的价不一样就提示
  const lastPrices = useLastPrices(customer || null);
  usePromos(customer || null);     // 这个客户生效的特价 (促销价…) → 自动成为单价
  const [histOpen, setHistOpen] = useState(false);
  const [waProof, setWaProof] = useState('');
  const wipDone = useRef(false);
  const hasWip = !!customer || lines.some((l) => l.product || l.model || l.code_in) || !!note;
  useEffect(() => {
    if (!wipDone.current) return;
    if (hasWip) W.set({ date, customer, currency, fxIn, note, lines: lines.map(({ product, ...l }) => ({ ...l, pid: product?.id || null })) });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, customer, currency, fxIn, note, lines, hasWip]);
  useEffect(() => {   // 打开时：有没建完的那张 → 原样摆回去
    if (!data || !W.loaded || wipDone.current) return;
    wipDone.current = true;
    const w = W.v; if (!w || !W.resumed) return;
    setDate(w.date || today()); setCustomer(w.customer || ''); setCurrency(w.currency || 'XOF'); setFxIn(w.fxIn || ''); setNote(w.note || '');
    setLines((w.lines || []).map(({ pid, ...l }) => ({ ...l, product: pid ? data.catalog.find((p) => p.id === pid) || null : null })));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, W.loaded]);
  useEffect(() => {   // 关网页 / 刷新前浏览器会问一句
    if (!hasWip) return undefined;
    const f = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', f); return () => window.removeEventListener('beforeunload', f);
  }, [hasWip]);
  const clearWip = () => W.clear();
  const resetAll = () => { setLines([]); setCustomer(''); setNote(''); setFxIn(''); setCurrency('XOF'); setDate(today()); };
  if (!data || !W.loaded) return <div className="empty">加载中…</div>;
  const cust = data.customers.find((c) => c.id === customer);
  const tier = cust?.tier;
  const canPrice = can(role, 'quote_price');
  const priceMode = canPrice ? 'direct' : can(role, 'quote_price_request') ? 'request' : null;
  // 员工看不到价格清单, 但能看本单档位价 + 申请改价 (Frank 11-09: 他们也可以改, 要审批)
  const showPrice = seesPriceList(role) || (priceMode === 'request' && can(role, 'see_tier_price'));

  // 12-15 Frank：新订单默认先当「询单」—— 成交过的客户（系统出过货 / 金蝶、飞书历史里买过 / 有 FOB 单）自动走报价；
  // 没成交过的新客户：这张直接记成询单（档位、价格中方定），跟进成交后在询单里一键转报价
  const isNew = !!customer && !!data.dealt && !data.dealt.has(customer);
  const sameName = cust ? data.customers.filter((c) => c.id !== cust.id && (c.name || '').trim().toLowerCase() === (cust.name || '').trim().toLowerCase()) : [];
  const needOk = !!customer && custOk !== customer;
  const submitInq = async () => {
    setErrs(true);
    if (!customer) return toast('请先选择客户', 'err');
    const ls = lines.filter((l) => (l.product || l.model) && Number(l.qty_req) > 0);
    if (!ls.length) return toast('至少加一个型号、填数量', 'err');
    setBusy(true);
    try {
      const payload = ls.map((l) => (l.product ? { product_id: l.product.id, qty: Number(l.qty_req) } : { category_id: l.category_id, model: l.model, qty: Number(l.qty_req), note: l.note || null }));
      await call(role, `select app.submit_inquiry($1,$2,$3,$4) as id`, [org, customer, JSON.stringify(payload), note || null]);
      refresh(); clearWip(); resetAll();
      toast('新客户 → 已记成询单；跟进成交后在询单里「转成报价」');
      go('inquiry');
    } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };
  const submit = async () => {
    if (needOk) return toast('先在上面确认是不是这位客户', 'err');
    if (isNew) return submitInq();
    setErrs(true);
    if (!customer) return toast('请先选择客户', 'err');
    const fin = finalizeLines(lines);
    if (fin.error) return toast(fin.error, 'err');
    if (!fin.lines.length) return toast('请至少添加一行物料', 'err');
    if (currency !== 'XOF' && !fx) return toast(`外币报价要先填汇率：1 ${currency} = ? XOF`, 'err');
    const zero = fin.lines.filter((l) => !(Number(l.qty_req) > 0));
    if (zero.length) { setCellErrs(Object.fromEntries(zero.map((l) => [l.key, { qty_req: '数量不能为 0' }]))); return toast(`${zero.length} 行数量为 0（已标红）：填上数量，或选中行删掉`, 'err'); }
    // 本地先查 0 价: 有编码、没手给价、档位价为 0 → 直接标红, 不用等后端
    if (tier) {
      const noPrice = fin.lines.filter((l) => l.product && !(Number(l.unit_price) > 0) && !(Number(l.req_price) > 0) && !(tierPrice(l, tier, null) > 0));
      if (noPrice.length) { setCellErrs(Object.fromEntries(noPrice.map((l) => [l.key, { price: `「${tier}」档没有价格` }]))); return toast(`${noPrice.length} 个型号在「${tier}」档没有价格（已标红）：${canPrice ? '在单价格子里直接给价，或' : ''}到「物料与定价」填价`, 'err'); }
    }
    setCellErrs(null);
    // 中方改价不用审批, 但保存前提示一次 (Frank 11-09 13:51)
    const manual = fin.lines.filter((l) => l.product && Number(l.unit_price) > 0 && Number(l.unit_price) !== tierPrice(l, tier, fx));
    if (manual.length && !priceOk) { setPriceOk(true); return toast(`有 ${manual.length} 行改了价：${manual.slice(0, 4).map((l) => `${l.product.model} ${money(tierPrice(l, tier, fx), currency)}→${money(l.unit_price, currency)}`).join('、')}${manual.length > 4 ? '…' : ''}。核对过再点一次保存`, 'err'); }
    setBusy(true);
    try {
      const payload = fin.lines.map((l) => (l.product
        ? { product_id: l.product.id, qty_req: Number(l.qty_req), stock_item_id: l.stock_item_id || null, note: l.note || null, ...(Number(l.unit_price) > 0 ? { unit_price: Number(l.unit_price) } : {}), ...(Number(l.req_price) > 0 ? { requested_price: Number(l.req_price) } : {}) }
        : { req_category_id: l.category_id, req_model: l.model, qty_req: Number(l.qty_req), note: l.note || null }));
      const id = await callValue(role, `select app.create_quote_fx($1,$2,$3,$4,$5,$6)`, [org, customer, currency, JSON.stringify(payload), note || null, fx]);
      // 307 (Frank 11-14 定): 撤掉「员工没沿用上次价就自动报中方」—— 只留一行轻提示, 要不要沿用由人定
      refresh(); setPriceOk(false); clearWip();
      toast(fin.lines.some((l) => Number(l.req_price) > 0) ? '报价单已保存；有申请改价的行，已送中方审批，批了才能往下推' : '报价单已保存，下面接着联系客户确认');
      go('deal/' + id);
    } catch (e) {
      const msg = friendlyError(e);
      // 后端报的 0 价: 把涉及的型号格子标红
      const m = /报价单不能带 0：(.+?)。/.exec(msg);
      if (m) { const names = m[1].split('、').map((x) => x.trim()); const errs = {}; fin.lines.forEach((l) => { if (l.product && names.some((n) => n.endsWith(' ' + l.product.model) || n.startsWith(l.product.code + ' '))) errs[l.key] = { price: msg }; }); setCellErrs(errs); }
      toast(msg, 'err');
    } finally { setBusy(false); }
  };

  // 0076 熟客直接下单: 不走报价确认, 下推找货前自动查 价格 / 欠款 / 特批 三道关
  // 524 (Frank 11-26 16:25): 删掉「熟客直接下单」—— 它在找货前就查欠款, 违反「只拦出库不拦找货」; 截图第 4 步客户确认时本来就要. 一律 保存报价 → 第 1 步确认 → 下推找货. 后台 create_direct_order 留着, 老单照常
  const directOk = false;
  const submitDirect = async () => {
    setErrs(true);
    const fin = finalizeLines(lines);
    if (fin.error) return toast(fin.error, 'err');
    if (!fin.lines.length) return toast('请至少添加一行物料', 'err');
    if (fin.lines.some((l) => !l.product)) return toast('有没编码的型号：直接下单只能选有编码的；没编码的点「先报价」', 'err');
    const zero = fin.lines.filter((l) => !(Number(l.qty_req) > 0));
    if (zero.length) { setCellErrs(Object.fromEntries(zero.map((l) => [l.key, { qty_req: '数量不能为 0' }]))); return toast(`${zero.length} 行数量为 0（已标红）`, 'err'); }
    const noWhy = fin.lines.filter((l) => Number(l.req_price) > 0 && !String(l.note || '').trim());
    if (noWhy.length) { setCellErrs(Object.fromEntries(noWhy.map((l) => [l.key, { note: '要议价的行写上客户的理由' }]))); return toast(`${noWhy.length} 行要议价但没写理由（已标红）：在备注里写客户怎么说的`, 'err'); }
    if (!waProof) return toast('贴一张客户下单的截图（群里那条消息），证明是客户要的', 'err');
    setBusy(true);
    try {
      const payload = fin.lines.map((l) => ({ product_id: l.product.id, qty_req: Number(l.qty_req), stock_item_id: l.stock_item_id || null, note: l.note || null,
        ...(Number(l.unit_price) > 0 ? { unit_price: Number(l.unit_price) } : {}), ...(Number(l.req_price) > 0 ? { requested_price: Number(l.req_price), reason: l.note } : {}) }));
      const [{ r }] = await call(role, `select app.create_direct_order($1,$2,'XOF',$3,$4,$5) as r`, [org, customer, JSON.stringify(payload), waProof, note || null]);
      refresh(); setWaProof('');
      toast({ picking: '已直接下推找货（价格、欠款都没问题）', price: '有要议价的行：已送中方，议完价自动下推找货', credit: '客户超欠款上限 / 账期：已转财务对账，收到款自动下推找货', approval: '这张单要中方特批：批了自动下推找货' }[r.state] || '已保存');
      clearWip(); go('deal/' + r.deal);
    } catch (e) { toast(friendlyError(e), 'err'); } finally { setBusy(false); }
  };

  const t = lineTotals(lines, tier, showPrice, fx);
  // 板块 (11-01 布局编辑样板页): 中方可以调顺序 / 宽度 / 隐藏; 比如明细 8 + 合计和按钮 4 = 按钮放到右侧栏
  const nowPrice = (l) => (Number(l.req_price) > 0 ? Number(l.req_price) : (Number(l.unit_price) > 0 ? Number(l.unit_price) : tierPrice(l, tier, fx)));
  const lpDiffs = tier ? diffRows(lines.filter((l) => l.product).map((l) => ({ key: l.key, product_id: l.product.id, model: l.product.model, now: nowPrice(l) })), lastPrices, currency) : [];
  const applyLast = () => {
    const by = Object.fromEntries(lpDiffs.map((d) => [d.key, d.last.unit_price]));
    setCellErrs(null); setPriceOk(false);
    setLines(lines.map((l) => (by[l.key] == null ? l : canPrice ? { ...l, unit_price: String(Number(by[l.key])), req_price: '' } : { ...l, req_price: String(Number(by[l.key])) })));
    toast(canPrice ? `已按上次成交价改了 ${lpDiffs.length} 行（标「手改」）` : `已按上次成交价填了 ${lpDiffs.length} 行申请价，保存后中方审批`);
  };

  const blocks = [
    { id: 'head', title: '日期 · 客户 · 币种', span: 12, locked: true, render: () => (<>
      {narrow ? (
        <div className="card card-b qh">
          <CustomerSelect customers={data.customers} value={customer} onChange={setCustomer} />
          {cust && !cust.tier && <span className="pill amber">没档位，报不了价</span>}
          <div className="qh-r"><button type="button" className="qh-b" onClick={() => setHeadMore(!headMore)} aria-expanded={headMore}>{date === today() ? '今天' : date} · {currency}{fx ? ` ${fx}` : ''}{note ? ' · 📝' : ''} <i>{headMore ? '收起 ⌃' : '日期 / 币种 / 备注 ⌄'}</i></button>{cust && <button type="button" className="btn sm" onClick={() => setCustOpen(true)}>客户档案 ↗</button>}</div>
          {(headMore || (currency !== 'XOF' && !fx)) && <div className="qh-m"><DatePicker value={date} onChange={setDate} />
        <Choice value={currency} onChange={(v) => { setCurrency(v); setPriceOk(false); }} options={role === 'admin' || tier === 'S' ? ['XOF', 'CNY', 'USD'] : ['XOF', 'USD']} />
        {currency === 'CNY' && tier && tier !== 'S' && <span className="pill amber" title="人民币报价按规矩只给 S 档；你是中方，可以破例">破例：不是 S 档</span>}
        {currency !== 'XOF' && <span className="row" style={{ gap: 6 }}><span className="small">汇率</span>
          <RateInput a={currency} b="XOF" value={fxIn} onChange={(v) => setFxIn(v === '' ? '' : String(v))} invalid={!fx && errs} /></span>}
            <input className="in" value={note} onChange={(e) => setNote(e.target.value)} placeholder="整单备注（可不填）" /></div>}
        </div>) : (
      <div className="card card-b row" style={{ gap: 12, flexWrap: 'wrap' }}>
        <DatePicker value={date} onChange={setDate} />
        <div className="grow" style={{ maxWidth: 460, minWidth: 220 }}><CustomerSelect customers={data.customers} value={customer} onChange={setCustomer} /></div>
        {cust && <button type="button" className="btn sm" onClick={() => setCustOpen(true)} title="客户档案">档案 ↗</button>}
        {cust && !cust.tier && <span className="pill amber" title="没档位报不了价：在档案里给档位，或建客户时选店铺类型">没档位</span>}
        <Choice value={currency} onChange={(v) => { setCurrency(v); setPriceOk(false); }} options={role === 'admin' || tier === 'S' ? ['XOF', 'CNY', 'USD'] : ['XOF', 'USD']} />
        {currency === 'CNY' && tier && tier !== 'S' && <span className="pill amber" title="人民币报价按规矩只给 S 档；你是中方，可以破例">破例：不是 S 档</span>}
        {currency !== 'XOF' && <span className="row" style={{ gap: 6 }}><span className="small">汇率</span>
          <RateInput a={currency} b="XOF" value={fxIn} onChange={(v) => setFxIn(v === '' ? '' : String(v))} invalid={!fx && errs} /></span>}
        <span className="pill gray" title="由账号决定，不能改">🇨🇮 科特迪瓦 · 账号固定</span>
      </div>)}
      {needOk && cust && <div className="cust-ok">
        <div><b>确认是这位客户？</b> <span className="mono">{cust.code || cust.temp_code || '没编码'}</span> · <b>{cust.name}</b>{cust.city ? ` · ${cust.city}` : ''}{cust.market ? ` · ${cust.market}` : ''}{cust.phone ? ` · ${cust.phone}` : ''}{cust.owner ? ` · 归 ${cust.owner}` : ''}
          <span className={`pill ${isNew ? 'amber' : 'green'}`} style={{ marginLeft: 8 }}>{isNew ? '没成交过 → 记询单' : '成交过 → 直接报价'}</span></div>
        {sameName.length > 0 && <div className="red-t2 small">⚠ 还有 {sameName.length} 位同名客户：{sameName.map((c) => `${c.code || c.temp_code || '没编码'}${c.city ? ' ' + c.city : ''}`).join('、')}，看清编码和城市再确认。</div>}
        <div className="row" style={{ gap: 8 }}><button type="button" className="btn primary" onClick={() => setCustOk(customer)}>对，是这位 →</button><button type="button" className="btn" onClick={() => { setCustomer(''); setCustOk(''); }}>选错了，重选</button><button type="button" className="btn ghost" onClick={() => go('inquiry')}>← 回询单列表</button></div>
      </div>}
      {isNew && !needOk && <div className="newcust-inq"><b>🆕 {cust?.name} 还没成交过 → 这张先记成「询单」</b><span>档位、价格由中方定；成交后在「订单 → 询单」里一键转成报价。下面照样输型号、数量。</span></div>}
      {customer && !isNew && !needOk && (narrow ? <details className="debt-m"><summary>⚠ 这位客户有欠款要留意</summary><DebtBanner customerId={customer} /></details> : <div style={{ marginTop: 10 }}><DebtBanner customerId={customer} /></div>)}</>) },
    { id: 'lines', title: '询单明细', span: 12, locked: true, render: () => (
      <div className={`card ${!narrow && !customer && !lines.some((l) => l.product || l.model) ? 'need-first' : ''} ${needOk ? 'wait-ok' : ''}`}>
        {!narrow && !customer && !lines.some((l) => l.product || l.model) && <div className="need-first-tip">① 先在上面选客户（价格按客户档位带出）　② 再在这里输型号加货</div>}
        {showPrice && tier && priced && lpDiffs.length > 0 && <div style={{ padding: '10px 10px 0' }}>
          <LastPriceBar diffs={lpDiffs} currency={currency}
            onApply={priceMode ? applyLast : null} applyLabel={canPrice ? '全部沿用上次价格' : '申请沿用上次价格（要中方批）'} />
        </div>}
        <LineEntry id="quote-new" catalog={data.catalog} categories={data.categories} tier={tier} lines={lines} setLines={(v) => { setCellErrs(null); setPriceOk(false); setLines(v); }}
          showErrors={errs} showPrice={showPrice && !!tier && priced} currency={currency} canPrice={canPrice && !!tier && priced} priceMode={tier && priced ? priceMode : null} fx={fx}
          extraTools={showPrice && customer ? <button type="button" className="btn soft" onClick={() => setHistOpen(true)} title="这个客户以前每张单成交的价，不用跳页">🕘 历史价格</button> : null}
          onProductOpen={(p) => setProdOpen(p)} errors={cellErrs} />
        {canPrice && tier && <div className="card-b hint" style={{ borderTop: '1px solid var(--line-2)' }}>单价格子里可以直接给价（谈好的价）：标 ✎ 手改、报价单上留痕；没给的按「{cust?.tier}」档位价。</div>}
        {currency !== 'XOF' && <div className="card-b hint">{fx ? `价格 = XOF 档位价 ÷ ${fx}（按你填的汇率，保留两位小数），保存时汇率锁在这张单上。` : `先在上面填汇率（1 ${currency} = ? XOF），价格才会显示。`}</div>}
      </div>) },
    { id: 'note', title: '整单备注', span: 12, render: () => (
      <div className="card card-b"><input className="in" value={note} onChange={(e) => setNote(e.target.value)} placeholder="整单备注（可选）" /></div>) },
    { id: 'sum', title: '合计', span: 12, render: () => (
      <div className="card"><div className="sumbar">
        <div className="s"><div className="k">型号数</div><div className="v">{t.n}</div></div>
        <div className="s"><div className="k">总件数</div><div className="v">{qty(t.pcs)}</div></div>
        {showPrice && tier && priced && <div className="s"><div className="k">报价金额（按 {cust.tier} 档{fx ? ` · 汇率 ${fx}` : ''}）</div><div className="v">{money(t.amt, currency)} {currency}</div></div>}
      </div></div>) },
    { id: 'actions', title: '操作按钮', span: 12, locked: true, render: () => (
      <div className="card">
        {directOk && <div className="card-b direct-box">
          <div className="row" style={{ gap: 10, alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <div className="grow" style={{ minWidth: 220 }}>
              <b>熟客直接下单</b> <Info>不走报价确认。下推找货前系统自动查三道关：① 价格（有「申请价」的行要中方议价）② 欠款（超上限 / 超账期转财务对账）③ 特批。都过了直接下推找货；卡住的批完 / 收到款后自动下推。</Info>
              <div className="small muted">客户原话截图 *（群里那条下单消息）</div>
            </div>
            <PhotoInput value={waProof} onChange={setWaProof} label="贴截图" camera={false} invalid={errs && !waProof} />
            <button type="button" className="btn primary lg" disabled={busy} onClick={submitDirect}>{busy ? '下单中…' : '直接下单 →'}</button>
          </div>
        </div>}
        <div className="actionbar">
        <span className="hint">{can(role, 'quote') ? (directOk ? '新客户、大单或要先给客户看价，就先报价。' : '') : `当前岗位不能报价（${whoCan('quote')}）`}</span>
        <button type="button" className={`btn ${directOk ? '' : 'primary'} lg`} disabled={busy || !can(role, 'quote')} onClick={submit}>{busy ? '保存中…' : isNew ? '保存成询单 →' : priceOk ? '改价核对过，保存报价单 →' : directOk ? '先报价 →' : '保存报价单 →'}</button>
      </div></div>) },
  ];
  return (
    <>
      <WipBar w={W} kind="quote" what={cust?.name} onVoid={resetAll} />
      {/* Frank 11-09 第 8 条: 不再是独立页, 就是新订单的第 1 步 (报价·确认) 编辑态; 保存即进流程, 下面接确认 */}
      <div className="flow2">
        <div className="flow2-steps">
          <button type="button" className={`flow2-step inq0 ${!customer || isNew ? 'now viewing' : 'skip'}`} onClick={() => go('inquiry')} title="⓪ 询单：新客户先记询单；成交过的客户自动跳过，直接报价">
            <span className="c">{customer && !isNew ? '↷' : 0}</span><span className="l"><span className="hide-m">询单</span><span className="show-m">询单</span></span><span className="d">{!customer ? '先选客户' : isNew ? '新客户' : '熟客 · 跳过'}</span>
          </button>
          <span className="flow2-line dash" />
          {STEPS.map((s, i) => (
            <React.Fragment key={s.key}>
              {i > 0 && <span className="flow2-line" />}
              <button type="button" className={`flow2-step ${i === 0 && customer && !isNew ? 'now viewing' : ''}`} disabled={i > 0 || isNew}>
                <span className="c">{i + 1}</span><span className="l"><span className="hide-m">{s.label}</span><span className="show-m">{s.short}</span></span><span className="d">{i === 0 ? '新订单' : ''}</span>
              </button>
            </React.Fragment>))}
        </div>
        <div className="flow2-now hide-m">
          <span>新订单 · <b>{isNew ? '第 0 步 询单（新客户）' : !customer ? '先选客户' : '第 1 步 报价'}</b> <Info>选客户、选货{canPrice ? '、给价' : ''} → 保存 → 下面接着联系客户确认。报价不预占库存，确认下推找货时才预占。填一项自动存一项；走开、断网回来还是这个界面。一个人只有一张没建完的订单：有急单就点上面「作废这张」写原因，再开新的。</Info></span>
          <span className="grow" />
          {role === 'admin' && <PageGear items={[[edit ? '退出调整版面' : '调整版面', () => setLayoutEdit(!edit)]]} />}
        </div>
      </div>
      {histOpen && customer && <PriceHistory customerId={customer} customerName={cust?.name} productIds={lines.filter((l) => l.product).map((l) => l.product.id)} currency={currency} onClose={() => setHistOpen(false)}
        current={lines.filter((l) => l.product).map((l) => ({ key: l.key, product_id: l.product.id, model: l.product.model, category: l.product.category, qty: Number(l.qty_req) || 0, now: nowPrice(l) }))}
        onApply={priceMode ? async (list) => { const by = Object.fromEntries(list.map((x) => [x.key, x.price])); setLines(lines.map((l) => (by[l.key] == null ? l : canPrice ? { ...l, unit_price: String(by[l.key]), req_price: '' } : { ...l, req_price: String(by[l.key]) }))); toast(canPrice ? `已把 ${list.length} 个型号填成历史价，保存报价后生效` : `已把 ${list.length} 个型号填成申请价，保存后送中方审批`); } : null}
        applyLabel={canPrice ? '用选中的历史价' : '申请用选中的历史价'} applyNote={canPrice ? '填进单价，保存报价后生效（标手改）' : '填成申请价，保存后中方批了才生效'} />}
      {prodOpen && <ProductDrawer product={prodOpen} tier={tier} onClose={() => setProdOpen(null)} />}
      {custOpen && cust && <CustomerDrawer id={cust.id} onClose={() => setCustOpen(false)} />}

      <LayoutGrid page="quote" blocks={narrow ? blocks.filter((b) => ['head', 'lines'].includes(b.id)) : blocks} defaultGap={10} />
      {/* 651：手机 —— 合计和保存一直在手边（底栏上面），不用滑到最底下找 */}
      {narrow && <div className="qbar"><span className="grow"><b>{t.n}</b> 个型号 · <b>{qty(t.pcs)}</b> 片{showPrice && tier && priced && <em>{money(t.amt, currency)} {currency}</em>}</span>
        <button type="button" className="btn primary lg" disabled={busy || !can(role, 'quote')} title={!can(role, 'quote') ? `当前岗位不能报价（${whoCan('quote')}）` : ''} onClick={submit}>{busy ? '保存中…' : isNew ? '保存成询单' : priceOk ? '核对过，保存' : '保存报价'}</button></div>}
    </>
  );
}

