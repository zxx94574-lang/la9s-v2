import asyncio, json, sys
from playwright.async_api import async_playwright
ROUTES = "dashboard todo sop attendance kpi report poprofit margin rules options changes decisions health codes orders inquiry fob accounts customers hotline visits stores receipts balances ar cash kingdee stock bins count po replenish unmet purchase cnfin pricing materials staff import".split()
ROLES = sys.argv[1].split(',') if len(sys.argv) > 1 else ['admin']
JS = """() => { const HAN=/[\\u4e00-\\u9fff]/; const out=new Set();
 const w=document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n;
 while((n=w.nextNode())){ const p=n.parentElement; if(!p||p.closest('input,textarea,script,style,.no-tr,.lang-switch,.doc,.bl-sheet')) continue;
   const r=p.getBoundingClientRect(); if(!r.width&&!r.height) continue;
   const v=(p.childNodes.length>1 && [...p.childNodes].every(x=>x.nodeType===3)) ? p.textContent : n.nodeValue;
   if(v && HAN.test(v)) out.add(v.trim()); }
 for(const el of document.querySelectorAll('[placeholder],[title]')) for(const a of ['placeholder','title']){ const v=el.getAttribute(a); if(v&&HAN.test(v)) out.add(v.trim()); }
 return [...out]; }"""
async def main():
    pw = await async_playwright().start()
    ctx = await pw.chromium.launch_persistent_context('/tmp/pwfr', executable_path='/usr/bin/google-chrome', headless=True, viewport={'width':1440,'height':900}, args=['--no-sandbox'])
    p = ctx.pages[0]
    import os
    allt = json.load(open('/tmp/fr/strings.json')) if os.path.exists('/tmp/fr/strings.json') else {}
    await p.goto('http://127.0.0.1:5173/'); await p.wait_for_selector('main.content', timeout=240000)
    for role in ROLES:
        await p.evaluate("r => { localStorage.setItem('la9s.role', JSON.stringify(r)); localStorage.setItem('la9s.lang', JSON.stringify('fr')); sessionStorage.removeItem('la9s.viewas'); }", role)
        await p.reload(); await p.wait_for_selector('main.content', timeout=120000)
        for route in ROUTES:
            try:
                await p.evaluate("r => { location.hash = '#/' + r }", route); await p.wait_for_timeout(1800)
                for s in await p.evaluate(JS): allt.setdefault(s, f'{role}:{route}')
                tabs = await p.locator('main .tabs > button, main .hubtabs button, main .seg > button').all()
                for i in range(min(len(tabs), 12)):
                    try:
                        tb = p.locator('main .tabs > button, main .hubtabs button, main .seg > button').nth(i)
                        await tb.click(timeout=1500); await p.wait_for_timeout(700)
                        for s in await p.evaluate(JS): allt.setdefault(s, f'{role}:{route}#{i}')
                    except Exception: pass
            except Exception as e: print('err', route, e)
            json.dump(allt, open('/tmp/fr/strings.json','w'), ensure_ascii=False, indent=0)
    json.dump(allt, open('/tmp/fr/strings.json','w'), ensure_ascii=False, indent=0)
    print(len(allt))
    await ctx.close(); await pw.stop()
asyncio.run(main())
