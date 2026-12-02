# 全路由扫描：控制台报错 / 页面左右晃 / 超出框 / 竖排字。用法：sweep.py out.json [w1,w2,...|range] [routes...]
import asyncio, sys, json
sys.path.insert(0, '/home/claude/e2e')
from lib import *
ROUTES = ['dashboard','todo','sop','attendance','kpi','report','poprofit','margin','rules','options','changes','decisions','health','codes','orders','inquiry','fob','accounts','customers','hotline','visits','stores',
  'receipts','balances','ar','cash','kingdee','stock','bins','count','po','replenish','unmet','purchase','cnfin','pricing','materials','staff','import','quote/new']
CHECK = """() => {
  const vw = document.documentElement.clientWidth; const out = { over: [], vert: [], sx: document.documentElement.scrollWidth - vw };
  const main = document.querySelector('main.content') || document.body;
  const inScroller = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll)/.test(s.overflowX) && p.scrollWidth > p.clientWidth + 1) return true; if (p.classList.contains('side') && !p.classList.contains('open') && vw < 900) return true; } return false; };
  for (const el of main.querySelectorAll('*')) {
    const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || cs.position === 'fixed') continue;
    if ((r.right > vw + 2 || r.left < -2) && !inScroller(el) && out.over.length < 6) out.over.push((el.className || el.tagName).toString().slice(0, 50) + ' ' + Math.round(r.left) + '→' + Math.round(r.right));
    if (el.children.length === 0) { const t = (el.textContent || '').trim(); const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
      if (t.length >= 4 && r.width < parseFloat(cs.fontSize) * 1.8 && r.height > lh * 3.2 && cs.writingMode === 'horizontal-tb' && out.vert.length < 6) out.vert.push((el.className || el.tagName).toString().slice(0, 40) + ' «' + t.slice(0, 12) + '» ' + Math.round(r.width) + 'x' + Math.round(r.height)); }
  }
  return out; }"""
async def main():
    outp = sys.argv[1]; ws = sys.argv[2] if len(sys.argv) > 2 else '1440'
    widths = list(range(360, 2561, 40)) if ws == 'range' else [int(x) for x in ws.split(',')]
    routes = sys.argv[3:] or ROUTES
    mobile = max(widths) < 700
    s = await start(width=widths[0], height=900, mobile=mobile); p = s.page; res = []
    for r in routes:
        s.errors.clear()
        await go(s, r, 1100)
        try: await p.wait_for_function("() => !document.querySelector('main.content .empty') || !/加载中/.test(document.querySelector('main.content .empty').innerText)", timeout=6000)
        except Exception: pass
        errs = list(s.errors)
        blank = await p.evaluate("() => (document.querySelector('main.content')?.innerText || '').trim().length")
        for w in widths:
            await p.set_viewport_size({'width': w, 'height': 900}); await p.wait_for_timeout(120 if len(widths) > 3 else 350)
            c = await p.evaluate(CHECK)
            if c['over'] or c['vert'] or c['sx'] > 2: res.append({'route': r, 'w': w, **c})
        if errs or blank < 20: res.append({'route': r, 'errors': errs[:4], 'textlen': blank})
        print(r, 'err' if errs else '', flush=True)
    json.dump(res, open(outp, 'w'), ensure_ascii=False, indent=1)
    await stop(s)
asyncio.run(main())
