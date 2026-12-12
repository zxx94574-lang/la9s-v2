// 617 (Frank 12-12)：每张表的智能搜索 —— 一句话（中 / 英 / 法混着、写法不标准也行）→ 这张表的筛选 / 分组。
// 纯函数，不碰界面和数据库；Grid 把这张表的列和值交进来，拿回「我是这么理解的」小块。
// 认的顺序：① 统一写法 → ② 分组说法 → ③ 日期段 → ④ 拆词，每段从长到短：单号 → 这张表里的值（含近义词）→ 日期 → 型号（带通用）→ 名字包含 → 拼错一两个字母（虚线 ?）→ 普通文字。
// 改词：状态近义词在 SYN，列名的说法在 COLW，没意义的词在 STOP；改完在 tests/gridask.test.mjs 加一行。
import { parseWhen } from './askParse.js';

// 统一写法：全角半角、大小写、法语重音、多余空格
export const N = (s) => String(s ?? '').normalize('NFKC').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
const tight = (s) => N(s).replace(/[\s\-_./·]+/g, '');

// 状态 / 选项的近义词：key = 格子里显示的中文值（不分大小写），后面 = 别的说法
export const SYN = {
  待收款: ['欠钱', '欠款', '欠钱的', '没付', '没付钱', '未付', '没收钱', '没收款', '没结清', 'unpaid', 'due', 'owing', 'impaye', 'impayee', 'impayes', 'pas paye', 'non paye', 'a encaisser'],
  进行中: ['没完成', '未完成', '在做', 'en cours', 'in progress', 'ongoing', 'open'],
  已完成: ['完成', '完成了', '做完', 'done', 'completed', 'complete', 'finished', 'termine', 'terminee', 'fini', 'finie'],
  已取消: ['取消', '作废', '取消了', 'cancelled', 'canceled', 'annule', 'annulee'],
  超账期: ['超期', '逾期', '过期', 'overdue', 'late', 'en retard', 'retard'],
  签收照片没回: ['照片没回', '没回传', 'pas de photo', 'photo manquante', 'no photo'],
  未录: ['没录', '没录金蝶', '待录', '待录金蝶', 'not entered', 'non saisi'],
  已录: ['录了', '已录金蝶', 'entered', 'saisi'],
  已付清: ['付清', '收清', '结清', 'paid', 'paye', 'solde'],
  没付: ['未付'],
  付了一部分: ['部分付款', 'partial', 'partiel'],
  还没发: ['没发货', '未发货', '没出库', 'not shipped', 'pas livre', 'non livre'],
};
// 列名的别的说法（分组 / 指定日期列用）
const COLW = {
  客户: ['client', 'clients', 'customer', 'customers', 'cliente'], 销售员: ['vendeur', 'vendeuse', 'seller', 'sales', 'commercial', '业务员', '员工'],
  城市: ['ville', 'city'], 档位: ['tier', 'niveau', 'categorie client'], 单据阶段: ['阶段', '状态', 'statut', 'status', 'etape', 'stage'],
  机型: ['型号', 'modele', 'modeles', 'model', 'models'], 种类: ['类别', 'categorie', 'category', 'type'], 金蝶: ['kingdee', 'kd'],
  发货日期: ['发货', '发货时间', '出库', '出库日期', 'livraison', 'livre', 'shipped', 'shipping', 'expedition'], 创建时间: ['建单', '下单', '创建', 'cree', 'created', 'commande'],
};
// 问话里没意义的词（丢掉，不当搜索字）
const STOP = new Set(['的', '了', '吗', '呢', '和', '跟', '把', '看', '看看', '帮我', '我要', '给我', '找', '找一下', '查', '查一下', '订单', '单子', '所有', '全部',
  'the', 'of', 'a', 'an', 'and', 'with', 'in', 'on', 'for', 'show', 'me', 'find', 'all', 'orders', 'order', 'list',
  'de', 'du', 'des', 'la', 'le', 'les', 'et', 'en', 'pour', 'avec', 'commandes', 'commande', 'toutes', 'tous', 'montre', 'moi']);

const DATE_HINT = /\d|今天|昨天|前天|本周|这周|上周|本月|这个月|上个?月|月|季度?|今年|去年|年|周|today|yesterday|week|month|quarter|year|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|janv|fevr|mars|avril|mai|juin|juil|aout|sept|octo|nove|dece|hier|aujourd|semaine|mois|trimestre|annee/i;
// 一个词本身能当日期的一部分（多词日期「last week」「semaine dernière」「de décembre」整段认，夹了别的词就不整段认）
const DATE_JOIN = /^(last|this|past|next|ce|cette|cet|le|la|de|du|of|the|dernier|derniere|derniers|dernieres|passe|passee|premiere|first|second|third|fourth|deuxieme|troisieme|quatrieme|week|semaine|mois|annee|an|trimestre|quarter|month|year|jours?|days?|最近|近|过去|到|至|au|to)$/;
const SHIP_HINT = /发货|发的|出库|shipped|livr|expedi/i;

function lev(a, b) {   // 编辑距离（只用来猜拼错，短字串）
  if (Math.abs(a.length - b.length) > 2) return 9;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]); for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

// 列名认得哪些说法
const colWords = (c) => { const ws = [c.label, ...(c.alt || [])].map(N).filter(Boolean); for (const [k, v] of Object.entries(COLW)) if (ws.includes(N(k))) ws.push(...v.map(N)); return ws; };
const findCol = (cols, w) => { const x = N(w).replace(/^(按|根据)/, ''); if (!x) return null; return cols.find((c) => colWords(c).includes(x)) || cols.find((c) => colWords(c).some((y) => y.length >= 2 && (y.includes(x) || x.includes(y)) && x.length >= 2)) || null; };

/**
 * @param text  用户打的一句话
 * @param ctx   { cols: [{ key, label, alt?, isDate, isNum, values: [格子显示的值…], noLike? }], models?: (word) => null | { model, all: [型号…] }, now?: Date }
 * @returns { items: [{ kind: 'cond'|'group', sure, label, cond?, group? }], alts: [同上，拿不准的], rest: '剩下按字面搜的', open: { key, value } | null }
 */
export function gridAsk(text, ctx) {
  const now = ctx.now || new Date();
  const cols = ctx.cols || [];
  let t = N(text);
  const items = []; const alts = []; let open = null;
  if (!t) return { items, alts, rest: '', open };
  const add = (it) => { if (!items.some((x) => x.label === it.label)) items.push(it); };

  // ② 分组：按客户分组 / group by client / grouper par client / par vendeur
  const gre = /(?:按|根据)\s*(\S+?)\s*分组|group(?:ed)?\s+by\s+(\S+)|(?:re)?grouper\s+par\s+(\S+)|(?:^|\s)par\s+(\S+)/g;
  t = t.replace(gre, (m, a, b, c2, d) => { const c = findCol(cols, a || b || c2 || d); if (!c) return m; add({ kind: 'group', sure: true, label: `按${c.label}分组`, group: { key: c.key, dir: 'asc' } }); return ' '; });

  // 日期列：话里说「发货 / livré」就按发货日期，否则按第一个日期列
  const dCols = cols.filter((c) => c.isDate);
  const shipCol = dCols.find((c) => SHIP_HINT.test(c.label) || /ship/.test(c.key));
  const dCol = (SHIP_HINT.test(t) && shipCol) || dCols.find((c) => c !== shipCol) || dCols[0];
  if (shipCol && SHIP_HINT.test(t)) t = t.replace(/发货(?:日期|时间)?|发的|出库的?|shipped|livre[es]?|livraison|expedie[es]?/g, ' ');
  const dateItem = (a, b, say) => dCol && add({ kind: 'cond', sure: true, label: `${dCol.label}：${say}`, cond: { key: dCol.key, op: 'drange', a, b } });

  // ③ 日期段：12-01 到 12-05 / 12/1-12/5 / du 1/12 au 5/12
  t = t.replace(/(?:du\s+)?(\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?)\s*(?:到|至|~|–|—|-|au|to|a)\s*(\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?)/g, (m, x, y) => {
    const a = parseWhen(x, now), b = parseWhen(y, now); if (a[4] || b[4] || !dCol) return m;
    const [f, e] = a[0] <= b[1] ? [a[0], b[1]] : [b[0], a[1]]; dateItem(f, e, `${f.slice(5)} 到 ${e.slice(5)}`); return ' '; });

  // ④ 拆词，从长到短试
  const toks = t.split(' ').filter(Boolean);
  const used = new Array(toks.length).fill(false);
  const valueIdx = cols.filter((c) => !c.isDate && !c.isNum).map((c) => {
    const vals = [...new Set((c.values || []).map((v) => String(v ?? '').trim()).filter(Boolean))];
    const parts = [...new Set(vals.flatMap((v) => v.split(/\s+\/\s+|\s*[、;]\s*/)).map((x) => x.trim()).filter(Boolean))];
    return { c, vals, parts, few: parts.length <= 80 };
  });
  const tryWin = (w) => {
    const nw = N(w), tw = tight(w);
    if (!nw || STOP.has(nw)) return STOP.has(nw) ? 'skip' : null;
    // 型号（带通用）
    if (ctx.models && /[a-z]/.test(tw) && /\d/.test(tw)) {
      const m = ctx.models(tw.toUpperCase()); const mc = cols.find((c) => /机型|型号/.test(c.label));
      if (m && mc) { const more = m.all.filter((x) => x !== m.model); add({ kind: 'cond', sure: true, label: `${m.model}${more.length ? `（含通用 ${more.length} 个）` : ''}`, cond: { key: mc.key, op: 'in', vals: m.all }, models: m.all }); return 'ok'; }
    }
    // 单号：一串字母数字（≥ 6 位，带数字），整张表里某一格正好是它 → 打开；是某些格的一部分 → 包含
    if (/\d/.test(tw) && tw.length >= 6 && !/\s/.test(nw)) {
      for (const { c, parts } of valueIdx) {
        let exact = parts.filter((v) => tight(v) === tw);
        if (!exact.length) { const tail = parts.filter((v) => tight(v).endsWith(tw)); if (tail.length === 1) exact = tail; }   // 只打后面的数字（261212002）也算正好这一张
        if (exact.length) { add({ kind: 'cond', sure: true, label: `${c.label}：${exact[0]}`, cond: { key: c.key, op: 'contains', a: exact[0] } }); if (exact.length === 1) open = { key: c.key, value: exact[0] }; return 'ok'; }
      }
      for (const { c, parts } of valueIdx) if (parts.some((v) => tight(v).includes(tw))) { add({ kind: 'cond', sure: true, label: `${c.label} 包含 ${w.toUpperCase()}`, cond: { key: c.key, op: 'contains', a: w.toUpperCase() } }); return 'ok'; }
    }
    // 这张表里的值（状态、档位、城市…；连近义词 / 英法说法）
    for (const { c, parts, few } of valueIdx) {
      if (!few) continue;
      const hit = parts.find((v) => N(v) === nw || (SYN[v] || []).map(N).includes(nw) || (ctx.tr && ctx.tr(v).some((x) => N(x) === nw)));
      if (hit) { add({ kind: 'cond', sure: true, label: `${c.label}：${hit}`, cond: { key: c.key, op: 'contains', a: hit } }); return 'ok'; }
    }
    // 状态近义词对到「格子里含这个字」的列（阶段格里有好几个小块，值不是单个选项）
    for (const [k, syn] of Object.entries(SYN)) {
      if (N(k) !== nw && !syn.map(N).includes(nw)) continue;
      const c = valueIdx.find((x) => x.vals.some((v) => v.includes(k)))?.c;
      if (c) { add({ kind: 'cond', sure: true, label: `${c.label}：${k}`, cond: { key: c.key, op: 'contains', a: k } }); return 'ok'; }
    }
    // 日期（多个词时每个词都得像日期的一部分）
    if (dCol && DATE_HINT.test(nw) && nw.split(' ').every((x) => DATE_JOIN.test(x) || !parseWhen(x, now)[4])) { const d = parseWhen(nw, now); if (!d[4]) { dateItem(d[0], d[1], d[2]); return 'ok'; } }
    // 名字包含（客户、员工…）：≥ 3 个字母 / 2 个汉字
    if (nw.length >= (/[一-龥]/.test(nw) ? 2 : 3)) {
      for (const { c, parts } of valueIdx) {
        if (c.noLike) continue;
        const hits = parts.filter((v) => N(v).includes(nw));
        if (hits.length === 1) { add({ kind: 'cond', sure: true, label: `${c.label}：${hits[0]}`, cond: { key: c.key, op: 'contains', a: hits[0] } }); return 'ok'; }
        if (hits.length > 1 && hits.length <= 8) { add({ kind: 'cond', sure: true, label: `${c.label} 包含「${w}」`, cond: { key: c.key, op: 'contains', a: w } }); return 'ok'; }
      }
    }
    return null;
  };
  for (let n = Math.min(4, toks.length); n >= 1; n--) {
    for (let i = 0; i + n <= toks.length; i++) {
      if (used.slice(i, i + n).some(Boolean)) continue;
      const r = tryWin(toks.slice(i, i + n).join(' '));
      if (r) for (let k = i; k < i + n; k++) used[k] = true;
    }
  }
  // 剩下的：拼错一两个字母 → 虚线「?」，点了才算；其余按字面搜
  const rest = [];
  toks.forEach((w, i) => {
    if (used[i]) return;
    const nw = N(w);
    if (nw.length >= 4 && /[a-z]/.test(nw)) {
      let best = null;
      for (const { c, parts } of valueIdx) for (const v of parts) for (const piece of N(v).split(' ')) {
        if (piece.length < 4) continue; const d = lev(nw, piece); const lim = nw.length >= 7 ? 2 : 1;
        if (d <= lim && (!best || d < best.d)) best = { d, c, v };
      }
      if (best) { alts.push({ kind: 'cond', sure: false, label: `${best.c.label}：${best.v}`, cond: { key: best.c.key, op: 'contains', a: best.v }, from: w }); return; }
    }
    rest.push(w);
  });
  return { items, alts, rest: rest.join(' '), open };
}
