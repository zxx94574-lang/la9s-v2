// 651（12-23）：手机按品牌选货。物料档案里九成没填品牌 → 按型号的写法认（SS = 三星、AA / IPO = 苹果、X6xx = Infinix、KD / BG / CK… = Tecno）。
// 只用来分组显示，不写回档案；档案里填了品牌的以档案为准；认不出来的放「其他」，不硬猜（单独一个 A04 / P10 / S13 可能是好几家的）。
const PRE = [
  [/^(SS|SAMSUNG|EB-|EB\b|GALAXY)/, 'SAMSUNG'], [/^(IPO|IPHONE|IP|AA|PG)(?=[\s_\d]|$)/, 'IPHONE'], [/^(HW|HUAWEI|HB\d)/, 'HUAWEI'], [/^HONOR/, 'HONOR'],
  [/^(REDMI|RDM|XIAOMI|POCO|HM|MI)(?=[\s_\d]|$)/, 'XIAOMI'], [/^B[MN]\d/, 'XIAOMI'], [/^INFINIX/, 'INFINIX'], [/^X\d{3,4}/, 'INFINIX'], [/^ITEL/, 'ITEL'], [/^TECNO/, 'TECNO'],
  [/^(OP|OPPO|RENO)(?=[\s_\d]|$)/, 'OPPO'], [/^REALME/, 'REALME'], [/^VIVO/, 'VIVO'], [/^(GOOGLE|PIXEL)/, 'GOOGLE'], [/^ZTE/, 'ZTE'], [/^MOTO/, 'MOTOROLA'], [/^VILLAON/, 'VILLAON'],
  [/^(A[BCDE]|B[A-G]|C[A-M]|K[A-N]|L[A-K])\d/, 'TECNO'],
];
const NORM = { APPLE: 'IPHONE', REDMI: 'XIAOMI' };
export function brandName(p) {
  const b = String(p?.brand || '').trim().toUpperCase(); if (b) return NORM[b] || b;
  const m = String(p?.model || '').trim().toUpperCase().replace(/^ORG\s+/, '');
  const hit = PRE.find(([re]) => re.test(m)); return hit ? hit[1] : '其他';
}
// 品牌 → 型号，都按库存从多到少；「其他」永远最后
export function byBrand(list, stockOf) {
  const g = new Map(); for (const p of list) { const b = brandName(p); if (!g.has(b)) g.set(b, { brand: b, n: 0, list: [] }); const x = g.get(b); x.list.push(p); x.n += Math.max(0, stockOf(p)); }
  const out = [...g.values()].sort((a, b) => (a.brand === '其他') - (b.brand === '其他') || b.n - a.n || b.list.length - a.list.length);
  for (const x of out) x.list.sort((a, b) => stockOf(b) - stockOf(a) || a.model.localeCompare(b.model));
  return out;
}
