import { clearDataCache, openDisk, setDiskScope } from '../lib/dataCache.js';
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
  if (error) throw new Error(/invalid/i.test(error.message) ? `工号或密码不对（系统认到的工号：${email.split('@')[0].toUpperCase()}）` : /banned/i.test(error.message) ? '这个账号还锁着（或已停用）：请中方在「员工档案」里给你设密码 / 解锁' : error.message);
}
// 忘记密码：记一条给中方的待办（0118）。工号对不对服务器都回同样的结果
export async function forgot(id) { const { error } = await sbc().rpc('staff_forgot', { p_login: loginEmail(id).split('@')[0] }); if (error) throw new Error(error.message); }
export async function logout() { await sbc().auth.signOut(); }

const clean = (s) => s.trim().replace(/;+\s*$/, '');
// 12-04（0126）这台设备的编号：第一次打开时生成一个，存在这台设备的浏览器里；清了浏览器数据 = 算新设备，要中方再批一次
export function devKey() {
  try { let k = localStorage.getItem('la9s.devid'); if (!k) { k = (crypto.randomUUID?.() || String(Date.now()) + Math.random().toString(36).slice(2)); localStorage.setItem('la9s.devid', k); } return k; } catch { return ''; }
}
export const devKind = () => (/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) ? 'phone' : 'pc');
export function devLabel() {
  const u = navigator.userAgent;
  const os = /iPhone|iPad/.test(u) ? 'iPhone' : /Android/.test(u) ? 'Android' : /Mac OS X/.test(u) ? 'Mac' : /Windows/.test(u) ? 'Windows' : /Linux/.test(u) ? 'Linux' : '其他';
  const br = /Edg\//.test(u) ? 'Edge' : /OPR\//.test(u) ? 'Opera' : /Chrome\//.test(u) ? 'Chrome' : /Firefox\//.test(u) ? 'Firefox' : /Safari\//.test(u) ? 'Safari' : '浏览器';
  return `${os} · ${br}`;
}
// 中方「以员工身份看」时带上那个员工的登录 id（服务器在只读子事务里用他的身份跑，lib/viewAs.js 存在 sessionStorage）
const viewAsUid = () => { try { const v = JSON.parse(sessionStorage.getItem('la9s.viewas') || 'null'); return v?.uid || ''; } catch { return ''; } };
const rpcExec = (q) => { let b = sbc().rpc('exec_sql', { q }).setHeader('x-la9s-device', devKey()); const va = viewAsUid(); if (va) b = b.setHeader('x-la9s-viewas', va).setHeader('x-la9s-actas', '1'); return b; };   // 12-07 Frank：用员工的账号 = 直接能改（server/0005，操作记在他名下并带 acted_by）
// 登录失效了（换了密码 / 账号被停 / 太久没用登录过期）：以前页面照旧开着、每句查询都悄悄失败，看起来像「数据没了」。
// 现在：先让登录服务续一次；续不上就回登录页（12-02 从服务器日志里看到的：一台电脑挂着失效的登录，每分钟白发两句）。
let hadSession = false, leaving = false;
// 回登录页之前先把本机存的那份失效登录清掉，不然刷新后又拿它去试，变成反复刷新
const toLogin = async () => { if (!hadSession || leaving || typeof window === 'undefined') return; leaving = true; try { await sbc().auth.signOut({ scope: 'local' }); } catch { /* 清不掉也照样回去 */ } window.location.reload(); };
const deadAuth = (error, status) => status === 401 || /JWT|NOT_AUTHENTICATED|permission denied for function exec_sql/i.test(error?.message || '');
// 12-19 体检：一页里同一句查询被十几个组件各发一遍（一个待办页 200 句，org_settings 那句发了 196 次），
// 几十句同时砸到服务器 → 互相拖慢，有的等 8 秒被服务器掐掉（statement timeout）。两道闸：
// ① 同一句只读查询：正在路上的共用一个结果；刚取回来的 1.5 秒内（设置 5 秒）不再发。任何可能改数据的语句一发，全部作废重取。
// ② 同时最多 6 句在路上，其余排队；会改数据的语句插队到最前面。
const READ_ONLY = (q) => /^\s*(select|with)\b/i.test(q) && !/^\s*select\s+app\.\w+\s*\(/i.test(q) && !/\bfrom\s+app\.\w+\s*\(/i.test(q) && !/\b(insert|update|delete)\b/i.test(q);
const flying = new Map(); const fresh = new Map(); let gen = 0;
let active = 0; const waiting = [];
// 12-22：后台预取（Warmer）发的排在另一条队里，最多占 3 个位子；你点开的页面永远先走
let warmNow = false; let warmOn = 0; const warmQ = [];
export const asWarm = (fn) => { warmNow = true; try { return fn(); } finally { warmNow = false; } };
const pump = () => { while (active < 6 && waiting.length) { active += 1; waiting.shift()(); } while (active < 4 && warmOn < 3 && !waiting.length && warmQ.length) { active += 1; warmOn += 1; warmQ.shift()(); } };
const slot = (first, warm) => new Promise((res) => { if (warm) warmQ.push(res); else if (first) waiting.unshift(res); else waiting.push(res); pump(); });
const free = (warm) => { active -= 1; if (warm) warmOn -= 1; pump(); };
if (typeof window !== 'undefined') { window.__la9sBusy = () => active - warmOn >= 2 || waiting.length > 0; window.__la9sWarmIdle = () => warmOn === 0 && warmQ.length === 0; }   // 后台预取（Warmer）看这个：前台还在取数就先等
export async function exec(sql, params = []) {
  const warm = warmNow;
  const q = clean(inlineSql(sql, params));
  // 单取一个设置（全站 1/4 的查询都是这一句、只是 key 不同）：整张设置表才十几 KB，一次取回来大家分
  const one = q.match(/^\s*select\s+value\s+from\s+app\.org_settings\s+where\s+org_id\s*=\s*'([0-9a-f-]{36})'\s+and\s+key\s*=\s*'([^']+)'\s*$/i);
  if (one) { const all = await (warm ? asWarm : (f) => f())(() => exec(`select key, value from app.org_settings where org_id = '${one[1]}'`)); const r = all.find((x) => x.key === one[2]); return r ? [{ value: r.value }] : []; }
  if (!READ_ONLY(q) && warm) { await slot(false, true); try { return await exec1(q); } finally { free(true); } }   // 后台预取的函数读：不作废前台刚取回来的
  if (!READ_ONLY(q)) { gen += 1; fresh.clear(); await slot(true); try { return await exec1(q); } finally { free(); gen += 1; fresh.clear(); } }
  const k = `${viewAsUid()}|${q}`; const now = Date.now();
  const f = fresh.get(k); if (f && now - f.at < (q.includes('app.org_settings') ? 5000 : 1500)) return f.data;
  if (flying.has(k) && (warm || !flying.get(k).warm)) return flying.get(k);
  const g0 = gen;
  const p = (async () => { await slot(false, warm); try { const d = await exec1(q); if (g0 === gen) { fresh.set(k, { at: Date.now(), data: d }); if (fresh.size > 400) fresh.delete(fresh.keys().next().value); } return d; } finally { free(warm); if (flying.get(k) === p) flying.delete(k); } })();
  p.warm = warm; flying.set(k, p);
  return p;
}
async function exec1(q) {
  let { data, error, status } = await rpcExec(q);
  if (error && deadAuth(error, status)) {
    const { data: r } = await sbc().auth.refreshSession().catch(() => ({ data: null }));
    if (r?.session) ({ data, error, status } = await rpcExec(q));
    else await toLogin();
  }
  if (error) {
    const e = new Error(error.message || String(error));
    if (deadAuth(error, status)) e.needLogin = true;
    throw e;
  }
  return data || [];
}

const BOOT = 'la9s.boot';
export async function openServer() {
  const { data } = await sbc().auth.getSession();
  if (!data?.session) { const e = new Error('请先登录'); e.needLogin = true; throw e; }
  hadSession = true;
  let lastUid = data?.session?.user?.id || '';
  await Promise.race([openDisk(`${lastUid}|${viewAsUid()}`), new Promise((r) => setTimeout(r, 400))]);   // 本机存的数先读回来（最多等 0.4 秒，读不到照常开）
  sbc().auth.onAuthStateChange((ev, se) => { const u = se?.user?.id || ''; if (u !== lastUid) { lastUid = u; setDiskScope(`${u}|${viewAsUid()}`); clearDataCache(); } if (ev === 'SIGNED_OUT') toLogin(); });   // 别的标签页退出 / 续不上：这边也回登录页
  const me = data.session.user; const bk = `${me.id}|${viewAsUid()}`;
  const ask = async () => {
    // 0116：工号账号还要问一句「要不要先改密码」。停用 / 锁住的账号 members.active = false，第一句就已经查不到自己了
    const [rows, staff] = await Promise.all([exec('select org_id, roles, active from app.members where user_id = auth.uid()'),
      exec('select app.staff_me() as m').then((r) => r[0]?.m || null, () => null)]);   // 老库没有这个函数
    if (!rows.length) { const e = new Error('这个账号还没有加入公司，请联系中方'); e.noMember = true; throw e; }
    if (rows.every((r) => r.active === false)) { const e = new Error('这个账号已经停用，请联系中方'); e.noMember = true; throw e; }
    const out = { uid: me.id, org: rows[0].org_id, roles: [...new Set(rows.filter((r) => r.active !== false).flatMap((r) => r.roles || []))], email: me.email, persistent: true, staff, mustChange: !!staff?.must_change };
    try { if (out.mustChange || !out.org) localStorage.removeItem(BOOT); else localStorage.setItem(BOOT, JSON.stringify({ k: bk, t: Date.now(), out })); } catch { /* 存不了就每次问 */ }
    return out;
  };
  const seen = () => { exec('select app.staff_seen()').catch(() => {}); };   // 0120：记一下「上次登录」，不等它
  // 12-22：上次这个人登录过、本机记着他是谁 → 马上开门（页面先显示上次的数），后台再问服务器；岗位变了 / 被停用了立刻换过来。
  // 能看什么一直是服务器说了算，这里只省掉开门前那一秒多的等待。
  let was = null; try { const b = JSON.parse(localStorage.getItem(BOOT) || 'null'); if (b?.k === bk && Date.now() - b.t < 3 * 864e5) was = b.out; } catch { /* 没有就照旧等 */ }
  if (was) {
    const sig = (x) => JSON.stringify([x.org, [...x.roles].sort(), x.mustChange, x.staff?.active]);
    ask().then((now) => { if (!now.staff && was.staff) return; if (sig(now) !== sig(was)) { clearDataCache(); setTimeout(() => location.reload(), 300); } else seen(); },
      (e) => { if (e.noMember) { try { localStorage.removeItem(BOOT); } catch { /* */ } clearDataCache(); setTimeout(() => location.reload(), 300); } });   // 网络不通：先用着，每句查询自己会报
    return was;
  }
  const out = await ask(); seen(); return out;
}
export async function changePassword(oldPw, newPw) {
  await exec('select app.staff_change_password($1,$2)', [oldPw, newPw]);
  // 密码在数据库里已经换了；当前这次登录接着用，不用重新登
}
