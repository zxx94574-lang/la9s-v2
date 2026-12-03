// 客户资料的选项 (Frank 11-08): 城市 / 店铺类型 / 市场 / 跟进状态 由中方在「客户档案 → 选项设置」里加, 表格里对应列就多一个可选项.
// 存在 org_settings 'customer_options'. 供货方式只有两种, 写死.
export const SUPPLY = { local: '本地备货', fob: 'FOB' };
export const DEFAULT_CUSTOMER_OPTIONS = {
  cities: ['Abidjan', 'Yamoussoukro', 'Bouaké', 'Daloa', 'San-Pédro', 'Korhogo', 'Man', 'Gagnoa'].map((v) => ({ v, l: v })),
  // 12-03 Frank：地点三层 城市 → 区 → 市场（来源 = 回收总表）。zone_city / market_zone 记「谁属于谁」，选了上一层，下一层只出它下面的
  zones: ["Abobo", "Adjamé", "Anyama", "Cocody", "Koumassi", "Marcory", "Port-Bouët", "Treichville", "Yopougon"].map((v) => ({ v, l: v })),
  markets: ["Abobo Belleville", "Abobo Gare", "Abobo Mairie", "Adjahui", "Akékoi", "Back Of Mirador", "Bingerville", "Black Market", "Centre Commercial", "Cocoviko", "Deux Plateau", "Grand Carrefour", "Grand Marché", "Koumassi Campement", "Lavage", "Liberté", "M'Bipé", "Marina", "Palkais", "Port Bouet 1", "Port Bouet 2", "Port Bouet 3", "Port Bouet 4", "Riviera 2", "Samsung Market", "Siporex", "Vridi", "Wakouboué"].map((v) => ({ v, l: v })),
  zone_city: {"Abobo": "Abidjan", "Adjamé": "Abidjan", "Anyama": "Abidjan", "Cocody": "Abidjan", "Koumassi": "Abidjan", "Marcory": "Abidjan", "Port-Bouët": "Abidjan", "Treichville": "Abidjan", "Yopougon": "Abidjan"},
  market_zone: {"Abobo Gare": ["Abobo"], "Centre Commercial": ["Treichville", "Cocody"], "Lavage": ["Yopougon"], "Siporex": ["Yopougon"], "Back Of Mirador": ["Adjamé"], "Deux Plateau": ["Cocody"], "Samsung Market": ["Treichville"], "Abobo Mairie": ["Abobo"], "Wakouboué": ["Yopougon"], "Liberté": ["Adjamé"], "Grand Carrefour": ["Koumassi", "Marcory"], "Black Market": ["Adjamé"], "Cocoviko": ["Cocody"], "Port Bouet 1": ["Port-Bouët"], "Grand Marché": ["Anyama", "Abobo"], "Riviera 2": ["Cocody"], "Adjahui": ["Port-Bouët"], "Abobo Belleville": ["Abobo"], "Akékoi": ["Anyama"], "Vridi": ["Port-Bouët"], "Port Bouet 2": ["Port-Bouët"], "Port Bouet 3": ["Port-Bouët"], "M'Bipé": ["Abobo", "Anyama"], "Palkais": ["Yopougon"], "Bingerville": ["Cocody"], "Koumassi Campement": ["Koumassi"], "Marina": ["Cocody"], "Port Bouet 4": ["Port-Bouët"]},
  shop_types: [{ v: 'WHOLESALE', l: '批发店' }, { v: 'RETAIL', l: '零售店' }, { v: 'REPAIR', l: '维修店' }, { v: 'MIXED', l: '批零兼营' }],
  follow_statuses: [{ v: 'NEW', l: '新客' }, { v: 'FOLLOWING', l: '跟进中' }, { v: 'ACTIVE', l: '稳定成交' }, { v: 'SLEEPING', l: '沉默' }, { v: 'LOST', l: '流失' }],
  // 中方自己加的列: [{ key, label, items: [{v,l}] }] → 客户表自动多一列单选 (值存 customers.attrs[key])
  custom: [],
};
export function customerOptions(cfg) { return { ...DEFAULT_CUSTOMER_OPTIONS, ...(cfg || {}) }; }
export const optLabel = (list, v) => (v ? list.find((x) => x.v === v)?.l || v : '');
// 表格单选用: 现值不在列表里也要能显示 / 保留
export const selOpts = (list, cur) => [['', '—'], ...list.map((o) => [o.v, o.l]), ...(cur && !list.some((o) => o.v === cur) ? [[cur, cur]] : [])];

// 12-03：三层地点 —— 选了城市只出这个城市的区；选了区只出这个区的市场（没挂上级的选项哪里都出，新加的先这样）
export const zonesOf = (O, city) => (O.zones || []).filter((z) => !city || !O.zone_city?.[z.v] || O.zone_city[z.v] === city);
export const marketsOf = (O, zone, city) => (O.markets || []).filter((m) => { const zs = O.market_zone?.[m.v]; if (!zs?.length) return true; if (zone) return zs.includes(zone); if (city) return zs.some((z) => !O.zone_city?.[z] || O.zone_city[z] === city); return true; });
