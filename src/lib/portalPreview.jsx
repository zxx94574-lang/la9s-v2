// 12-04 Frank：中方自己也要能看「客户下单端」长什么样（要结合实际运营不断调）。
// 中方打开客户端的页面 = 预览：顶上挑一个客户，页面按这个客户的数据显示；只看，不能替客户下单。
import React from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Choice } from '../components/ui.jsx';

const KEY = 'la9s.portal.cust';
export const previewCust = () => { try { return sessionStorage.getItem(KEY) || ''; } catch { return ''; } };
export async function portalMe(role, org, preview) {
  const [me] = await call(role, `select * from app.portal_me()`).catch(() => []);
  if (me?.customer_id) return me;
  const c = previewCust();
  return preview && c ? { customer_id: c, hq_org: org, store_id: null, role: 'boss', preview: true } : null;
}
export function PortalPreviewBar() {
  const { org, refresh } = useApp();
  const { data } = useData(() => q(`select id, coalesce(code, temp_code) as code, name from app.customers where org_id = $1 and status = 'active' order by name`, [org]), [org]);
  const cur = previewCust();
  return (
    <div className="banner info row" style={{ gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
      <b>客户端预览</b><span className="small">这是客户老板 / 门店看到的页面。挑一个客户，按他的数据显示；只看，不会真的下单。</span>
      <span className="grow" />
      <div style={{ minWidth: 220 }}><Choice flat={false} value={cur} placeholder={data ? '挑一个客户…' : '加载中…'} options={(data || []).map((c) => [c.id, c.name, c.code])}
        onChange={(v) => { try { sessionStorage.setItem(KEY, v || ''); } catch { /* ignore */ } refresh(); }} /></div>
    </div>);
}
