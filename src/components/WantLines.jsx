// 12-03 Frank：客户要什么货（机型 + 数量）—— 询单、拜访、热线回访共用这一块；
// 提交成询单后一键复制一段文字贴到 WhatsApp 群，中方看到就去系统里报价。
import React from 'react';
import { q, call } from '../db/client.js';
import * as Q from '../db/queries.js';
import { useApp, useData, Shared, CopyButton } from './ui.jsx';
import { AvailPill } from './DocPeek.jsx';
import Grid from './Grid.jsx';
import ModelPicker from './ModelPicker.jsx';
import FreeItem from './FreeItem.jsx';
import { ModelLink } from './Archives.jsx';
import { dDate } from '../lib/format.js';

const N = (v) => Number(v || 0);

export function useInqCatalog() {
  const { org, role } = useApp();
  return useData(async () => {
    const [cat, categories] = await Promise.all([call(role, `select * from app.inquiry_catalog($1) order by cat_sort, model`, [org]), q(Q.categories, [org])]);
    const catalog = cat.map((p) => ({ ...p, stock: [{ on_hand: N(p.avail), reserved: 0 }], prices: {}, shared_models: p.shared_models || [] }));
    return { catalog, categories };
  }, [org, role]).data;
}

// 存草稿 / 提交用的样子（不带整条物料，只带要的字段）
export const addLine = (lines, p) => (lines.some((x) => x.product_id === p.id) ? lines : [...lines, { product_id: p.id, code: p.code, model: p.model, category: p.category, shared_models: p.shared_models, band: p.band, qty: '' }]);
export const linesForSubmit = (lines) => lines.filter((l) => N(l.qty) > 0).map((l) => (l.product_id ? { product_id: l.product_id, qty: N(l.qty) } : { category_id: l.category_id, model: l.model, grade: l.grade, qty: N(l.qty), note: l.free_note }));
export const hasWant = (lines) => (lines || []).some((l) => N(l.qty) > 0);

export function WantLines({ cat, lines, onChange, id = 'want-lines' }) {
  if (!cat) return <div className="small muted">型号加载中…</div>;
  const set = (i, v) => onChange(lines.map((x, j) => (j === i ? { ...x, qty: v } : x)));
  return (<>
    <ModelPicker catalog={cat.catalog} categories={cat.categories} onPick={(p) => onChange(addLine(lines, p))} picked={new Set(lines.filter((l) => l.product_id).map((l) => l.product_id))}
      onUnpick={(p) => onChange(lines.filter((x) => x.product_id !== p.id))} showPrice={false}
      qtyOf={(id2) => lines.find((l) => l.product_id === id2)?.qty} onQty={(p, v) => onChange(lines.map((x) => (x.product_id === p.id ? { ...x, qty: v } : x)))} />
    <Grid id={id} noTools pin="model" rowKey={(l) => l._k} rows={lines.map((l, i) => ({ ...l, _k: String(i) }))} onDelete={(l, i, rs) => { const ks = new Set((rs || [l]).map((y) => y._k)); onChange(lines.filter((_, j) => !ks.has(String(j)))); }}
      empty="上面选型号，或在下面填客户要的没编码的货" columns={[
        { key: 'category', label: '种类', w: 110, value: (l) => l.category || '' },
        { key: 'model', label: '型号', w: 150, value: (l) => l.model, render: (l) => (l.product_id ? <ModelLink id={l.product_id} model={l.model} /> : <b>{l.model}</b>) },
        { key: 'shared', label: '通用性', w: 200, value: (l) => (l.shared_models || []).join(' / '), render: (l) => <Shared list={l.shared_models} /> },
        { key: 'band', label: '状态', w: 90, align: 'center', value: (l) => (['ok', 'low'].includes(l.band) ? '可售' : '可预订'), render: (l) => <AvailPill band={l.product_id ? l.band : 'none'} pid={l.product_id} /> },
        { key: 'qty', label: '需求数量', w: 100, fill: true, value: (l) => l.qty, edit: (l) => ({ type: 'number', value: l.qty, onChange: (v) => set(Number(l._k), String(v ?? '').replace(/\D/g, '')) }) },
      ]} />
    <div style={{ paddingTop: 8 }}><FreeItem label="客户要的、但我们没编码的货" categories={cat.categories} catalog={cat.catalog} onAdd={(x) => onChange([...lines, { model: x.model, category: x.category, category_id: x.category_id, grade: x.grade, qty: x.qty, free_note: x.note }])} /></div>
  </>);
}

// 贴到 WhatsApp 群的那段字（客户单据规则：不放我们的地址电话；这是内部群，客户名 / 编码 / 地点照写）
export function inqText({ iq_no, code, name, city, zone, market, staff, from, lines, note, want_on }) {
  const place = [zone || city, market].filter(Boolean).join(' · ');
  const head = `【询单${iq_no ? ' ' + iq_no : ''}】${code ? code + ' ' : ''}${name || ''}`;
  const sub = [place, staff ? `${from === 'visit' ? '拜访' : from === 'call' ? '回访' : '经手'} ${staff}` : ''].filter(Boolean).join(' · ');
  const body = (lines || []).filter((l) => N(l.qty) > 0).map((l) => `· ${[l.category, l.model].filter(Boolean).join(' ')}${l.grade ? ' ' + l.grade : ''} × ${N(l.qty)}`);
  return [head, sub, ...body, want_on ? `什么时候要：${dDate(want_on)}` : '', note ? `备注：${note}` : ''].filter(Boolean).join('\n');
}

export function CopyInq({ text, className = 'btn sm primary', label = '复制到 WhatsApp 群' }) {
  return <CopyButton text={text} label={label} done="已复制，去群里粘贴" className={className} what="询单" />;
}
