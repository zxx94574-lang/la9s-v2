// 「当前账户人」小块（Frank 12-05）：不在筛选条件里，是账号级别的范围 —— 这个账号从底层就只能看到这些。
// 数据范围本身由数据库定（0122 客户 / 拜访 / 回访 / 询单，0128 订单 / 打卡 / 请假 / 指令）；这个小块只是把它明着写出来。
//   kind = 'deal' 订单类   'cust' 客户类   'own' 只跟本人有关的（打卡、询单…）
import React from 'react';
import { q } from '../db/client.js';
import { useApp, useData, Info } from './ui.jsx';
import { ROLES, roleSet } from '../lib/domain.js';
import { getViewAs } from '../lib/viewAs.js';

const EXEC = ['sales', 'hotline', 'picker', 'recycler'];
const MGR = ['manager', 'sales_manager', 'recycle_manager'];
export function scopeOf(role, kind) {
  const rs = roleSet(role); const top = rs.some((r) => !EXEC.includes(r) && !MGR.includes(r));       // 中方、国家经理、财务、国内岗位…
  const mgr = rs.some((r) => MGR.includes(r));
  if (kind === 'deal') return top ? ['all', '看所有人的单'] : mgr ? ['team', '看所有人的单（本月的 + 没做完的）'] : ['me', role === 'picker' ? '只看我找货 / 经手的单' : '只看我经手的单'];
  if (kind === 'cust') return ['sales', 'recycler'].includes(role) ? ['me', '只看我的客户'] : ['sales_manager', 'recycle_manager'].includes(role) ? ['team', '看我的、手下的和没归属的客户'] : ['all', '看所有客户'];
  return top || mgr ? ['all', '看所有人的'] : ['me', '只看我自己的'];
}

export default function ScopeChip({ kind = 'deal', style }) {
  const { org, role, tick } = useApp();
  const va = getViewAs(); const preview = va?.kind === 'role' && !va?.uid;        // 「按岗位看」只换菜单和页面，数据还是自己账号的范围
  const { data: name } = useData(() => q(`select e.short_name from app.employees e where e.id = app.current_employee($1)`, [org]).then((r) => r?.[0]?.short_name).catch(() => null), [org, role, tick, va?.key]);
  if (!ROLES[role]) return null;
  const [lvl, text] = scopeOf(role, kind);
  const who = preview ? `${ROLES[role].label}（岗位预览）` : va?.uid && va?.kind === 'role' ? `${va.name}（岗位账号）` : va?.name || name || ROLES[role].label;
  return (
    <span className={`scope-chip ${lvl} ${preview ? 'pv' : ''}`} style={style}>
      <span className="sc-who">👤 {who}</span><span className="sc-what">{preview ? '数据还是你自己账号的范围' : text}</span>
      <Info>{preview
        ? <>现在是「按岗位看」：只把菜单和页面换成这个岗位的样子，<b>数据没有收窄</b>，看到的还是你自己账号能看的。要看某位员工实际能看到什么：点右上角头像 →「切换账号」选那个人。真正用这个岗位的账号登录时：{text}。</>
        : <>这是账号级别的范围，不是筛选条件：这个账号从底层就只能看到这些，下面的搜索、筛选都是在这个范围里再筛。{lvl === 'me' ? '别人的看不到，也搜不到。' : ''}范围跟岗位走，中方在员工档案里改岗位就跟着变。</>}</Info>
    </span>);
}
