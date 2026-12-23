// 652：种类颜色归类 + 库存清单出图的排版（纯函数，tests/stocksheet.test.mjs）
const KINDS = [[/BACK|COVER|盖|壳/i, 'back'], [/LCD|屏/i, 'lcd'], [/BATT|电池/i, 'bat'], [/CHARG|小板|尾插/i, 'chg'], [/FPC|排线|指纹/i, 'fpc']];
export const kindKey = (cat) => (KINDS.find(([re]) => re.test(cat || '')) || [0, 'oth'])[1];
export const ROWS_MAX = 46;   // 一栏最多几行；一张图 3 栏，手机上放大能看清

// 一个种类的型号 → 几张图，每张 3 栏；品牌断在两栏时下一栏重新写品牌名
export function paginate(groups, max = ROWS_MAX, ncol = 3) {
  const cols = []; let c = []; let h = 0; const push = () => { if (c.length) cols.push(c); c = []; h = 0; };
  for (const g of groups) {
    if (h && h + 4 > max) push();                       // 栏底只剩两三行：别把品牌名孤零零放在最下面
    c.push({ brand: g.brand, n: g.list.length }); h += 2;
    for (const x of g.list) { if (h + 1 > max) { push(); c.push({ brand: g.brand, n: g.list.length, cont: true }); h = 2; } c.push(x); h += 1; }
    h += 0.5;
  }
  push(); const pages = []; for (let i = 0; i < cols.length; i += ncol) pages.push(cols.slice(i, i + ncol)); return pages;
}
export function stockKinds(rows, min = 1) {
  const m = new Map();
  for (const r of rows) { if (r.warehouse_kind !== 'local') continue; const a = Number(r.qty_available) || 0; if (a <= 0) continue; const k = r.category || '未分类'; if (!m.has(k)) m.set(k, new Map()); const g = m.get(k); const key = String(r.model || '').trim().toUpperCase(); const x = g.get(key) || { model: r.model, brand: r.brand, n: 0 }; x.n += a; g.set(key, x); }   // 同一个型号几个编码 / 两个仓合在一起
  return [...m].map(([cat, g]) => { const list = [...g.values()].filter((x) => x.n >= min); return { cat, key: kindKey(cat), list, n: list.reduce((a, x) => a + x.n, 0) }; }).filter((k) => k.list.length).sort((a, b) => b.list.length - a.list.length);
}

