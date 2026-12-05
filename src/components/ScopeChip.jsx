// 「当前账户人」小块（Frank 12-05）：不在筛选条件里，是账号级别的范围 —— 这个账号从底层就只能看到这些。
// 数据范围本身由数据库定（0122 客户 / 拜访 / 回访 / 询单，0128 订单 / 打卡 / 请假 / 指令）；这个小块只是把它明着写出来。
//   kind = 'deal' 订单类   'cust' 客户类   'own' 只跟本人有关的（打卡、询单…）
import React, { useEffect, useState } from 'react';
import { useApp, Info } from './ui.jsx';
import { t } from '../lib/i18n.js';
import { Avatar, useMe, meName, currentUid, useViewAs } from './MePanel.jsx';
import { ROLES, roleSet } from '../lib/domain.js';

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
  const { role } = useApp();
  const va = useViewAs(); const preview = va?.kind === 'role' && !va?.uid;        // 没有岗位账号的岗位（回收）：只换菜单，数据没收窄
  const uid = currentUid(role); const me = useMe(uid);
  const [, bump] = useState(0);
  useEffect(() => { const f = () => bump((x) => x + 1); window.addEventListener('la9s:avatar', f); return () => window.removeEventListener('la9s:avatar', f); }, []);   // 换了头像这里马上跟着换
  if (!ROLES[role]) return null;
  const [lvl, text] = scopeOf(role, kind);
  // 12-05 Frank：照右上角那块账号信息 —— 头像（没传 = 名字第一个字）+ 缩略名 + 职位；范围说明收进 ⓘ
  const name = preview ? t(ROLES[role].label) : meName(me, role);
  const pos = preview ? '岗位预览' : (me?.position || t(ROLES[role].label));
  return (
    <span className={`scope-chip ${lvl} ${preview ? 'pv' : ''}`} style={style}>
      <Avatar uid={uid} name={name} size={22} />
      <span className="sc-who">{name}</span>{pos && pos !== name && <span className="sc-what">{pos}</span>}
      <Info>{preview
        ? <>现在是「按岗位看」：这个岗位没有岗位账号，只把菜单和页面换成它的样子，<b>数据没有收窄</b>。真正用这个岗位的账号登录时：{text}。</>
        : <><b>{text}。</b>这是账号级别的范围，不是筛选条件：这个账号从底层就只能看到这些，下面的搜索、筛选都是在这个范围里再筛。{lvl === 'me' ? '别人的看不到，也搜不到。' : ''}范围跟岗位走，中方在员工档案里改岗位就跟着变。</>}</Info>
    </span>);
}
