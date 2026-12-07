// 590 (Frank 12-07)：客户账期评估 —— 纯函数，页面和测试共用。
// 从客户在系统里的第一张出库单起算，往后 months 个月：提货量有没有涨、付款有没有变快、是不是稳定来买 → 一个结论。
// deals: [{ deal_id, biz_no, shipped_on, amount, paid_on, due }]（同一位客户的，已按出库日排好）
const N = (v) => Number(v || 0);
const D = (s) => new Date(`${String(s).slice(0, 10)}T00:00:00Z`);
const iso = (d) => d.toISOString().slice(0, 10);
export const dayDiff = (a, b) => Math.round((D(b) - D(a)) / 86400000);
export const addMonths = (s, m) => { const d = D(s); const day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + m); const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); d.setUTCDate(Math.min(day, last)); return iso(d); };

// 规则参数（org_settings credit_review，中方可调）
export const CR_RULES = { windows: [1, 3, 6], def: 6, up: 10, streak: 3, stable: 80 };
export const crRules = (v) => ({ ...CR_RULES, ...(v || {}), windows: v?.windows?.length ? v.windows : CR_RULES.windows });
export const isCashC = (c) => N(c?.credit_days) === 0 && c?.credit_limit == null;

// 一张单晚了几天：现金客户 = 当天没结清就算晚；有账期 = 超过账期天数才算晚。没收清的算到今天。
export function lateDays(deal, term, today) { return dayDiff(deal.shipped_on, deal.paid_on || today) - N(term); }

export function creditReview(c, deals, today, months, rules0) {
  const rules = crRules(rules0); const cash = isCashC(c); const term = cash ? 0 : N(c?.credit_days);
  const all = (deals || []).filter((d) => d.shipped_on).map((d) => ({ ...d, shipped_on: String(d.shipped_on).slice(0, 10), paid_on: d.paid_on ? String(d.paid_on).slice(0, 10) : null, amount: N(d.amount), due: N(d.due) }))
    .sort((a, b) => (a.shipped_on < b.shipped_on ? -1 : a.shipped_on > b.shipped_on ? 1 : 0));
  if (!all.length) return { empty: true, cash, term, months };
  const first = all[0].shipped_on; const endFull = addMonths(first, months); const full = today >= endFull; const end = full ? endFull : today;
  const span = Math.max(1, dayDiff(first, end));
  const inWin = all.filter((d) => d.shipped_on <= end).map((d) => { const ld = lateDays(d, term, today); return { ...d, late: ld > 0, lateDays: Math.max(0, ld), payDays: d.paid_on ? dayDiff(d.shipped_on, d.paid_on) : null }; });
  // 按月（从第一单那天起每满一个月一段）
  const periods = []; for (let i = 0; i < months; i += 1) { const a = addMonths(first, i); if (a > end) break; const b = addMonths(first, i + 1);
    const ds = inWin.filter((d) => d.shipped_on >= a && d.shipped_on < b); periods.push({ from: a, to: b, amount: ds.reduce((x, d) => x + d.amount, 0), n: ds.length, partial: b > today }); }
  // ① 提货量：满了的月份里，前一半月份 vs 后一半月份（奇数个月时中间那个月不算）；不满两个整月看不出趋势
  const wholeP = periods.filter((p) => !p.partial); const k = Math.floor(wholeP.length / 2);
  const P1 = wholeP.slice(0, k), P2 = wholeP.slice(wholeP.length - k);
  const a1 = P1.reduce((x, p) => x + p.amount, 0), a2 = P2.reduce((x, p) => x + p.amount, 0);
  const pct = k > 0 && a1 > 0 ? Math.round(((a2 - a1) / a1) * 100) : null;
  const volTone = pct == null ? 'gray' : pct >= rules.up ? 'green' : pct <= -rules.up ? 'red' : 'amber';
  const inP = (d, ps) => ps.some((p) => d.shipped_on >= p.from && d.shipped_on < p.to);
  const h1 = inWin.filter((d) => inP(d, P1)), h2 = inWin.filter((d) => inP(d, P2));
  // ② 付款
  const lateList = inWin.filter((d) => d.late); const paid = inWin.filter((d) => d.payDays != null);
  const avg = (xs) => (xs.length ? xs.reduce((x, v) => x + v, 0) / xs.length : null);
  const avgPay = avg(paid.map((d) => d.payDays)); const p1 = avg(h1.filter((d) => d.payDays != null).map((d) => d.payDays)), p2 = avg(h2.filter((d) => d.payDays != null).map((d) => d.payDays));
  const speed = p1 == null || p2 == null ? null : p2 - p1;   // 负 = 变快
  const onTime = inWin.length - lateList.length;
  const tail = inWin.slice(-rules.streak); const streak = inWin.length >= rules.streak && tail.every((d) => d.late);
  const payTone = !inWin.length ? 'gray' : lateList.length === 0 ? 'green' : streak || lateList.length / inWin.length > 0.3 ? 'red' : 'amber';
  // ③ 稳定：有出货的月份占比 + 最长多少天没来
  const base = wholeP.length ? wholeP : periods;
  const active = base.filter((p) => p.n > 0).length; const ratio = base.length ? Math.round((active / base.length) * 100) : 0;
  let gap = 0; for (let i = 1; i < inWin.length; i += 1) gap = Math.max(gap, dayDiff(inWin[i - 1].shipped_on, inWin[i].shipped_on)); gap = Math.max(gap, dayDiff(inWin[inWin.length - 1].shipped_on, end));
  const stabTone = span < 28 ? 'gray' : ratio >= rules.stable && gap <= 31 ? 'green' : ratio < 50 || gap > 60 ? 'red' : 'amber';
  // 结论
  const tones = [volTone, payTone, stabTone];
  let verdict;
  if (cash) verdict = payTone === 'red' || (full && volTone === 'red' && stabTone === 'red') ? 'keep_cash' : full && !tones.includes('red') && payTone === 'green' && stabTone !== 'gray' ? 'can_credit' : 'watch';
  else verdict = streak ? 'tighten' : payTone !== 'green' || volTone === 'red' || stabTone === 'red' ? 'watch' : 'keep_credit';   // 有账期的：连着几单超期才建议收紧，偶尔一单只是留意
  const why = [];
  if (!full) why.push(`观察期还没满（还差 ${dayDiff(today, endFull)} 天）`);
  if (streak) why.push(`最近 ${rules.streak} 单都${cash ? '没当天结清' : '超期'}`); else if (lateList.length) why.push(`${lateList.length} 单${cash ? '没当天结清' : '超期'}`);
  if (volTone === 'red') why.push(`提货量跌了 ${Math.abs(pct)}%`); if (stabTone === 'red') why.push(`不稳定：最长 ${gap} 天没来`);
  const marks = rules.windows.filter((m) => today >= addMonths(first, m)).map((m) => `m${m}`);
  return { cash, term, months, first, end, endFull, full, span, deals: inWin, periods, total: inWin.reduce((x, d) => x + d.amount, 0), dueNow: inWin.reduce((x, d) => x + d.due, 0),
    vol: { a1, a2, pct, tone: volTone }, pay: { n: inWin.length, onTime, late: lateList.length, lateList, avgPay, speed, streak, tone: payTone, maxLate: lateList.reduce((m, d) => Math.max(m, d.lateDays), 0) },
    stab: { active, months: base.length, ratio, gap, tone: stabTone }, verdict, why, marks, lastDeal: inWin[inWin.length - 1]?.deal_id };
}
export const VERDICT = { can_credit: ['green', '可以考虑给账期'], watch: ['amber', '再观察'], keep_cash: ['red', '维持现金'], keep_credit: ['green', '账期可以保持'], tighten: ['red', '建议收紧账期'] };
