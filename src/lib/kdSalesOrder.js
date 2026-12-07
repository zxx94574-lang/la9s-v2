// 金蝶「销售订单」导入模板（Frank 12-06 给的「数据模板_销售订单」，48 列）。纯函数，不碰数据库。
// 第 1 行 = 分区标题，第 2 行 = 说明，第 3 行 = 字段名（金蝶靠这一行认列），第 4 行 = 中文列名，第 5 行起 = 数据。
// 一行一个物料；同一张单只有第一行填单头，后面几行单头留空（和金蝶「按导入模板导出」的样子一致）。
export const KD_SO_HEAD = [
  ['exratedate', '*汇率日期'], ['exchangerate', '*汇率'], ['paymode', '*付款方式'], ['istax', '*含税'], ['billno', '*单据编号'], ['bizdate', '*订单日期'], ['billstatus', '*单据状态'],
  ['currency.number', '*本位币.货币代码'], ['currency.name', '本位币.名称'], ['exratetable.number', '*汇率表.编码'], ['exratetable.name', '汇率表.名称'],
  ['org.number', '*销售组织.编码'], ['org.name', '销售组织.名称'], ['billtype.number', '*单据类型.编码'], ['billtype.name', '单据类型.名称'],
  ['biztype.number', '*业务类型.编码'], ['biztype.name', '业务类型.名称'], ['customer.number', '*订货客户.编码'], ['customer.name', '订货客户.名称'],
  ['settlecurrency.number', '*结算币种.货币代码'], ['settlecurrency.name', '结算币种.名称'],
  ['bpk8_basedatafield1.number', '*国家.编码'], ['bpk8_basedatafield1.name', '国家.名称'], ['bpk8_assistantfield1.number', '*业务类型.编码'], ['bpk8_assistantfield1.name', '业务类型.名称'],
  ['bpk8_signature.number', '*签章.编码'], ['bpk8_signature.name', '签章.名称'],
];
export const KD_SO_LINE = [
  ['producttype', '*产品类别'], ['qty', '*数量'], ['priceandtax', '*含税单价'], ['discounttype', '*折扣方式'], ['deliverydate', '*要货日期'],
  ['linetype.number', '*行类型.编码'], ['linetype.name', '行类型.名称'], ['material.number', '*物料编码.编码'], ['material.name', '物料编码.名称'],
  ['unit.number', '*销售单位.编码'], ['unit.name', '销售单位.名称'], ['taxrateid.number', '*税率.编码'], ['taxrateid.name', '税率.名称'],
  ['salesorg.number', '*销售组织.编码'], ['salesorg.name', '销售组织.名称'], ['e_stockorg.number', '*发货组织.编码'], ['e_stockorg.name', '发货组织.名称'],
  ['entrysettleorg.number', '*结算组织.编码'], ['entrysettleorg.name', '结算组织.名称'], ['bpk8_costcenter2.number', '*归属事业部.编码'], ['bpk8_costcenter2.name', '归属事业部.名称'],
];
export const KD_SO_NOTE = '1、请将鼠标移到灰色标题行查看字段录入要求。\r\n2、红色带星号（*）的字段为必录字段。';
// 每张单都一样的值。前面一组是从 12-03 的金蝶样本里读到的；后面四个（国家 / 自定义业务类型 / 签章 / 归属事业部）样本里没有，要中方填。
export const KD_SO_FIXED = {
  org: '109', billtype: 'sm_SalesOrder_STD_BT_S', biztype: '210', base_cur: 'USD', rate_table: 'ERT-01', rate: '0.0016129032',
  tax: 'V0', unit: 'pcs', linetype: '010', status: '暂存',
  country: '', biz2: '', signature: '', dept: '',
};
export const KD_SO_FIELDS = [
  ['status', '导进去的状态', '暂存 = 导进去不生效，看过再提交、审核'],
  ['rate', '汇率（1 结算币 = 多少本位币）', '样本里是 0.0016129032'], ['rate_table', '汇率表编码'], ['base_cur', '本位币'],
  ['org', '销售 / 发货 / 结算组织编码'], ['billtype', '单据类型编码'], ['biztype', '业务类型编码'], ['tax', '税率编码'], ['unit', '销售单位编码'], ['linetype', '行类型编码'],
  ['country', '国家编码', '必填，还不知道'], ['biz2', '业务类型编码（自定义那一列）', '必填，还不知道'], ['signature', '签章编码', '必填，还不知道'], ['dept', '归属事业部编码', '必填，还不知道'],
];
export const kdSoMissing = (fx) => KD_SO_FIELDS.filter(([k]) => !String(fx[k] ?? '').trim()).map(([, l]) => l);
const day = (v) => String(v || '').slice(0, 10);
// lines: [{ biz_no, order_date, customer_code, currency, cash, code, qty, unit_price }]，同一张单的行要挨着。返回数据行（二维数组，和列一一对应）。
export function kdSoRows(lines, fixed) {
  const fx = { ...KD_SO_FIXED, ...(fixed || {}) }; const out = []; let prev = null;
  for (const l of lines) {
    const first = l.biz_no !== prev; prev = l.biz_no; const d = day(l.order_date);
    const head = first ? { exratedate: d, exchangerate: Number(fx.rate) || fx.rate, paymode: l.cash ? '现销' : '赊销', istax: '是', billno: l.biz_no, bizdate: d, billstatus: fx.status,
      'currency.number': fx.base_cur, 'exratetable.number': fx.rate_table, 'org.number': fx.org, 'billtype.number': fx.billtype, 'biztype.number': fx.biztype,
      'customer.number': l.customer_code, 'settlecurrency.number': l.currency, 'bpk8_basedatafield1.number': fx.country, 'bpk8_assistantfield1.number': fx.biz2, 'bpk8_signature.number': fx.signature } : {};
    const line = { producttype: '标准产品', qty: Number(l.qty), priceandtax: Number(l.unit_price), discounttype: '无', deliverydate: d, 'linetype.number': fx.linetype, 'material.number': l.code,
      'unit.number': fx.unit, 'taxrateid.number': fx.tax, 'salesorg.number': fx.org, 'e_stockorg.number': fx.org, 'entrysettleorg.number': fx.org, 'bpk8_costcenter2.number': fx.dept };
    out.push([...KD_SO_HEAD.map(([k]) => head[k] ?? null), ...KD_SO_LINE.map(([k]) => line[k] ?? null)]);
  }
  return out;
}

// 586 (Frank 12-07)：盘点后「实物出 A、金蝶扣 B」—— 一行拆成几行。uses: [{ biz_no, ship_code, kd_code, qty }]（来自 pool_uses）
// 例：出 300 片 A，池里同种类的 B 顶 250、另一个编码 C 顶 50 → 金蝶这张单录 B 250 + C 50，A 这行没了；池子没顶的部分照旧录 A。单价不变。
export function kdSoSplit(lines, uses) {
  const out = lines.map((l) => ({ ...l, qty: Number(l.qty) })); const extra = [];
  for (const u of uses || []) {
    let left = Number(u.qty) || 0; if (left <= 0 || u.ship_code === u.kd_code) continue;
    for (const l of out) {
      if (left <= 0) break; if (l.biz_no !== u.biz_no || l.code !== u.ship_code || l.qty <= 0) continue;
      const take = Math.min(l.qty, left); l.qty -= take; left -= take;
      const hit = extra.find((x) => x.biz_no === l.biz_no && x.code === u.kd_code && Number(x.unit_price) === Number(l.unit_price));
      if (hit) hit.qty += take; else extra.push({ ...l, code: u.kd_code, qty: take, swapped_from: u.ship_code });
    }
  }
  // 同一张单的行要挨着：按原来的顺序，顶替的行跟在那张单最后一行后面
  const res = []; const order = [...new Set(out.map((l) => l.biz_no))];
  for (const no of order) { res.push(...out.filter((l) => l.biz_no === no && l.qty > 0), ...extra.filter((x) => x.biz_no === no)); }
  return res;
}
