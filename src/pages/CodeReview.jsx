// 编码甄别 (Frank 11-18 第 9 点; §3b 第 1 组): 同种类 + 同型号下有多个编码的, 一组一组定「是同一种货 / 不是同一种货」.
// 系统不自动合并; 没定的留「待定」. 这里只记结论: 库存、出库、金蝶仍然按各自的料号走.
import React, { useMemo, useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Info, Pill, Modal, Choice, Assumed, Shared, FRow } from '../components/ui.jsx';
import { ModelLink } from '../components/Archives.jsx';
import { qty, dt, friendlyError } from '../lib/format.js';
import Grid from '../components/Grid.jsx';
import { pasteRows } from '../lib/resolve.js';

const ST = { same: ['同一种货', 'green'], diff: ['不是同一种', 'gray'], todo: ['待定', 'amber'] };

export default function CodeReview() {
  const { org, role, toast, refresh, tick } = useApp();
  const [page, setPage] = useState(() => { try { const v = sessionStorage.getItem('la9s.codes.page'); sessionStorage.removeItem('la9s.codes.page'); return v || 'dup'; } catch { return 'dup'; } });
  const [tab, setTab] = useState('todo'); const [qs, setQs] = useState(''); const [imp, setImp] = useState(false); const [ask, setAsk] = useState(null);
  const { data } = useData(() => (role !== 'admin' ? Promise.resolve(null) : q(`
    select p.id, p.code, p.model, p.variant, p.kingdee_name, p.shared_models, p.unify_code, p.unify_status, p.unify_note, c.name as category, p.category_id,
      coalesce((select sum(s.qty_on_hand) from app.stock_items s where s.product_id = p.id), 0)::int as stock
    from app.products p left join app.categories c on c.id = p.category_id
    where p.org_id = $1 and exists (select 1 from app.products p2 where p2.org_id = p.org_id and p2.category_id is not distinct from p.category_id and upper(p2.model) = upper(p.model) and p2.id <> p.id)
    order by c.name, p.model, p.code`, [org])), [org, role, tick]);
  const groups = useMemo(() => {
    if (!data) return [];
    const m = new Map();
    for (const p of data) { const k = `${p.category_id}|${String(p.model).toUpperCase()}`; if (!m.has(k)) m.set(k, { key: k, category: p.category, model: p.model, items: [] }); m.get(k).items.push(p); }
    return [...m.values()].map((g) => { const sts = new Set(g.items.map((x) => x.unify_status || 'todo'));
      const sharedSame = new Set(g.items.map((x) => [...(x.shared_models || [])].sort().join('|'))).size === 1;
      return { ...g, status: sts.has('todo') ? 'todo' : sts.has('same') ? 'same' : 'diff', sharedSame }; });
  }, [data]);
  if (role !== 'admin') return <div className="card card-b muted">只有中方能做编码甄别。</div>;
  if (!data) return <div className="empty">加载中…</div>;
  const cnt = (s) => groups.filter((g) => g.status === s).length;
  const shown = groups.filter((g) => (tab === 'all' || g.status === tab) && (!qs || `${g.model} ${g.category} ${g.items.map((x) => x.code).join(' ')}`.toLowerCase().includes(qs.toLowerCase())));
  const decide = async (g, verdict, main, note) => {
    try { await call(role, `select app.set_code_unify($1,$2,$3,$4,$5)`, [org, g.items.map((x) => x.id), verdict, main || null, note || null]);
      toast(verdict === 'same' ? `${g.model}：已定为同一种货` : verdict === 'diff' ? `${g.model}：已定为不是同一种货` : `${g.model}：已退回待定`); setAsk(null); refresh(); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <div className="stack">
      <div className="pagehead"><div><div className="eyebrow">Codes</div><h1>编码甄别 <Info>同一个种类、同一个型号下面有不止一个编码的，都列在这里，一组一组定：<b>是同一种货</b>（选一个主编码，其余算它的别名）还是<b>不是同一种货</b>（各管各的）。系统不会自己合并。通用性不一样的按规矩是两种货，硬要归成一种得写原因。</Info>
        <Assumed>这一页现在只记「结论」，给以后的搜索合并显示和补货用；库存、出库、金蝶仍然按各自的编码走，一个数都不会动。合并显示库存还没做。</Assumed></h1>
        <div className="sub">共 {groups.length} 组同型号多编码：待定 {cnt('todo')} · 同一种货 {cnt('same')} · 不是同一种 {cnt('diff')}</div></div>
        <button type="button" className="btn" onClick={() => setImp(true)}>按清单批量导入</button></div>
      <div className="tabs">{[['dup', '同型号多编码'], ['pool', '编码池（盘点后）']].map(([k, l]) => <button type="button" key={k} className={page === k ? 'on' : ''} onClick={() => setPage(k)}>{l}</button>)}</div>
      {page === 'pool' && <PoolBoard />}
      {page === 'dup' && <div className="card">
        <div className="card-b row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <Choice value={tab} onChange={setTab} options={[['todo', `待定 ${cnt('todo')}`], ['same', `同一种货 ${cnt('same')}`], ['diff', `不是同一种 ${cnt('diff')}`], ['all', `全部 ${groups.length}`]]} flat />
          <span className="grow" /><input className="in" style={{ width: 220, maxWidth: '100%' }} placeholder="搜型号 / 种类 / 编码" value={qs} onChange={(e) => setQs(e.target.value)} /></div>
        {shown.length === 0 ? <div className="card-b muted small">{groups.length ? '这一类没有了。' : '没有「同种类同型号、多个编码」的情况。'}</div>
          : <div className="code-groups">{shown.slice(0, 200).map((g) => (
            <div key={g.key} className="code-group">
              <div className="cg-h"><b>{g.model}</b><span className="muted">{g.category}</span><Pill tone={ST[g.status][1]}>{ST[g.status][0]}</Pill>
                {!g.sharedSame && <Pill tone="amber" title="这几个编码的通用机型不一样：按规矩是两种货">通用性不一样</Pill>}
                <span className="grow" />
                {g.status !== 'same' && <button type="button" className="btn sm primary" onClick={() => setAsk({ g, verdict: 'same', main: [...g.items].sort((a, b) => b.stock - a.stock)[0].id, note: '' })}>是同一种货</button>}
                {g.status !== 'diff' && <button type="button" className="btn sm" onClick={() => decide(g, 'diff')}>不是同一种货</button>}
                {g.status !== 'todo' && <button type="button" className="btn sm ghost" onClick={() => decide(g, 'reset')}>退回待定</button>}</div>
              <div className="cg-rows">{g.items.map((p) => (
                <div key={p.id} className="cg-row">
                  <span className="mono cg-code">{p.code}{p.unify_status === 'same' && p.unify_code === p.code && <span className="pill blue" style={{ marginLeft: 6 }}>主编码</span>}</span>
                  <span className="cg-name"><ModelLink id={p.id} model={p.variant ? `${p.model} · ${p.variant}` : p.model} />{p.kingdee_name && <span className="small muted"> {p.kingdee_name}</span>}</span>
                  <span className="cg-shared"><Shared list={p.shared_models} /></span>
                  <span className="cg-stock">库存 <b>{qty(p.stock)}</b></span>
                </div>))}</div>
              {g.items[0].unify_note && g.status !== 'todo' && <div className="small muted" style={{ padding: '0 12px 8px' }}>备注：{g.items[0].unify_note}</div>}
            </div>))}{shown.length > 200 && <div className="card-b small muted">只显示前 200 组，用搜索缩小范围。</div>}</div>}
      </div>}
      {ask && <Modal title={`${ask.g.model}：定为同一种货`} risk="yellow" onClose={() => setAsk(null)}
        footer={<><button type="button" className="btn" onClick={() => setAsk(null)}>取消</button><button type="button" className="btn primary" onClick={() => decide(ask.g, 'same', ask.main, ask.note.trim())}>确定</button></>}>
        <FRow label="主编码" req><Choice value={ask.main} onChange={(v) => setAsk({ ...ask, main: v })} options={ask.g.items.map((p) => [p.id, `${p.code}（库存 ${qty(p.stock)}）`])} /></FRow>
        <FRow label={ask.g.sharedSame ? '备注' : '原因'} req={!ask.g.sharedSame}><input className="in" style={{ flex: '1 1 240px', minWidth: 0 }} placeholder={ask.g.sharedSame ? '可不填' : '通用性不一样还要归成一种，写一句为什么'} value={ask.note} onChange={(e) => setAsk({ ...ask, note: e.target.value })} /></FRow>
        <div className="hint">其余 {ask.g.items.length - 1} 个编码算主编码的别名。库存、出库、金蝶仍按各自编码，不会合并数字。</div>
      </Modal>}
      {imp && <ImportModal org={org} onClose={() => setImp(false)} />}
    </div>);
}

function ImportModal({ org, onClose }) {
  const { role, toast, refresh } = useApp();
  const [text, setText] = useState(''); const [res, setRes] = useState(null);
  const rows = text.trim() ? pasteRows(text).filter((r) => r[0] && !/编码|code/i.test(r[0])).map((r) => ({ code: r[0], main_code: r[1] || '' })) : [];
  const go = async () => { try { const [x] = await call(role, `select app.import_code_unify($1,$2) as r`, [org, JSON.stringify(rows)]); setRes(x.r); toast(`已导入 ${x.r.ok} 行`); refresh(); } catch (e) { toast(friendlyError(e), 'err'); } };
  return (
    <Modal title="按清单批量导入甄别结果" wide onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>关闭</button><button type="button" className="btn primary" disabled={!rows.length} onClick={go}>导入 {rows.length} 行</button></>}>
      <div className="hint">从 Excel 复制两列粘到下面：<b>编码</b>、<b>主编码</b>。主编码空着 = 它自己就是主编码；主编码写「-」= 定为「不是同一种货」。</div>
      <textarea className="in" rows={10} style={{ width: '100%', fontFamily: 'ui-monospace, monospace' }} placeholder={'10052\t10051\n10051\n10060\t-'} value={text} onChange={(e) => { setText(e.target.value); setRes(null); }} />
      {res && <div className={`banner ${res.bad?.length ? 'warn' : 'info'}`} style={{ marginTop: 10 }}>导入了 {res.ok} 行。{res.bad?.length ? `有 ${res.bad.length} 行编码系统里找不到，没导：${res.bad.slice(0, 20).join('、')}${res.bad.length > 20 ? '…' : ''}` : ''}</div>}
    </Modal>);
}

// 586 (Frank 12-07)：盘点结果自动接到这里 —— 编码池
// 盘点确认后：金蝶 / 系统有、实物没有的编码进池（side +，「能拿来顶的」）；实物有、金蝶没有的编码也记着（side −，「出货时要找人顶的」）。
// 出 − 那边的货时，系统自动从 + 里挑：同一种货（上面「同型号多编码」里定的）→ 同品牌同种类 → 同种类 → 别的种类；一行不够就拆成几个编码。
function PoolBoard() {
  const { org } = useApp();
  const { data } = useData(() => Promise.all([
    q(`select sp.id, sp.side, sp.qty, sp.qty_left, sp.created_at, p.id as product_id, p.code, p.model, p.variant, c.name as category, k.no as count_no
       from app.stock_pool sp join app.products p on p.id = sp.product_id left join app.categories c on c.id = p.category_id left join app.counts k on k.id = sp.count_id
       where sp.org_id = $1 and sp.qty_left > 0 order by c.name, p.model`, [org]),
    q(`select u.id, u.at, u.qty, x.out_no, a.code as ship_code, a.model as ship_model, a.id as ship_id, ca.name as ship_cat, b.code as kd_code, b.model as kd_model, b.id as kd_id, cb.name as kd_cat
       from app.pool_uses u left join app.stock_moves m on m.id = u.move_id left join app.shipments x on x.id = m.ref_id
       join app.products a on a.id = u.ship_product left join app.categories ca on ca.id = a.category_id join app.products b on b.id = u.kd_product left join app.categories cb on cb.id = b.category_id
       where u.org_id = $1 order by u.at desc limit 500`, [org]),
    q(`select c.id, c.no, c.title from app.counts c where c.org_id = $1 and c.status = 'open' limit 1`, [org]),
  ]), [org]);
  const [side, setSide] = useState('-');
  if (!data) return <div className="card card-b muted">加载中…</div>;
  const [pool, uses, [openCount]] = data;
  const sum = (sd) => pool.filter((r) => r.side === sd).reduce((a, r) => a + Number(r.qty_left), 0);
  // 每个种类：要顶的（−）和能顶的（+）各多少；同种类不够的那部分会用别的种类的编码顶
  const cats = {}; for (const r of pool) { const c = (cats[r.category || '（没种类）'] ||= { category: r.category || '（没种类）', need: 0, have: 0 }); if (r.side === '-') c.need += Number(r.qty_left); else c.have += Number(r.qty_left); }
  const catRows = Object.values(cats).map((c) => ({ ...c, gap: Math.max(0, c.need - c.have) })).sort((a, b) => b.gap - a.gap || b.need - a.need);
  return (
    <div className="stack">
      {openCount && <div className="banner">盘点 {openCount.no} 还没确认：确认写进系统后，差异会自动进这个池子。<a className="linkbtn" href="#/count">去看差异</a></div>}
      <div className="card"><div className="card-b stack" style={{ gap: 10 }}>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="pill amber">实物有、金蝶没有（出货时要找编码顶）{qty(sum('-'))} 片</span><span className="pill blue">金蝶有、实物没有（能拿来顶）{qty(sum('+'))} 片</span><span className="pill gray">已经顶掉 {qty(uses.reduce((a, r) => a + Number(r.qty), 0))} 片</span>
          <Info>盘点确认时系统自动放进来，不用手录。出「实物有、金蝶没有」的货时，系统自己从「能拿来顶」的编码里挑：先挑同一种货（「同型号多编码」里定成同一种的），再同品牌同种类，再同种类，最后别的种类。一个编码不够就拆成几个；导出金蝶销售订单时已经按顶替后的编码拆好行。两边数量永远一样多；对不上的那部分不进池，算盘亏 / 盘盈，财务另外录单。</Info>
        </div>
        {catRows.length > 0 && <Grid id="pool-cats" noTools rows={catRows} rowKey={(r) => r.category} columns={[
          { key: 'category', label: '种类', w: 140 }, { key: 'need', label: '要找编码顶', w: 110, type: 'number', sum: true }, { key: 'have', label: '本种类能顶', w: 110, type: 'number', sum: true },
          { key: 'gap', label: '要用别的种类顶', w: 130, type: 'number', sum: true, render: (r) => (r.gap ? <span className="pill amber">{qty(r.gap)}</span> : <span className="pill green">够</span>) }]} />}
        {!pool.length && <div className="muted small">池子是空的：还没确认过盘点，或者上次的差异已经全部顶完了。</div>}
      </div></div>
      {pool.length > 0 && <div className="card">
        <div className="card-h" style={{ flexWrap: 'wrap', gap: 8 }}><h2>池里的编码</h2><span className="grow" /><Choice value={side} onChange={setSide} options={[['-', '实物有、金蝶没有'], ['+', '金蝶有、实物没有']]} /></div>
        <Grid id={`pool-${side === '-' ? 'm' : 'p'}`} rows={pool.filter((r) => r.side === side)} rowKey={(r) => r.id} empty="没有" columns={[
          { key: 'code', label: '编码', w: 110 }, { key: 'category', label: '种类', w: 100 }, { key: 'model', label: '型号', w: 150, render: (r) => <ModelLink id={r.product_id} model={r.model} /> }, { key: 'variant', label: '区分', w: 90 },
          { key: 'qty', label: '进池时', w: 80, type: 'number', sum: true }, { key: 'qty_left', label: side === '-' ? '还要顶' : '还能顶', w: 80, type: 'number', sum: true }, { key: 'count_no', label: '哪次盘点', w: 130 }]} />
      </div>}
      {uses.length > 0 && <div className="card">
        <div className="card-h"><h2>已经顶掉的 <span className="muted small">实物出 A、金蝶录 B</span></h2></div>
        <Grid id="pool-uses" rows={uses} rowKey={(r) => r.id} columns={[
          { key: 'at', label: '什么时候', w: 130, value: (r) => r.at, render: (r) => dt(r.at) }, { key: 'out_no', label: '出库单', w: 130 },
          { key: 'ship_code', label: '实物出的', w: 200, value: (r) => `${r.ship_code} ${r.ship_model}`, render: (r) => <><span className="mono">{r.ship_code}</span> <ModelLink id={r.ship_id} model={r.ship_model} /></> },
          { key: 'kd_code', label: '金蝶录的', w: 200, value: (r) => `${r.kd_code} ${r.kd_model}`, render: (r) => <><b className="mono">{r.kd_code}</b> <ModelLink id={r.kd_id} model={r.kd_model} /></> },
          { key: 'same', label: '同种类', w: 80, value: (r) => (r.ship_cat === r.kd_cat ? '是' : '跨种类'), render: (r) => (r.ship_cat === r.kd_cat ? <span className="pill green">是</span> : <span className="pill amber">跨种类</span>) },
          { key: 'qty', label: '片数', w: 80, type: 'number', sum: true }]} />
      </div>}
    </div>);
}
