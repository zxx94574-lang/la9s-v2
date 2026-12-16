// 12-16 Frank：换页面要等很久 —— 每进一页所有数都重新向服务器要一遍（服务器在法兰克福，一来一回 0.2–0.5 秒，一页十几句）。
// 这里记住每页上一次取到的数：再进这一页先把上次的立刻显示出来，同时在后台取新的，到了就换上。
// 换账号 / 以别人身份看 / 退出登录 → 全清，绝不把上一个人的数给下一个人看。
// 保险：① 同一页上两处写法、条件一模一样，取回来的却不一样（= 其实是两样东西）→ 这个 key 永远不存；② 弹窗 / 侧边档案里的不存（NoCache）。
const M = new Map(); const MAX = 400; const BAN = new Set();
export const dcGet = (k) => (k && !BAN.has(k) && M.has(k) ? M.get(k).v : undefined);
export const dcSet = (k, v, who) => {
  if (!k || BAN.has(k)) return;
  const p = M.get(k);
  if (p && p.who !== who && Date.now() - p.t < 8000 && p.v !== v) {
    let same = false; try { same = JSON.stringify(p.v) === JSON.stringify(v); } catch { same = false; }
    if (!same) { BAN.add(k); M.delete(k); return; }
  }
  M.delete(k); M.set(k, { v, t: Date.now(), who }); if (M.size > MAX) M.delete(M.keys().next().value);
};
export const clearDataCache = () => M.clear();
export const dcKey = (fn, deps) => {
  try { return `${typeof location !== 'undefined' ? location.hash.split('?')[0] : ''}|${String(fn)}|${JSON.stringify(deps)}`; } catch { return null; }
};
