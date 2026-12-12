// 612：坐标怎么粘都认 —— 谷歌地图链接（@lat,lng / q=lat,lng / !3dlat!4dlng）、十进制「5.388056, -4.002583」、度分秒「5°23'17.0"N 4°00'09.3"W」
export function parseCoord(raw) {
  const s = String(raw || '').trim(); if (!s) return null;
  const ok = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 ? { lat: +a.toFixed(6), lng: +b.toFixed(6) } : null);
  let m;
  if ((m = s.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/))) return ok(+m[1], +m[2]);
  if ((m = s.match(/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/))) return ok(+m[1], +m[2]);
  if ((m = s.match(/[?&](?:q|query|ll|destination)=(-?\d+(?:\.\d+)?)(?:,|%2C)\s*(-?\d+(?:\.\d+)?)/i))) return ok(+m[1], +m[2]);
  const dms = [...s.matchAll(/(\d+(?:\.\d+)?)\s*°\s*(?:(\d+(?:\.\d+)?)\s*['′’]\s*)?(?:(\d+(?:\.\d+)?)\s*(?:"|″|”|'')\s*)?([NSEWnsew])/g)];
  if (dms.length >= 2) {
    const v = (x) => { const d = +x[1] + (+x[2] || 0) / 60 + (+x[3] || 0) / 3600; return /[SWsw]/.test(x[4]) ? -d : d; };
    const la = dms.find((x) => /[NSns]/.test(x[4])); const lo = dms.find((x) => /[EWew]/.test(x[4]));
    if (la && lo) return ok(v(la), v(lo));
  }
  if ((m = s.match(/(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)/))) return ok(+m[1], +m[2]);
  return null;
}
