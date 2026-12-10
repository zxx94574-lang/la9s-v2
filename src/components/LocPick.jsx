// 12-03 Frank：地点三层联动单选 —— 城市 → 区 → 市场，三个都带 ⚙（中方可以加 / 改名 / 删 / 排序）。
// 选项来源 = 回收总表（存 org_settings customer_options 的 cities / zones / markets；zone_city、market_zone 记上下级）。
// 选了区自动带出城市；选了只属于一个区的市场自动带出区和城市。客户档案、拜访、新潜客、热线建档都用这一个。
import React, { useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData } from './ui.jsx';
import { friendlyError } from '../lib/format.js';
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

// need = 三个都必填（598 新潜客）；addMarket = 市场搜不到可以现场加（599，挂在选的区下面，进「选项设置」大家都能选）
export default function LocPick({ value, onChange, req, need, addMarket }) {
  const O = useLocOpts();
  const { org, role, toast } = useApp();
  const [added, setAdded] = useState([]);
  const v = value || {};
  const set = (patch) => onChange({ ...v, ...patch });
  const pickCity = (city) => { const z = v.zone && O.zone_city?.[v.zone] && O.zone_city[v.zone] !== city ? '' : v.zone; set({ city, zone: z, market: z ? v.market : '' }); };
  const pickZone = (zone) => { const city = O.zone_city?.[zone] || v.city; const keepM = v.market && (O.market_zone?.[v.market] || []).includes(zone); set({ zone, city, market: keepM ? v.market : '' }); };
  const pickMarket = (market) => { const zs = O.market_zone?.[market] || []; const zone = v.zone && zs.includes(v.zone) ? v.zone : (zs.length === 1 ? zs[0] : v.zone); set({ market, zone, city: (zone && O.zone_city?.[zone]) || v.city }); };
  return (
    <div className="loc-pick">
      <div className={`field${req || need ? ' req' : ''}`}><label>城市</label><OptChoice optKey="cities" title="城市" value={v.city || ''} onChange={pickCity} options={pairs(O.cities)} empty={need ? undefined : '—'} placeholder="选城市" flat={false} /></div>
      <div className={`field${need ? ' req' : ''}`}><label>区</label><OptChoice optKey="zones" title="区" value={v.zone || ''} onChange={pickZone} options={pairs(zonesOf(O, v.city))} empty={need ? undefined : '—'} placeholder="选区" flat={false} /></div>
      <div className={`field${need ? ' req' : ''}`}><label>市场{addMarket ? <span className="muted small">（没有就打字加）</span> : null}</label><OptChoice optKey="markets" title="市场" value={v.market || ''} onChange={pickMarket}
        options={[...pairs(marketsOf(O, v.zone, v.city)), ...added.filter((m) => !(O.markets || []).some((o) => o.v === m)).map((m) => [m, m])]} empty={need ? undefined : '—'} placeholder={addMarket ? '选或打字加' : '选市场'} flat={false}
        onCreate={addMarket ? async (name) => {
          try { const [r] = await call(role, `select app.add_market($1,$2,$3,$4) as v`, [org, name, v.zone || null, JSON.stringify(O.markets || [])]); setAdded((a) => [...a, r.v]); toast(`已加市场「${r.v}」${v.zone ? `（在 ${v.zone} 下面）` : ''}`); return r.v; }
          catch (e) { toast(friendlyError(e), 'err'); return null; }
        } : undefined} /></div>
    </div>);
}
