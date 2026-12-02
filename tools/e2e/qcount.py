import asyncio, sys, json, collections
sys.path.insert(0, '/home/claude/e2e')
from lib import *
ROUTES = ['dashboard','todo','sop','attendance','kpi','report','poprofit','margin','rules','options','changes','decisions','health','codes','orders','inquiry','fob','accounts','customers','hotline','visits','stores','receipts','balances','ar','cash','kingdee','stock','bins','count','po','replenish','unmet','purchase','cnfin','pricing','materials','staff','import','quote/new']
async def main():
    s = await start(); p = s.page; out = []; allq = collections.Counter()
    await p.wait_for_timeout(3000)
    for r in ROUTES:
        await p.evaluate("() => { window.__qlog.length = 0 }")
        await go(s, r, 4000)
        qs = await p.evaluate("() => window.__qlog.slice()")
        c = collections.Counter(qs); dup = sum(v - 1 for v in c.values())
        out.append((r, len(qs), dup)); allq.update(q.split(' ¦ ')[0][:110] for q in qs)
        top = [(v, k[:120]) for k, v in c.most_common(3) if v > 1]
        print(f'{r:12s} total {len(qs):3d} dup {dup:3d}', top[:2], flush=True)
    print('SUM total', sum(x[1] for x in out), 'dup', sum(x[2] for x in out))
    print('MOST COMMON'); [print(' ', v, k) for k, v in allq.most_common(14)]
    await stop(s)
asyncio.run(main())
