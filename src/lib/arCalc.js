// 应收与催账（2026-11-30 应收制度，12-01 生效）的算法——纯函数，页面和测试共用。
// 应收 = 出库 − 收款（收款默认冲最老的单），所以每张单的未收 + 首次出库日就是账龄的来源，不手填。
const N = (v) => Number(v || 0);

// 制度参数（都可调，存 org_settings.ar_policy）。6–9 个月制度原文没写，pct = null 表示「还没定」，测算时不扣并报警。
export const AR_POLICY = {
  unsigned_days: 2, unverified_days: 2,   // 出库没签收 / 收款没确认到账 超过几天算「没了结」
  return_same_day: true,          // 退货必须收到当天跟客户对清（有凭证）；过了当天没对清，这位客户不让出库
  cash_overnight: true,           // 547（Frank 11-30）：没设账期 = 现金客户，当天结清；过夜没结清 → 红、紧急、不再出货（底线，中方也不能放行）
  interest_pct: 1,                // 月利率 %
  brackets: [                     // 本金按账龄扣（月）
    { lo: 0, hi: 1, pct: 0 }, { lo: 1, hi: 3, pct: 0 }, { lo: 3, hi: 6, pct: 50 },
    { lo: 6, hi: 9, pct: null }, { lo: 9, hi: 12, pct: 75 }, { lo: 12, hi: null, pct: 100 }],
  shares: [                       // 谁承担（name 空着 = 这个岗位现在没人；vacant_to = 没人时并给第几位）
    { title: '中方（国内）', name: '', pct: 20 },   // Frank 11-30：三方 = 国内、项目经理、项目主管；比例是 Claude 照制度原文先放的，可改
    { title: '项目经理', name: '汪波', pct: 40 },
    { title: '项目主管', name: 'Frank', pct: 40 }],
};
export const policyOf = (v) => ({ ...AR_POLICY, ...(v || {}), brackets: v?.brackets?.length ? v.brackets : AR_POLICY.brackets, shares: v?.shares?.length ? v.shares : AR_POLICY.shares });

export const BUCKETS = [[0, 1, '0–1 个月'], [1, 3, '1–3 个月'], [3, 6, '3–6 个月'], [6, 9, '6–9 个月'], [9, 12, '9–12 个月'], [12, null, '12 个月以上']];
export const monthsOf = (days) => Math.max(0, N(days)) / 30;
export const bucketIx = (days) => { const m = monthsOf(days); const i = BUCKETS.findIndex(([lo, hi]) => m >= lo && (hi == null || m < hi)); return i < 0 ? BUCKETS.length - 1 : i; };
export const daysBetween = (a, b) => Math.floor((new Date(`${String(b).slice(0, 10)}T00:00:00Z`) - new Date(`${String(a).slice(0, 10)}T00:00:00Z`)) / 864e5);

// 信用类型（547）：没设账期也没设额度 = 现金客户（当天结清）；设了就是账期 / 额度。HQ 备案是另一回事（制度要求，单独一列）
export const isCash = (c) => N(c.credit_days) === 0 && c.credit_limit == null;
export function creditType(c) {
  const days = N(c.credit_days) > 0, lim = c.credit_limit != null;
  return days && lim ? 'both' : lim ? 'limit' : days ? 'days' : 'cash';
}
export const CREDIT_TYPE = { cash: '现结', days: '账期', limit: '额度', both: '账期 + 额度' };
export const FILING = { none: '未备案', pending: '审批中', approved: '已备案', rejected: '已驳回' };
export const FILING_TONE = { none: 'gray', pending: 'amber', approved: 'green', rejected: 'red' };

// 一个客户的应收全貌。deals = 这位客户还没收清的单 [{ due, first_shipped_at, biz_no, deal_id }]（XOF）
export function customerAr(c, deals, today) {
  const rows = (deals || []).filter((d) => N(d.due) > 0).map((d) => ({ ...d, due: N(d.due), age: d.first_shipped_at ? daysBetween(d.first_shipped_at, today) : 0 }))
    .sort((x, y) => y.age - x.age);
  const due = rows.reduce((t, d) => t + d.due, 0);
  const buckets = BUCKETS.map(() => 0); for (const d of rows) buckets[bucketIx(d.age)] += d.due;
  const type = creditType(c); const filed = c.hq_filing === 'approved';
  // 超出 HQ 批的范围的那部分：没备案 = 全部；备了案 = 超账期的单 + 超额度的部分（两者取大，不重复算）
  let out = [];
  if (!filed) out = rows.map((d) => ({ ...d, out: d.due, lateDays: d.age, why: '没备案' }));
  else {
    const overdue = rows.filter((d) => c.credit_days != null && d.age > N(c.credit_days)).map((d) => ({ ...d, out: d.due, lateDays: d.age - N(c.credit_days), why: '超账期' }));
    out = overdue;
    let extra = c.credit_limit != null ? due - N(c.credit_limit) - overdue.reduce((t, d) => t + d.out, 0) : 0;
    for (const d of rows) {   // 超额度多出来的，从最老的没超期的单上算
      if (extra <= 0) break;
      if (overdue.some((o) => o.deal_id === d.deal_id)) continue;
      const take = Math.min(extra, d.due); out.push({ ...d, out: take, lateDays: d.age, why: '超额度' }); extra -= take;
    }
  }
  const cash = isCash(c); const cashRows = cash ? rows.filter((d) => d.age >= 1) : [];   // 现金客户：过了夜还没结清的单
  const outAmt = out.reduce((t, d) => t + d.out, 0);
  const overLimit = filed && c.credit_limit != null ? Math.max(0, due - N(c.credit_limit)) : 0;
  const overdueAmt = filed ? out.filter((d) => d.why === '超账期').reduce((t, d) => t + d.out, 0) : 0;
  return { type, filed, due, rows, buckets, oldest: rows[0]?.age ?? null, out, outAmt, overLimit, overdueAmt, cash, cashOver: cashRows.reduce((t, d) => t + d.due, 0), cashOverN: cashRows.length,
    alarm: !filed && due > 0,                                   // 没备案却有欠款：制度里算国家经理重大失职，必须醒目
    near3m: rows.some((d) => monthsOf(d.age) >= 2.5 && monthsOf(d.age) < 3) };   // 快到 3 个月（3 个月起扣本金）
}

// 月度扣款测算：利息 = 超范围金额 × 月利率 × 月数（不满一个月按天折）；本金按账龄档扣；再按承担比例分
export function penaltyOf(list, policy) {
  const p = policyOf(policy); const undecided = new Set();
  const rows = []; let interest = 0, principal = 0, outAmt = 0;
  for (const { c, ar } of list) {
    for (const d of ar.out) {
      const b = p.brackets[bucketIx(d.age)] || {}; if (b.pct == null && d.out > 0) undecided.add(BUCKETS[bucketIx(d.age)][2]);
      const i = Math.round(d.out * (N(p.interest_pct) / 100) * monthsOf(d.lateDays));
      const pr = Math.round(d.out * N(b.pct) / 100);
      interest += i; principal += pr; outAmt += d.out;
      rows.push({ customer_id: c.id, code: c.code, name: c.name, biz_no: d.biz_no, deal_id: d.deal_id, why: d.why, out: d.out, age: d.age, lateDays: d.lateDays, bracket: BUCKETS[bucketIx(d.age)][2], pct: b.pct, interest: i, principal: pr });
    }
  }
  const total = interest + principal;
  // 岗位没人的，按 vacant_to 并给别人
  const pcts = p.shares.map((s) => N(s.pct));
  p.shares.forEach((s, i) => { if (!String(s.name || '').trim() && s.vacant_to != null && p.shares[s.vacant_to]) { pcts[s.vacant_to] += pcts[i]; pcts[i] = 0; } });
  const shares = p.shares.map((s, i) => ({ title: s.title, name: s.name || '', pct: pcts[i], amount: Math.round(total * pcts[i] / 100) }));
  return { rows, outAmt, interest, principal, total, shares, undecided: [...undecided] };
}

// ───────── 催账消息 ─────────
export const DUN_TPL = {
  fr: `Bonjour Patron,

Voici le point de votre compte au {date} :
Client : {nom} ({code})
Montant total des achats : {total} FCFA
Montant déjà payé : {recu} FCFA
Reste à payer : {reste} FCFA

Merci de vérifier ce montant et de nous confirmer en répondant « OK ».
S'il y a une différence, envoyez-nous votre relevé et mon employé fera la vérification avec vous.
Merci aussi de nous indiquer la date de votre prochain paiement.

Merci pour votre confiance.`,
  en: `Hello Boss,

Here is your account statement as of {date}:
Client: {nom} ({code})
Total purchases: {total} FCFA
Amount paid: {recu} FCFA
Balance due: {reste} FCFA

Please check this amount and confirm by replying "OK".
If there is any difference, send us your records and my staff will check it with you.
Please also let us know the date of your next payment.

Thank you for your trust.`,
  zh: `老板您好，

截至 {date}，您的账款情况如下：
客户：{nom}（{code}）
累计采购金额：{total} FCFA
已付金额：{recu} FCFA
未付余额：{reste} FCFA

请您核对金额，确认无误请回复"OK"。
如有出入，请把您的记录发给我们，我的员工会和您一起核对。
也请告诉我们您下一次付款的日期。

感谢您的信任。`,
};
const sp = (n) => Math.round(N(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');   // 法语习惯：千位空格
const cm = (n) => Math.round(N(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
export const shortName = (nom) => String(nom || '').replace(/\s*\/\s*\d+\s*$/, '').trim();
export function dunMessage(tpl, lang, r, date) {
  const f = lang === 'fr' ? sp : cm;
  const d = lang === 'fr' ? String(date).slice(0, 10).split('-').reverse().join('/') : String(date).slice(0, 10);
  const age = r.oldest == null ? '' : lang === 'fr' ? `${r.oldest} jours` : lang === 'en' ? `${r.oldest} days` : `${r.oldest} 天`;
  const map = { nom: shortName(r.name), code: r.code || '', total: f(r.total), recu: f(r.paid), reste: f(r.due), date: d, age };
  return String(tpl || DUN_TPL[lang] || DUN_TPL.fr).replace(/\{(\w+)\}/g, (m, k) => (map[k] ?? m));
}
// 给客户的消息里不能有我们的地址、电话等联系方式（项目规矩）；模板改完存之前查一遍
export const hasContact = (text) => /(\+?\d[\d\s().-]{7,}\d)|(\b\S+@\S+\.\S+\b)|(https?:\/\/)|(\bCocody\b|\bRue\b|\bAv\.|地址|电话|Tél|Tel\s*:)/i.test(String(text || '').replace(/\{\w+\}/g, ''));

// ───────── 飞书多维表格 → 核对 ─────────
const num = (v) => { if (typeof v === 'number') return v; const s = String(v ?? '').replace(/[\s,  ]/g, '').replace(/[^\d.\-]/g, ''); return s === '' ? NaN : parseFloat(s); };
export function parseFeishu(rows) {
  rows = (rows || []).filter((r) => r.some((c) => String(c ?? '').trim() !== ''));
  if (!rows.length) return [];
  const H = rows[0].map((h) => String(h).toLowerCase());
  const find = (...keys) => H.findIndex((h) => keys.some((k) => h.includes(k)));
  let ix = { code: find('code', '编码'), nom: find('nom', '客户', 'name'), total: find('prix total', 'total', '总额'), recu: find('reçu', 'recu', '已付', 'received'), reste: find('rester', 'reste', '未付', 'balance'), staff: find('员工', 'staff'), tier: find('等级', 'tier'), grp: find('群名', 'groupe', 'group') };
  let body = rows.slice(1);
  if (ix.code < 0 || ix.reste < 0) {   // 没带表头：按内容猜
    body = rows; const s = rows[0];
    ix = { code: s.findIndex((c) => /^[A-Z]{2}\d{3,}$/.test(String(c).trim())), nom: s.findIndex((c) => /\/\s*\d+\s*$/.test(String(c))), staff: -1, tier: -1, grp: -1 };
    const nums = s.map((c, i) => i).filter((i) => i > ix.nom && !isNaN(num(s[i])));
    [ix.total, ix.recu, ix.reste] = nums;
    if (ix.code < 0 || ix.reste == null) return null;
  }
  const g = (r, i) => (i >= 0 && i != null ? r[i] : '');
  const out = new Map();
  for (const r of body) {
    const code = String(g(r, ix.code)).trim().toUpperCase(); const reste = num(g(r, ix.reste));
    if (!code || isNaN(reste)) continue;
    out.set(code, { code, nom: String(g(r, ix.nom)).trim(), total: num(g(r, ix.total)) || 0, recu: num(g(r, ix.recu)) || 0, reste, staff: String(g(r, ix.staff)).trim(), tier: String(g(r, ix.tier)).trim(), grp: String(g(r, ix.grp)).trim() });
  }
  return [...out.values()];
}
// 和系统的数并排：对不上编码的、金额不一样的都列出来（飞书的总额只用来核对，正式应收以系统出库和收款为准）
export function feishuDiff(feishu, sys) {
  const byCode = new Map(sys.map((c) => [String(c.code || '').toUpperCase(), c]));
  const rows = feishu.map((f) => { const c = byCode.get(f.code); return { ...f, id: c?.id || null, sys_name: c?.name || '', sys_due: c ? N(c.due) : null, diff: c ? f.reste - N(c.due) : null, group_default: shortName(f.nom), group_now: c?.whatsapp_group || '' }; });
  const seen = new Set(feishu.map((f) => f.code));
  const onlySys = sys.filter((c) => !seen.has(String(c.code || '').toUpperCase()) && Math.abs(N(c.due)) > 0);
  return { rows, unmatched: rows.filter((r) => !r.id), mismatched: rows.filter((r) => r.id && Math.abs(r.diff) >= 1), onlySys };
}
export const toCsv = (rows) => rows.map((r) => r.map((c) => { const s = String(c ?? ''); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\r\n');
