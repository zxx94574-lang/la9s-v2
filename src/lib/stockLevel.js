// 12-04 Frank：销售员 / 销售主管看库存只看「有货 / 少量 / 即将到货 / 无货」，不看片数（库管员、仓库主管、中方看片数）
// 「少量」的线 = 规则参数 guest_rules.low（默认 50 片，和客户端同一条）
export const hideQty = (role) => role === 'sales' || role === 'sales_manager';
export function stockLevel(avail, transit = 0, low = 50) {
  const a = Number(avail) || 0;
  if (a >= low) return ['ok', '有货', 'green'];
  if (a > 0) return ['low', '少量', 'amber'];
  if (Number(transit) > 0) return ['soon', '即将到货', 'blue'];
  return ['none', '无货', 'red'];
}
