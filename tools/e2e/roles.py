# 每个岗位把自己看得到的页都打开一遍：不报错、不空白；看不到的页不该露出钱
import asyncio, sys, json
sys.path.insert(0, '/home/claude/e2e')
from lib import *
ROUTES = ['dashboard','todo','attendance','orders','inquiry','fob','customers','hotline','visits','receipts','balances','ar','cash','kingdee','stock','bins','po','replenish','unmet','purchase','cnfin','pricing','margin','report','staff','rules','quote/new']
async def main():
    s = await start(); p = s.page; out = {}
    for role in ['country_manager','sales_manager','manager','finance','hotline','sales','picker','cn_support','cn_finance']:
        await p.evaluate("r => { localStorage.setItem('la9s.role', JSON.stringify(r)); }", role)
        await p.reload(); await p.wait_for_selector('main.content', timeout=120000); await p.wait_for_timeout(800)
        cur = await p.evaluate("() => localStorage.getItem('la9s.role')")
        res = []
        for r in ROUTES:
            s.errors.clear(); await go(s, r, 900)
            info = await p.evaluate("() => ({ h: location.hash, t: (document.querySelector('main.content')?.innerText || '').trim().slice(0, 40).replace(/\\n/g, ' '), len: (document.querySelector('main.content')?.innerText || '').trim().length })")
            errs = [e for e in s.errors if 'PERMISSION_DENIED' not in e][:2]
            perm = [e for e in s.errors if 'PERMISSION_DENIED' in e][:1]
            if errs or perm or info['len'] < 15: res.append([r, info['h'], info['t'], errs, perm])
        out[role] = res; print(role, cur, len(res), flush=True)
    await p.evaluate("() => localStorage.setItem('la9s.role', JSON.stringify('admin'))")
    json.dump(out, open('/tmp/roles.json', 'w'), ensure_ascii=False, indent=1)
    await stop(s)
asyncio.run(main())
