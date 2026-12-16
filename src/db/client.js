import { clearDataCache } from '../lib/dataCache.js';
// Browser database: PGlite (real PostgreSQL in WebAssembly) running the SAME migrations as production.
// Stored in IndexedDB so the demo survives reloads; falls back to memory if the browser blocks storage.
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { applyMigrations, seedDemo, USERS } from './bootstrap.js';
import { seedReal } from './realSeed.js';
import { SOP_DEFAULTS } from './sopDefaults.js';

// 真实数据版 (VITE_REAL=1): 同一套规则, 开局导入金蝶 / 飞书快照 (real-data.json, 不进代码仓库), 和演示版的浏览器数据完全分开
export const REAL = import.meta.env.VITE_REAL === '1';
// 测试版 (VITE_TEST=1, 11-22): 真实快照 + 自动生成的测试场景, 单独的浏览器库, 和真实版完全分开
export const TEST = import.meta.env.VITE_TEST === '1';
// 服务器版 (VITE_SERVER=1): 数据在 Supabase, 要登录; q / call 都走 server.js
export const SERVER = import.meta.env.VITE_SERVER === '1';
import { exec as srvExec, openServer } from './server.js';
let srvMe = null;
export const serverMe = () => srvMe;

// 服务器版不在浏览器里建库，用不到这 1 MB 多的迁移 SQL：条件是构建时就定死的常量，打包时整段会被去掉（12-02：首次打开少下载一大截）
const files = SERVER ? {} : import.meta.glob('../../supabase/migrations/*.sql', { query: '?raw', import: 'default', eager: true });
const MIGRATIONS = Object.keys(files).sort().map((k) => [k.split('/').pop(), files[k]]);
const SEED_VERSION = 'seed-15';
// 11-30 Frank「把真实版本的数据都倒进去、把测试的都删除、我要自己试」：测试版换新库（v2），开局 = 真实版同一份快照 + 员工包 + 批次包，不再生成测试场景；以后更新也不清空（跟真实版一样只补规则）
const DB_NAME = TEST ? 'idb://la9s-test-v2' : REAL ? 'idb://la9s-real-v1' : 'idb://la9s-demo-v2';

function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0; return String(h >>> 0); }
const FINGERPRINT = hash(MIGRATIONS.map(([n, s]) => n + s).join('\n') + SEED_VERSION);

let db = null;
let persistent = true;
let org = null;
let queue = Promise.resolve();

// claude.ai artifact build: the host only serves web file types, so the PGlite filesystem
// bundle and the pgcrypto extension ship as base64 .txt files next to the page.
async function pgliteOptions() {
  if (import.meta.env.VITE_ARTIFACT !== '1') return { extensions: { pgcrypto } };
  const bytes = async (u) => { const t = await (await fetch(u)).text(); const b = atob(t.trim()); const a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; };
  const [fs, crypto] = await Promise.all([bytes('./pglite-fs.txt'), bytes('./pgcrypto-ext.txt')]);
  const cryptoUrl = URL.createObjectURL(new Blob([crypto], { type: 'application/gzip' }));
  return {
    fsBundle: new Blob([fs]),
    extensions: { pgcrypto: { name: 'pgcrypto', setup: async () => ({ bundlePath: new URL(cryptoUrl) }) } },
  };
}

// serialize: set_config + statement must not interleave with another call
function exclusive(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

const migKeys = () => MIGRATIONS.map(([n, sql]) => [`mig:${n}`, hash(sql)]);

async function freshInstall(d) {
  await applyMigrations(d, MIGRATIONS);
  await d.exec(`create table public.demo_meta (k text primary key, v text)`);
  for (const [k, h] of migKeys()) await d.query(`insert into public.demo_meta values ($1,$2)`, [k, h]);
  let r;
  if (REAL) {
    const data = await (await fetch('./real-data.json', { cache: 'no-store' })).json();
    r = await seedReal(d, data.import, data.as_of);
    await d.query(`insert into public.demo_meta values ('snapshot',$1)`, [data.as_of]);
  } else r = await seedDemo(d);
  await d.query(`insert into public.demo_meta values ('fingerprint',$1),('org',$2)`, [FINGERPRINT, r.org]);
  return r.org;
}

export async function openDb(onProgress = () => {}) {
  if (SERVER) { onProgress('正在连接服务器…'); srvMe = await openServer(); org = srvMe.org; return { org, persistent: true }; }
  onProgress('正在启动数据库…');
  const opts = await pgliteOptions();
  try {
    // 11-30 深检：以前每一句查询（连只读的）都等 IndexedDB 落盘完才返回，一句约 50 毫秒，一页几十句就是几秒。
    // 现在：读不等落盘；会改数据的照旧等落盘完才算成功（下面 flush），所以存下来的保证和以前一样。
    db = new PGlite(DB_NAME, { ...opts, relaxedDurability: true });
    await db.waitReady;
  } catch (e) {
    console.warn('IndexedDB unavailable, using memory', e);
    persistent = false;
    db = new PGlite(opts);
    await db.waitReady;
  }
  const meta = await db.query(`select to_regclass('public.demo_meta') is not null as ok`);
  let fp = null;
  if (meta.rows[0].ok) {
    const r = await db.query(`select k, v from public.demo_meta`);
    const m = Object.fromEntries(r.rows.map((x) => [x.k, x.v]));
    fp = m.fingerprint; org = m.org;
  }
  if (fp && fp !== FINGERPRINT && REAL) {
    // 真实数据版: 不清空, 只补新的规则 (迁移). 中方确认导入的数据和在系统里录的东西都留着.
    onProgress('系统升级中：只加新功能，已有数据不动…');
    await upgradeInPlace(fp);
  } else if (fp !== FINGERPRINT) {
    if (fp) { onProgress('规则已更新，正在重建演示数据…'); await wipe(); }
    // 上次第一次打开到一半就被关掉 / 刷新了 (库建了一半, 还没写指纹): 先清掉半成品再重来, 不然会报 "already exists"
    else if ((await db.query(`select to_regnamespace('app') is not null as ok`)).rows[0].ok) await wipe();
    else onProgress(REAL ? '首次打开：正在导入金蝶 / 飞书数据（约 2400 个物料，要等十几秒）…' : '首次打开：正在加载业务规则和演示数据…');
    org = await freshInstall(db);
  }
  if (REAL) await applyPacks(onProgress);
  await flush();   // 装库 / 升级完，落盘了再放人进来
  return { org, persistent };
}

// 无损升级: 找出这个浏览器里已经跑过哪些迁移 → 只跑新的. 旧迁移被改过就停下, 绝不清空.
const LEGACY_SEEDS = ['seed-11', 'seed-10', 'seed-9'];
// 11-08: 这些迁移只有 create or replace function (不建表不改数据), 浏览器里记的旧文本和现在不一样时允许按现文本重跑 (Frank 真实版 0019 被挡住)
const REAPPLY_OK = new Set(['0019_customer_tier_inline.sql']);
async function upgradeInPlace(fp) {
  const rows = (await db.query(`select k, v from public.demo_meta where k like 'mig:%'`)).rows;
  let done = new Map(rows.map((r) => [r.k, r.v]));
  if (!done.size) {   // 10-31 以前的版本没记迁移, 用指纹反推跑到了第几个
    let k = -1;
    for (const seed of LEGACY_SEEDS) for (let i = MIGRATIONS.length; i > 0 && k < 0; i--) {
      if (hash(MIGRATIONS.slice(0, i).map(([n, s]) => n + s).join('\n') + seed) === fp) k = i;
    }
    if (k < 0) throw new Error('UPGRADE_BLOCKED: 认不出这个浏览器里的数据是哪个版本，为了不丢数据没有升级。请把这句话截图发给 Claude。');
    done = new Map(migKeys().slice(0, k));
  }
  const keys = migKeys();
  for (const [k, h] of done) {
    const cur = keys.find(([x]) => x === k);
    if (cur && cur[1] !== h && REAPPLY_OK.has(k.slice(4))) { done.delete(k); continue; }   // 只改函数的迁移: 文本变了就按新文本重跑一遍, 不动数据
    if (!cur || cur[1] !== h) throw new Error(`UPGRADE_BLOCKED: 旧规则 ${k.slice(4)} 被改过，为了不丢数据没有升级。请把这句话截图发给 Claude。`);
  }
  for (const [name, sql] of MIGRATIONS) {
    const k = `mig:${name}`;
    if (done.has(k)) continue;
    await db.exec(sql);
    await db.query(`insert into public.demo_meta values ($1,$2) on conflict (k) do update set v = excluded.v`, [k, hash(sql)]);
  }
  for (const [k, h] of keys) await db.query(`insert into public.demo_meta values ($1,$2) on conflict (k) do nothing`, [k, h]);
  await db.query(`update public.demo_meta set v = $1 where k = 'fingerprint'`, [FINGERPRINT]);
}

// 数据包: 中方确认过的数据 (员工档案等) 带版本号, 版本变了才导一次; 按来源记录更新, 不会重复
const PACKS = [['staff', './staff-pack.json', 'import_staff'], ['batches', './batch-pack.json', 'import_product_batches']];
async function applyPacks(onProgress) {
  // 新加的岗位 (比如销售主管) 在老的真实数据库里补一个岗位账号, 右上角才切得过去
  for (const [r, uid] of Object.entries(USERS)) {
    if (['boss', 'clerk'].includes(r)) continue;
    const has = (await db.query(`select 1 from app.members where user_id = $1`, [uid])).rows.length;
    if (has) continue;
    const e = (await db.query(`insert into app.employees (org_id, short_name, department, position) values ($1,$2,'系统','岗位账号') returning id`, [org, `${r}（岗位账号）`])).rows[0].id;
    await db.query(`insert into app.members (user_id, org_id, employee_id, roles) values ($1,$2,$3,$4)`, [uid, org, e, `{${r}}`]);
  }
  // 新加的 SOP (sopDefaults 里带 add 标记的): 老的真实库按标记补一次, 已有同名的不碰 (中方可能改过)
  const adds = [...new Set(SOP_DEFAULTS.filter((s) => s.add).map((s) => s.add))];
  for (const tag of adds) {
    const k = `sop:${tag}`;
    if ((await db.query(`select 1 from public.demo_meta where k = $1`, [k])).rows.length) continue;
    await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [USERS.admin]);
    try {
      for (const s of SOP_DEFAULTS.filter((x) => x.add === tag)) {
        if ((await db.query(`select 1 from app.sop_docs where org_id = $1 and title = $2`, [org, s.title])).rows.length) continue;
        await db.query(`select app.upsert_sop($1,null,$2,$3,$4,null)`, [org, s.dept, s.title, JSON.stringify(s.steps)]);
      }
    } finally { await db.query(`select set_config('request.jwt.claim.sub', '', false)`); }
    await db.query(`insert into public.demo_meta values ($1,'1') on conflict (k) do nothing`, [k]);
  }
  // 每个公司都要有的资金账户 (0044 四个 + 0048 Roland 公户): 新装的库迁移跑在建公司之前, 补一次; 已有同名不碰
  if (!(await db.query(`select 1 from public.demo_meta where k = 'acc:0048'`)).rows.length) {
    await db.query(`select app.ensure_cash_accounts(id) from app.orgs`);
    const f = Object.entries(files).find(([n]) => n.includes('0048_roland_accounts'));
    if (f) await db.exec(f[1]);
    await db.query(`insert into public.demo_meta values ('acc:0048','1') on conflict (k) do nothing`);
  }
  // 0063: 新装的库里上面这些账户是在迁移之后才建的 → 补一次「是不是公户 / 手续费率」(只补一次, 之后以账户设置里填的为准)
  if (!(await db.query(`select 1 from public.demo_meta where k = 'acc:0063'`)).rows.length) {
    await db.query(`update app.cash_accounts set is_public = true where holder_employee_id is not null and name like '%公户%' and not is_public`);
    await db.query(`update app.cash_accounts set fee_pct = 1 where kind in ('wave','orange') and fee_pct = 0`);
    await db.query(`insert into public.demo_meta values ('acc:0063','1') on conflict (k) do nothing`);
  }
  for (const [name, url, fn] of PACKS) {
    let pack = null;
    try { const r = await fetch(url, { cache: 'no-store' }); if (r.ok) pack = await r.json(); } catch { /* 没有这个包 */ }
    if (!pack?.version) continue;
    const cur = (await db.query(`select v from public.demo_meta where k = $1`, [`pack:${name}`])).rows[0]?.v;
    if (cur === pack.version) continue;
    onProgress(`正在导入已确认的数据：${pack.label || name}（${pack.version}）…`);
    await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [USERS.admin]);
    try { await db.query(`select app.${fn}($1,$2)`, [org, JSON.stringify(pack.rows)]); }
    finally { await db.query(`select set_config('request.jwt.claim.sub', '', false)`); }
    await db.query(`insert into public.demo_meta values ($1,$2) on conflict (k) do update set v = excluded.v`, [`pack:${name}`, pack.version]);
  }
}

async function wipe() {
  await db.exec(`drop schema if exists app cascade; drop schema if exists auth cascade; drop table if exists public.demo_meta;`);
}

export async function resetDemo() {
  if (SERVER) throw new Error('线上环境不能一键重置');
  const o = await exclusive(async () => { await wipe(); org = await freshInstall(db); return org; });
  await flush();
  return o;
}

export const getOrg = () => org;
export const isPersistent = () => persistent;

// read (as superuser; the demo shows everything to keep screens simple)
// 11-30 导入整库：把「导出整库」的 JSON 原样导回（真实版 → 测试版 / 换电脑 / 恢复备份）。整库替换，在一个事务里做，出错整个回滚
export async function restoreDump(dump, onProgress = () => {}) {
  if (SERVER) throw new Error('线上版不能在浏览器里导入整库');
  const data = dump?.data; if (!data || typeof data !== 'object') throw new Error('这不是「导出整库」的 JSON 文件');
  const out = await exclusive(() => db.transaction(async (tx) => {
    const cur = (await tx.query(`select table_name from information_schema.tables where table_schema = 'app' and table_type = 'BASE TABLE'`)).rows.map((r) => r.table_name);
    const names = cur.filter((t) => Array.isArray(data[t]));
    const newOrg = dump.org || data.orgs?.[0]?.id;
    const oldOrg = (await tx.query(`select v from public.demo_meta where k = 'org'`)).rows[0]?.v;
    await tx.exec(`set local session_replication_role = replica`);   // 导入时不跑触发器、不查外键（顺序无关，操作记录也不重复写）
    if (names.length) await tx.exec(`truncate table ${names.map((t) => `app."${t}"`).join(', ')} cascade`);
    const stats = [];
    for (const t of names) {
      const rows = data[t]; onProgress(`${t}（${rows.length}）`);
      if (!rows.length) { stats.push({ t, n: 0 }); continue; }
      const colsNow = (await tx.query(`select column_name, is_generated from information_schema.columns where table_schema = 'app' and table_name = $1`, [t])).rows;
      const keys = new Set(); rows.forEach((r) => Object.keys(r).forEach((k) => keys.add(k)));
      const cols = colsNow.filter((c) => c.is_generated !== 'ALWAYS' && keys.has(c.column_name)).map((c) => `"${c.column_name}"`);
      if (!cols.length) { stats.push({ t, n: 0 }); continue; }
      for (let i = 0; i < rows.length; i += 400) {
        await tx.query(`insert into app."${t}" (${cols.join(',')}) overriding system value select ${cols.join(',')} from jsonb_populate_recordset(null::app."${t}", $1::jsonb)`, [JSON.stringify(rows.slice(i, i + 400))]);
      }
      stats.push({ t, n: rows.length });
    }
    // 编号接着往下排（自增 / identity 列）
    const seqs = (await tx.query(`select c.table_name, c.column_name from information_schema.columns c where c.table_schema = 'app' and (c.is_identity = 'YES' or c.column_default like 'nextval%')`)).rows;
    for (const s of seqs) { if (!names.includes(s.table_name)) continue; await tx.query(`select setval(pg_get_serial_sequence('app."${s.table_name}"', '${s.column_name}'), coalesce((select max("${s.column_name}") from app."${s.table_name}"), 0) + 1, false)`); }
    // 导出文件里没有的新表（比这个备份新的功能）：里面系统自带的设置改挂到导进来的公司
    if (newOrg && oldOrg && newOrg !== oldOrg) {
      for (const t of cur.filter((x) => !names.includes(x))) {
        const has = (await tx.query(`select 1 from information_schema.columns where table_schema = 'app' and table_name = $1 and column_name = 'org_id'`, [t])).rows.length;
        if (has) await tx.query(`update app."${t}" set org_id = $1 where org_id = $2`, [newOrg, oldOrg]);
      }
      await tx.query(`update public.demo_meta set v = $1 where k = 'org'`, [newOrg]);
      org = newOrg;
    }
    await tx.query(`insert into public.demo_meta values ('restored', $1) on conflict (k) do update set v = excluded.v`, [JSON.stringify({ at: new Date().toISOString(), from: dump.exported_at, real: !!dump.real, tables: names.length, rows: stats.reduce((a, x) => a + x.n, 0) })]);
    return { tables: names.length, rows: stats.reduce((a, x) => a + x.n, 0), skipped: Object.keys(data).filter((k) => !cur.includes(k)) };
  }));
  await flush();
  return out;
}

// 把内存里的库写进浏览器存储，写完才返回
export async function flush() {
  if (SERVER || !db || !persistent) return;
  try { if (db.fs?.syncToFs) await db.fs.syncToFs(); else await db.syncToFs(); } catch (e) { console.warn('flush failed', e); }
}
// 这句会不会改数据：不是 select / with 开头的一律算会；select 里调了会写的函数（volatile）也算会
// 「照服务器跑」(12-01)：服务器上每一句都是用登录员工那个数据库角色跑的——只能读他该看的行、只能调对外的函数。
// 浏览器版平时用超级用户跑（什么都看得到），所以权限上的洞在本地看不出来。本机打开这个开关（localStorage la9s.strict = 1）后，
// 读和写都换成 authenticated 角色 + 当前岗位的身份，跟服务器一模一样；用来在上线前把「员工不该看到的」和「页面在服务器上会报错的」都找出来。
const STRICT = !SERVER && typeof window !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname) && (() => { try { return localStorage.getItem('la9s.strict') === '1'; } catch { return false; } })();
let curRole = 'admin';
export const setCurrentRole = (r) => { curRole = r || 'admin'; };
export const isStrict = () => STRICT;
const uidOf = (role) => (role === 'boss' && custUid ? custUid : USERS[role] || '');
// 「我是谁」：浏览器版 = 当前岗位那个演示身份；服务器版 = 登录的这个账号本人。页面里一律用这个，不要再写 USERS[role]
// （12-02 深检：服务器上打卡记录 / 请假 / 草稿 / 给我的指令 / 我的盘点任务 / 「我的」资料原来都按演示身份查，查到的是别人）
// 12-04：服务器上中方「以员工身份看」时，「我」= 那个员工（他的打卡、待办、草稿）
const vaUid = () => { try { return JSON.parse(sessionStorage.getItem('la9s.viewas') || 'null')?.uid || ''; } catch { return ''; } };
export const myUid = (role) => (SERVER ? (vaUid() || srvMe?.uid || '') : uidOf(role));
const runTagged = async (sql, params) => { try { return (await db.query(sql, params)).rows; } catch (e) { e.__sql = String(sql).replace(/\s+/g, ' ').slice(0, 160); throw e; } };
async function asUser(uid, onBehalf, fn) {
  await db.query(`select set_config('request.jwt.claim.sub', $1, false), set_config('app.on_behalf', $2, false)`, [uid, onBehalf || '']);
  if (STRICT) await db.exec(`set role authenticated`);
  try { return await fn(); }
  catch (e) { if (STRICT && e?.__sql !== undefined) (window.__strictErrs ||= []).push({ sql: e.__sql, msg: String(e.message).slice(0, 200) }); throw e; }
  finally { if (STRICT) await db.exec(`reset role`); await db.query(`select set_config('request.jwt.claim.sub', '', false), set_config('app.on_behalf', '', false)`); }
}
const needFlush = async (sql) => !/^\s*(select|with)\b/i.test(sql) || isWrite(sql);
// 只在本机：记下每一句查询，量「一页发了多少句、多少句是重复的」（服务器上一句 = 一次网络往返）
const QLOG = (!SERVER && typeof window !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname)) ? (window.__qlog = []) : null;
const qlog = (sql, params) => { if (QLOG) QLOG.push(`${sql.replace(/\s+/g, ' ').trim()} ¦ ${JSON.stringify(params)}`); };
export async function q(sql, params = []) {
  qlog(sql, params);
  if (SERVER) return srvExec(sql, params);
  const w = await needFlush(sql);
  const rows = await exclusive(async () => (STRICT ? asUser(uidOf(curRole), '', () => runTagged(sql, params)) : (await db.query(sql, params)).rows));
  if (w) await flush();
  return rows;
}

// business action as the current demo role → goes through the permission checks in SQL
// 客户用自己的账号登录后 (#/login), 「客户老板」岗位用他自己的身份, 不用演示身份
let custUid = null;
try { custUid = JSON.parse(localStorage.getItem('la9s.cust') || sessionStorage.getItem('la9s.cust') || 'null')?.user_id || null; } catch { /* */ }
export const setCustomerSession = (s, remember) => {
  clearDataCache();
  custUid = s?.user_id || null;
  try {
    localStorage.removeItem('la9s.cust'); sessionStorage.removeItem('la9s.cust');
    if (s) (remember ? localStorage : sessionStorage).setItem('la9s.cust', JSON.stringify(s));
  } catch { /* 浏览器禁存储: 只在本页有效 */ }
};
export const customerSession = () => { try { return JSON.parse(localStorage.getItem('la9s.cust') || sessionStorage.getItem('la9s.cust') || 'null'); } catch { return null; } };

// 不登录也能用的动作 (登录、改密码、游客询价): 用空身份调用, 只能走 SQL 里对外开放的函数
export function callAnon(sql, params = []) {
  if (SERVER) return Promise.reject(new Error('客户下单 / 游客入口还没开放'));
  return exclusive(() => asUser('', '', () => runTagged(sql, params)));
}

// 中方「以别人的身份查看」（11-28 Frank）：默认只看 —— 会改数据的一律拦下；解锁后用中方本人的身份写（创建人 = 中方）。
// 拦的办法：写操作都走 call()；SQL 里有 insert / update / delete，或调用了 volatile 的 app 函数 = 会改数据。查询照常放行。
let viewGuard = null;   // () => 'locked' | 'unlocked' | null
export const setViewGuard = (fn) => { viewGuard = fn; };
const VOL = new Map();
async function isWrite(sql) {
  if (/\b(insert\s+into|update\s+app\.|delete\s+from)\b/i.test(sql)) return true;
  const names = [...new Set([...sql.matchAll(/app\.([a-z_0-9]+)\s*\(/gi)].map((m) => m[1].toLowerCase()))];
  const miss = names.filter((n) => !VOL.has(n));
  if (miss.length) {
    const rs = await exclusive(async () => (await db.query(`select p.proname, bool_or(p.provolatile = 'v') as w from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.proname = any($1) group by 1`, [miss])).rows);
    miss.forEach((n) => VOL.set(n, !!rs.find((r) => r.proname === n)?.w));
  }
  return names.some((n) => VOL.get(n));
}
export async function call(role, sql, params = []) {
  qlog(sql, params);
  if (SERVER) return srvExec(sql, params);   // 线上: 一律用登录账号本人的身份, 岗位只决定看到哪些菜单
  const g = viewGuard?.();
  if (g && await isWrite(sql)) {
    if (g === 'locked') { const e = new Error('现在是「只看」：要改东西，先点顶上的「解锁修改」'); e.viewOnly = true; throw e; }
    role = 'admin';   // 已解锁：用中方本人的身份写，变更记录里标「代 X」
    return callAs(role, sql, params, viewWho?.() || '');
  }
  return callAs(role, sql, params);
}
let viewWho = null;   // () => 正在以谁的身份看（名字）
export const setViewWho = (fn) => { viewWho = fn; };
async function callAs(role, sql, params, onBehalf = '') {
  const w = await needFlush(sql);
  const rows = await exclusive(() => asUser(uidOf(role), onBehalf, () => runTagged(sql, params)));
  if (w) await flush();
  return rows;
}

export async function callValue(role, sql, params) {
  const rows = await call(role, sql, params);
  return rows[0] ? Object.values(rows[0])[0] : undefined;
}

// 只在本机 localhost 的演示 / 测试构建里露一个测试口子 (线上和 artifact 都没有)
if (!SERVER && typeof window !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname)) window.__la9sTest = { q, call: (...a) => call(...a), restore: (d) => restoreDump(d), dump: async () => { const m = await import('../lib/exportAll.js'); const x = await m.dumpAll(); return JSON.parse(JSON.stringify({ exported_at: new Date().toISOString(), real: true, org, data: x.data }, (k, v) => (typeof v === 'bigint' ? Number(v) : v))); } };
