// 12-03 Frank：地点三层联动单选 —— 城市 → 区 → 市场，三个都带 ⚙（中方可以加 / 改名 / 删 / 排序）。
// 选项来源 = 回收总表（存 org_settings customer_options 的 cities / zones / markets；zone_city、market_zone 记上下级）。
// 选了区自动带出城市；选了只属于一个区的市场自动带出区和城市。客户档案、拜访、新潜客、热线建档都用这一个。
import React from 'react';
import { q } from '../db/client.js';
import { useApp, useData } from './ui.jsx';
import { OptChoice } from './Opts.jsx';
import { customerOptions, zonesOf, marketsOf } from '../lib/customerOptions.js';

export function useLocOpts() {
  const { org } = useApp();
  const { data } = useData(async () => {
    const [r] = await q(`select value from app.org_settings where org_id = $1 and key = 'customer_options'`, [org]);
    return customerOptions(r?.value);
  }, [org]);
  return data || customerOptions(null);
}
const pairs = (list) => list.map((o) => [o.v, o.l]);

export default function LocPick({ value, onChange, req }) {
  const O = useLocOpts();
  const v = value || {};
  const set = (patch) => onChange({ ...v, ...patch });
  const pickCity = (city) => { const z = v.zone && O.zone_city?.[v.zone] && O.zone_city[v.zone] !== city ? '' : v.zone; set({ city, zone: z, market: z ? v.market : '' }); };
  const pickZone = (zone) => { const city = O.zone_city?.[zone] || v.city; const keepM = v.market && (O.market_zone?.[v.market] || []).includes(zone); set({ zone, city, market: keepM ? v.market : '' }); };
  const pickMarket = (market) => { const zs = O.market_zone?.[market] || []; const zone = v.zone && zs.includes(v.zone) ? v.zone : (zs.length === 1 ? zs[0] : v.zone); set({ market, zone, city: (zone && O.zone_city?.[zone]) || v.city }); };
  return (
    <div className="loc-pick">
      <div className={`field${req ? ' req' : ''}`}><label>城市</label><OptChoice optKey="cities" title="城市" value={v.city || ''} onChange={pickCity} options={pairs(O.cities)} empty="—" /></div>
      <div className="field"><label>区</label><OptChoice optKey="zones" title="区" value={v.zone || ''} onChange={pickZone} options={pairs(zonesOf(O, v.city))} empty="—" /></div>
      <div className="field"><label>市场</label><OptChoice optKey="markets" title="市场" value={v.market || ''} onChange={pickMarket} options={pairs(marketsOf(O, v.zone, v.city))} empty="—" /></div>
    </div>);
}
