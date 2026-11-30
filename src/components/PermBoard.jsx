// 权限总表（Frank 11-30 23:17：「权限太乱了，给我一个总表；做成多选，跟选货一个逻辑——点一下变绿，再点一下取消」）
// 一个地方管三样：这个岗位 ① 能看哪些页 ② 能做哪些事 ③ 客户端能看什么。先选岗位，下面全是小方块，绿 = 可以。改一个存一个。
// 存的地方没变：动作 → org_settings perm_matrix；页面 → org_settings nav.roles；客户端 → org_settings portal_matrix。
import React, { useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Info } from './ui.jsx';
import { PERM_GROUPS, PERM_ROLES, defaultRoles } from '../lib/perm.js';
import { ROLE_LABELS, hasAny } from '../lib/domain.js';
import { ITEMS, DEFAULT_GROUPS, visibleTo } from './Nav.jsx';
import { friendlyError } from '../lib/format.js';

const PM_ROWS = [['stock', '看具体库存片数', '不亮 = 只看 有货 / 少量 / 可预订'], ['price', '看价格（只看他自己那一档）', '游客没有档位，永远看不到价'], ['inquiry', '发询单', '不亮 = 这个入口不接询单，让他直接找销售员']];
const PM_DEF = { stock: ['boss', 'clerk'], price: ['boss'], inquiry: ['guest', 'boss', 'clerk'] };
const WHO = [...PERM_ROLES.map((r) => [r, ROLE_LABELS[r] || r, 'staff']), ['guest', '游客（没账号）', 'portal'], ['boss', '客户老板', 'portal'], ['clerk', '客户店员', 'portal']];
const CN_ONLY = ['admin', 'country_manager'];   // 只给中方 / 国家经理的页：不在这张表里开关（成本、利润、定价、规则）

const Chip = ({ on, lock, title, onClick, children }) => (
  <button type="button" className={`pchip ${on ? 'on' : ''} ${lock ? 'lock' : ''}`} aria-pressed={!!on} disabled={!!lock} title={title} onClick={onClick}>{on ? '✓ ' : ''}{children}</button>);

export default function PermBoard() {
  const { org, role, toast, refresh } = useApp();
  const [who, setWho] = useState('manager');
  const [tick, setTick] = useState(0);
  const { data } = useData(async () => {
    const rows = await q(`select key, value from app.org_settings where org_id = $1 and key in ('perm_matrix','nav','portal_matrix')`, [org]);
    const g = (k) => rows.find((r) => r.key === k)?.value;
    return { pm: g('perm_matrix') && typeof g('perm_matrix') === 'object' ? g('perm_matrix') : {}, nav: g('nav') || null, portal: g('portal_matrix') || {} };
  }, [org, tick]);
  if (!hasAny(role, ['admin']) || !data) return null;
  const kind = WHO.find(([k]) => k === who)[2];
  const save = async (key, value, msg) => {
    try { await call(role, `select app.set_org_setting($1,$2,$3)`, [org, key, value == null ? null : JSON.stringify(value)]); toast(msg || '已保存，立即生效'); setTick((x) => x + 1); refresh(); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  // ② 动作
  const actRoles = (k) => (Array.isArray(data.pm[k]) ? data.pm[k] : defaultRoles(k));
  const toggleAct = (k) => { const cur = new Set(actRoles(k)); if (cur.has(who)) cur.delete(who); else cur.add(who); save('perm_matrix', { ...data.pm, [k]: [...cur] }); };
  // ① 页面（空名单 = 全员；关掉一个岗位 = 名单变成「别的岗位」）
  const pageRoles = (r) => data.nav?.roles?.[r] || ITEMS[r][3];
  const pageLock = (r) => { const rs = ITEMS[r][3]; return rs.length > 0 && rs.every((x) => CN_ONLY.includes(x)); };
  const togglePage = (r) => {
    const cur = pageRoles(r); const on = visibleTo(r, who, data.nav);
    const base = cur.length ? cur : [...PERM_ROLES, 'country_manager', 'admin'];
    const next = on ? base.filter((x) => x !== who) : [...new Set([...base, who])];
    save('nav', { ...(data.nav || {}), roles: { ...(data.nav?.roles || {}), [r]: next } }, '已保存，这个岗位刷新后生效');
  };
  const staffPages = Object.keys(ITEMS).filter((r) => !r.startsWith('p/'));
  const groups = (data.nav?.groups?.length ? data.nav.groups : DEFAULT_GROUPS).filter((g) => g.id !== 'portal')
    .map((g) => ({ id: g.id, label: g.label, pages: staffPages.filter((r) => ITEMS[r][2] === g.id) })).filter((g) => g.pages.length);
  const rest = staffPages.filter((r) => !groups.some((g) => g.pages.includes(r)));
  if (rest.length) groups.push({ id: '_rest', label: '其他', pages: rest });
  // ③ 客户端
  const pHas = (k) => (Array.isArray(data.portal[k]) ? data.portal[k] : PM_DEF[k]).includes(who);
  const togglePortal = (k) => { const cur = new Set(Array.isArray(data.portal[k]) ? data.portal[k] : PM_DEF[k]); if (cur.has(who)) cur.delete(who); else cur.add(who); save('portal_matrix', { ...data.portal, [k]: [...cur] }, '已保存，客户端下次打开就按这个'); };
  const portalPages = Object.keys(ITEMS).filter((r) => r.startsWith('p/'));
  const togglePortalPage = (r) => { const cur = pageRoles(r); const next = cur.includes(who) ? cur.filter((x) => x !== who) : [...cur, who]; save('nav', { ...(data.nav || {}), roles: { ...(data.nav?.roles || {}), [r]: next } }); };
  const nAct = PERM_GROUPS.flatMap(([, l]) => l).filter(([k]) => actRoles(k).includes(who)).length;
  return (
    <div className="permb">
      <div className="permb-who">
        <span className="permb-l">先选岗位</span>
        <div className="chips">{WHO.map(([k, l, kd], i) => <React.Fragment key={k}>{i > 0 && WHO[i - 1][2] !== kd && <span className="permb-sep" />}<button type="button" className={`chip ${who === k ? 'on' : ''}`} onClick={() => setWho(k)}>{l}</button></React.Fragment>)}</div>
      </div>
      <div className="hint">绿色 = 这个岗位可以。点一下变绿，再点一下取消，改一个存一个。中方永远全开，不在这里。{who === 'sales_manager' && '销售主管自动包含销售员能做的事。'} <Info>某一个人要和岗位不一样：到「账号管理」给他换岗位或加一个岗位（一个人可以挂几个岗位）。某一个客户要例外：在他的客户档案「客户账号能看什么」里单独开关。</Info></div>
      {kind === 'staff' ? <>
        <div className="permb-sec"><div className="permb-h">能看的页面 <span className="muted small">灰底带锁 = 只给中方的页（成本、利润、定价、规则）</span></div>
          {groups.map((g) => <div key={g.id} className="permb-row"><span className="permb-l">{g.label}</span>
            <div className="permb-chips">{g.pages.map((r) => <Chip key={r} on={!pageLock(r) && visibleTo(r, who, data.nav)} lock={pageLock(r)} title={pageLock(r) ? '只给中方' : ''} onClick={() => togglePage(r)}>{data.nav?.labels?.[r] || ITEMS[r][1]}</Chip>)}</div></div>)}
        </div>
        <div className="permb-sec"><div className="permb-h">能做的事 <span className="muted small">现在亮着 {nAct} 项</span></div>
          {PERM_GROUPS.map(([g, list]) => <div key={g} className="permb-row"><span className="permb-l">{g}</span>
            <div className="permb-chips">{list.map(([k, l]) => <Chip key={k} on={actRoles(k).includes(who)} onClick={() => toggleAct(k)}>{l}</Chip>)}</div></div>)}
        </div>
      </> : <>
        <div className="permb-sec"><div className="permb-h">客户端能看什么 <span className="muted small">成本、别的档位的价，任何客户永远看不到</span></div>
          <div className="permb-row"><span className="permb-l">数据</span><div className="permb-chips">{PM_ROWS.map(([k, l, tip]) => <Chip key={k} on={!(k === 'price' && who === 'guest') && pHas(k)} lock={k === 'price' && who === 'guest'} title={tip} onClick={() => togglePortal(k)}>{l}</Chip>)}</div></div>
          {who !== 'guest' && <div className="permb-row"><span className="permb-l">页面</span><div className="permb-chips">{portalPages.map((r) => <Chip key={r} on={pageRoles(r).includes(who)} onClick={() => togglePortalPage(r)}>{data.nav?.labels?.[r] || ITEMS[r][1]}</Chip>)}</div></div>}
        </div>
      </>}
      <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
        <span className="small muted">恢复默认只动「能做的事」和「客户端数据」；页面的默认在「调整侧栏」里恢复。</span><span className="grow" />
        <button type="button" className="btn sm" onClick={async () => { await save('perm_matrix', null, '「能做的事」已恢复默认'); }}>能做的事 → 恢复默认</button>
        <button type="button" className="btn sm" onClick={async () => { await save('portal_matrix', null, '「客户端数据」已恢复默认'); }}>客户端 → 恢复默认</button>
      </div>
    </div>);
}
