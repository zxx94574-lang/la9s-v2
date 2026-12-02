// 服务器版 (VITE_SERVER=1): 数据在 Supabase 上, 前端用登录账号的身份读写.
// 通道: public.exec_sql (只读 SELECT / 调 app.* 业务函数, 受 RLS 和函数里的权限检查管) —— 线上演示环境用; 上线前换成具体接口.
import { createClient } from '@supabase/supabase-js';
import { inlineSql } from '../lib/sqlinline.js';

const URL = import.meta.env.VITE_SB_URL, KEY = import.meta.env.VITE_SB_KEY;
// 懒创建: 浏览器演示版 / 真实数据版没有服务器地址, 引入这个文件不能报错
let _sb = null;
const sbc = () => (_sb ||= createClient(URL, KEY, { auth: { persistSession: true, autoRefreshToken: true } }));

// 登录名 → 登录用的邮箱：工号（S001、s12…）→ 工号@staff.la9s.com（0116，中方在员工档案里设的密码）；带 @ 的原样用；别的是演示环境的岗位账号
export const loginEmail = (id) => {
  // 全角字符（中文输入法打出来的 Ｓ００）、中间的空格都先收拾掉；S 后面把字母 O 当成数字 0
  let s = String(id || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  if (s.includes('@')) return s;
  if (/^[a-z]{1,3}[o\d]{1,6}$/.test(s) && /o/.test(s.slice(1)) && /^[a-z]{1,3}/.test(s)) s = s.replace(/^([a-z]{1,3}?)([o\d]+)$/, (m, a, b) => a + b.replace(/o/g, '0'));
  if (/^[a-z]{0,3}\d{1,6}$/.test(s)) return `${s}@staff.la9s.com`;
  return `${s.replace(/_/g, '-')}@demo.la9s.com`;
};
export async function login(id, password) {
  const email = loginEmail(id);
  let { error } = await sbc().auth.signInWithPassword({ email, password });
  // 复制粘贴带进来的空格 / 全角字符：原样不对再收拾一下试一次
  const p2 = String(password || '').normalize('NFKC').trim();
  if (error && /invalid/i.test(error.message) && p2 && p2 !== password) ({ error } = await sbc().auth.signInWithPassword({ email, password: p2 }));
  if (error) throw new Error(/invalid/i.test(error.message) ? `工号或密码不对（系统认到的工号：${email.split('@')[0].toUpperCase()}）` : /banned/i.test(error.message) ? '这个账号被锁住或已停用，请找中方' : error.message);
}
// 忘记密码：记一条给中方的待办（0118）。工号对不对服务器都回同样的结果
export async function forgot(id) { const { error } = await sbc().rpc('staff_forgot', { p_login: loginEmail(id).split('@')[0] }); if (error) throw new Error(error.message); }
export async function logout() { await sbc().auth.signOut(); }

const clean = (s) => s.trim().replace(/;+\s*$/, '');
// 登录失效了（换了密码 / 账号被停 / 太久没用登录过期）：以前页面照旧开着、每句查询都悄悄失败，看起来像「数据没了」。
// 现在：先让登录服务续一次；续不上就回登录页（12-02 从服务器日志里看到的：一台电脑挂着失效的登录，每分钟白发两句）。
let hadSession = false, leaving = false;
// 回登录页之前先把本机存的那份失效登录清掉，不然刷新后又拿它去试，变成反复刷新
const toLogin = async () => { if (!hadSession || leaving || typeof window === 'undefined') return; leaving = true; try { await sbc().auth.signOut({ scope: 'local' }); } catch { /* 清不掉也照样回去 */ } window.location.reload(); };
const deadAuth = (error, status) => status === 401 || /JWT|NOT_AUTHENTICATED|permission denied for function exec_sql/i.test(error?.message || '');
export async function exec(sql, params = []) {
  const q = clean(inlineSql(sql, params));
  let { data, error, status } = await sbc().rpc('exec_sql', { q });
  if (error && deadAuth(error, status)) {
    const { data: r } = await sbc().auth.refreshSession().catch(() => ({ data: null }));
    if (r?.session) ({ data, error, status } = await sbc().rpc('exec_sql', { q }));
    else await toLogin();
  }
  if (error) {
    const e = new Error(error.message || String(error));
    if (deadAuth(error, status)) e.needLogin = true;
    throw e;
  }
  return data || [];
}

export async function openServer() {
  const { data } = await sbc().auth.getSession();
  if (!data?.session) { const e = new Error('请先登录'); e.needLogin = true; throw e; }
  hadSession = true;
  sbc().auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') toLogin(); });   // 别的标签页退出 / 续不上：这边也回登录页
  const rows = await exec('select org_id, roles, active from app.members where user_id = auth.uid()');
  if (!rows.length) { const e = new Error('这个账号还没有加入公司，请联系中方'); e.noMember = true; throw e; }
  const me = data.session.user;
  // 0116：工号账号还要问一句「要不要先改密码」。停用 / 锁住的账号 members.active = false，上面那句就已经查不到自己了
  let staff = null; try { staff = (await exec('select app.staff_me() as m'))[0]?.m || null; } catch { /* 老库没有这个函数 */ }
  exec('select app.staff_seen()').catch(() => {});   // 0120：记一下「上次登录」，不等它
  if (rows.every((r) => r.active === false)) { const e = new Error('这个账号已经停用，请联系中方'); e.noMember = true; throw e; }
  return { uid: me.id, org: rows[0].org_id, roles: [...new Set(rows.filter((r) => r.active !== false).flatMap((r) => r.roles || []))], email: me.email, persistent: true,
    staff, mustChange: !!staff?.must_change };
}
export async function changePassword(oldPw, newPw) {
  await exec('select app.staff_change_password($1,$2)', [oldPw, newPw]);
  // 密码在数据库里已经换了；当前这次登录接着用，不用重新登
}
