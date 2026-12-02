import json, os, sys
from playwright.sync_api import sync_playwright
sess=open('/home/claude/keys/sess.json').read()
px=os.environ.get('HTTPS_PROXY') or os.environ.get('https_proxy')
errs=[]; bad=[]
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'], proxy={'server':px,'bypass':'127.0.0.1,localhost'} if px else None)
    c=b.new_context(viewport={'width':1440,'height':900})
    c.add_init_script("localStorage.setItem('sb-jqtkftmcrgfozbilvyzg-auth-token', %s)" % json.dumps(sess))
    pg=c.new_page()
    pg.on('console', lambda m: errs.append((pg.url.split('#')[-1], m.text[:300])) if m.type=='error' else None)
    pg.on('pageerror', lambda e: errs.append((pg.url.split('#')[-1], 'PAGEERR '+str(e)[:300])))
    def onresp(r):
        if 'supabase.co' in r.url and r.status>=400:
            try: body=r.text()[:300]
            except Exception: body=''
            try: req=(r.request.post_data or '')[:300]
            except Exception: req=''
            bad.append((pg.url.split('#')[-1], r.status, body, req))
    pg.on('response', onresp)
    pg.on('requestfailed', lambda r: errs.append(('REQFAIL', r.url[:120]+' '+str(r.failure))) if 'supabase' in r.url else None)
    pg.goto('http://127.0.0.1:5180/'); pg.wait_for_timeout(6000)
    print('title text:', pg.inner_text('body')[:200].replace('\n',' | '))
    links=pg.eval_on_selector_all('a[href^="#/"]', 'els=>[...new Set(els.map(e=>e.getAttribute("href")))]')
    extra=sys.argv[1:] 
    routes=list(dict.fromkeys(links+extra))
    print('routes', len(routes))
    for h in routes:
        pg.goto('http://127.0.0.1:5180/'+h); pg.wait_for_timeout(2500)
    pg.goto('http://127.0.0.1:5180/#/dashboard'); pg.wait_for_timeout(6000); print('DASH', pg.inner_text('main')[:700].replace(chr(10),' | ')); pg.goto('http://127.0.0.1:5180/#/health'); pg.wait_for_timeout(4000); print('HEALTH', pg.inner_text('main')[:400].replace(chr(10),' | ')); pg.screenshot(path='/tmp/srv.png')
    b.close()
print('console errors', len(errs)); [print(' ',e) for e in errs[:30]]
print('rejected', len(bad)); 
seen=set()
for x in bad:
    k=x[2][:120]
    if k in seen: continue
    seen.add(k); print(' ',x)
