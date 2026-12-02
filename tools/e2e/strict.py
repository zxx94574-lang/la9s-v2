# 「照服务器跑」：每个岗位以登录员工的数据库角色把页面开一遍，收集所有被数据库拒绝 / 报错的查询
import asyncio, sys, json, collections
sys.path.insert(0, '/home/claude/e2e')
from lib import *
ROUTES = ['dashboard','todo','sop','attendance','kpi','orders','inquiry','fob','customers','stores','hotline','visits','receipts','balances','ar','cash','kingdee','stock','bins','count','po','replenish','unmet','purchase','cnfin','pricing','materials','codes','margin','poprofit','report','staff','rules','options','accounts','decisions','changes','health','import','quote/new']
ROLES = sys.argv[1].split(',') if len(sys.argv) > 1 else ['admin','country_manager','sales_manager','manager','finance','hotline','sales','picker','cn_support','cn_finance']
async def main():
    s = await start(); p = s.page; out = {}
    await p.evaluate("() => localStorage.setItem('la9s.strict', '1')")
    try:
        for role in ROLES:
            await p.evaluate("r => { localStorage.setItem('la9s.role', JSON.stringify(r)); }", role)
            await p.reload(); await p.wait_for_selector('main.content, .login, .boot-err', timeout=180000); await p.wait_for_timeout(1200)
            res = collections.OrderedDict()
            for r in ROUTES:
                await p.evaluate("() => { window.__strictErrs = []; }"); s.errors.clear()
                await go(s, r, 1000)
                errs = await p.evaluate("() => window.__strictErrs || []")
                h = await p.evaluate("() => location.hash")
                for e in errs: res.setdefault(e['msg'][:90] + ' || ' + e['sql'][:110], []).append(r)
                jsErr = [e for e in s.errors if 'permission denied' not in e.lower() and 'PERMISSION_DENIED' not in e][:1]
                if jsErr: res.setdefault('JS ' + jsErr[0][:160], []).append(r)
            out[role] = res; print(role, 'distinct errors', len(res), flush=True)
    finally:
        await p.evaluate("() => { localStorage.removeItem('la9s.strict'); localStorage.setItem('la9s.role', JSON.stringify('admin')); }")
        json.dump(out, open('/tmp/strict.json', 'w'), ensure_ascii=False, indent=1); await stop(s)
asyncio.run(main())
