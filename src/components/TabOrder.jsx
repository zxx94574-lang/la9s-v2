// 12-03 Frank：页签顺序中方自己拖，存一份全公司共用（员工看到的跟中方一样，员工自己没有这个 ⚙）。
// 存在 org_settings nav.tabOrder[key] = [页签 key...]；没存过 / 新加的页签按代码里的默认顺序排在后面。
import React, { useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Modal, SortList } from './ui.jsx';
import { friendlyError } from '../lib/format.js';

export function orderBy(items, keys) {
  if (!Array.isArray(keys) || !keys.length) return items;
  const pos = new Map(keys.map((k, i) => [k, i]));
  return items.map((x, i) => [x, pos.has(x[0]) ? pos.get(x[0]) : 1000 + i]).sort((a, b) => a[1] - b[1]).map(([x]) => x);
}

const loadNav = async (org) => (await q(`select value from app.org_settings where org_id = $1 and key = 'nav'`, [org]))[0]?.value || null;

// 页面里自己读（拿不到 App 的 navCfg 时用）
export function useTabOrder(key, items) {
  const { org } = useApp();
  const { data } = useData(() => loadNav(org), [org]);
  return orderBy(items, data?.tabOrder?.[key]);
}

export function TabOrderGear({ k, items, title = '调页签顺序' }) {
  const { org, role, toast, refresh } = useApp();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState(items);
  if (role !== 'admin') return null;
  const save = async (keys) => {
    try {
      const nav = (await loadNav(org)) || {};
      const tabOrder = { ...(nav.tabOrder || {}) };
      if (keys) tabOrder[k] = keys; else delete tabOrder[k];
      await call(role, `select app.set_org_setting($1,'nav',$2)`, [org, JSON.stringify({ ...nav, tabOrder })]);
      toast(keys ? '顺序已保存，所有人刷新后一样' : '已恢复默认顺序'); setOpen(false); refresh();
    } catch (e) { toast(friendlyError(e), 'err'); }
  };
  return <>
    <button type="button" className="gear-btn tab-gear" title={title} onClick={() => { setList(items); setOpen(true); }}>⚙</button>
    {open && <Modal title={title} onClose={() => setOpen(false)}
      footer={<><button type="button" className="btn ghost" onClick={() => save(null)}>恢复默认</button><span style={{ flex: 1 }} /><button type="button" className="btn ghost" onClick={() => setOpen(false)}>取消</button><button type="button" className="btn primary" onClick={() => save(list.map((x) => x[0]))}>保存</button></>}>
      <div className="small muted" style={{ marginBottom: 8 }}>按住 ⋮⋮ 上下拖。保存后全公司看到的顺序都一样，员工自己改不了。</div>
      <SortList items={list} keyOf={(x) => x[0]} onChange={setList}
        render={(x) => <span>{x[1]}</span>} />
    </Modal>}
  </>;
}
