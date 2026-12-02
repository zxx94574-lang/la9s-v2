import os, json, subprocess, secrets
from playwright.sync_api import sync_playwright
px=os.environ.get('HTTPS_PROXY'); B='http://127.0.0.1:5180/'
p0=json.load(open('/home/claude/keys/t900.json'))['p']; p1='Zt'+secrets.token_hex(6)
R="dashboard todo sop attendance kpi orders inquiry fob customers stores hotline visits receipts balances ar cash kingdee stock bins count po replenish unmet purchase cnfin pricing materials codes margin poprofit report staff rules options accounts decisions changes health import quote/new".split()
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'], proxy={'server':px,'bypass':'127.0.0.1,localhost'})
    c=b.new_context(viewport={'width':1366,'height':860}); pg=c.new_page()
    errs=[]; bad=[]; navs=[]
    pg.on('pageerror', lambda e: errs.append((pg.url.split('#')[-1], str(e)[:200])))
    pg.on('console', lambda m: errs.append((pg.url.split('#')[-1], m.text[:200])) if m.type=='error' and 'Failed to load resource' not in m.text else None)
    def onresp(r):
        if 'supabase.co' in r.url and r.status>=400:
            try: body=r.text()[:200]
            except Exception: body=''
            try: req=(r.request.post_data or '')[:160]
            except Exception: req=''
            bad.append((pg.url.split('#')[-1], r.status, body, req))
    pg.on('response', onresp); pg.on('framenavigated', lambda f: navs.append(f.url) if f==pg.main_frame else None)
    # A 登录 → 强制改密码
    pg.goto(B); pg.wait_for_selector('#la9s-user'); pg.fill('#la9s-user','t900'); pg.fill('#la9s-pass',p0); pg.click('button[type=submit]')
    pg.wait_for_selector('input[name="new-password"]', timeout=30000); print('A forced change screen:', pg.locator('h1').inner_text()[:30])
    pg.screenshot(path='/tmp/rs-change.png')
    pg.fill('input[name="current-password"]',p0); pg.fill('input[name="new-password"]',p1); pg.fill('input[name="new-password-2"]',p1); pg.click('button[type=submit]')
    pg.wait_for_selector('main.content', timeout=60000); pg.wait_for_timeout(4000)
    print('A entered:', pg.url.split('#')[-1], '| top:', pg.locator('header, .topbar').first.inner_text()[-40:].replace('\n',' '))
    # B 我的
    pg.locator('header button, .topbar button', has_text='系统测试').last.click(); pg.wait_for_timeout(2500)
    me=pg.locator('.drawer, .me-panel, .modal').last.inner_text(); print('B me panel has 系统测试:', '系统测试' in me, '| has Frank:', 'Frank' in me, '| T900:', 'T900' in me, '| links:', [x.inner_text().split('\n')[0] for x in pg.locator('.me-link').all()])
    pg.screenshot(path='/tmp/rs-me.png'); pg.keyboard.press('Escape'); pg.wait_for_timeout(400)
    # C 全部页面
    landed={}
    for r in R[:6]:
        pg.goto(B+'#/'+r); pg.wait_for_timeout(2300); landed[r]=pg.url.split('#/')[-1]
    R=R[:6]
    red=[r for r in R if landed[r]!=r]; print('C routes ok', len(R)-len(red), '| bounced (no access):', red)
    print('C console errors', len(errs), errs[:6]); print('C rejected requests', len(bad)); seen=set()
    for x in bad:
        k=x[2][:90]
        if k not in seen: seen.add(k); print('   ', x)
    # D 成本 / 工资：销售直接查会被拒
    tok=json.loads(pg.evaluate("() => localStorage.getItem('sb-jqtkftmcrgfozbilvyzg-auth-token')"))['access_token']
    def api(sql):
        return subprocess.run(['curl','-s','-X','POST','https://jqtkftmcrgfozbilvyzg.supabase.co/rest/v1/rpc/exec_sql','-H','apikey: sb_publishable_g0YqrKOGILPtXFixvBR1Ug_dEois16f','-H','Authorization: Bearer '+tok,'-H','Content-Type: application/json','-d',json.dumps({'q':sql})],capture_output=True,text=True).stdout[:110]
    print('D cost:', api('select rmb_cost from app.products limit 1')); print('D salary:', api('select base_salary from app.employees limit 1')); print('D export:', api("select app.export_table((select id from app.orgs limit 1),'products')")); print('D customers:', api('select count(*) from app.customers'))
    # E 手机
    m=b.new_context(viewport={'width':390,'height':800}, is_mobile=True, has_touch=True, storage_state=c.storage_state()); mp=m.new_page(); merr=[]; mp.on('pageerror', lambda e: merr.append(str(e)[:150]))
    for r in ['dashboard','todo','orders','attendance','quote/new']:
        mp.goto(B+'#/'+r); mp.wait_for_timeout(3000)
        ov=mp.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
        if ov>1: print('E mobile overflow', r, ov)
    mp.screenshot(path='/tmp/rs-mobile.png'); print('E mobile errors', merr[:3], '| url', mp.url.split('#')[-1])
    # F 登录失效：服务器上锁掉账号，页面应该自己回登录页，不反复刷新
    n0=len(navs); subprocess.run(['node','/home/claude/deploy2/testacct.mjs','lock'],capture_output=True)
    pg.goto(B+'#/todo'); pg.wait_for_timeout(1500); pg.goto(B+'#/orders')
    try: pg.wait_for_selector('#la9s-user', timeout=120000); print('F back to login page: True | navigations', len(navs)-n0)
    except Exception as ex: print('F did NOT return to login:', pg.inner_text('body')[:120].replace('\n',' | '))
    pg.wait_for_timeout(6000); print('F stable (no reload loop): navigations after 6s', len(navs)-n0, '| on login:', pg.locator('#la9s-user').count()==1)
    pg.fill('#la9s-user','T900'); pg.fill('#la9s-pass',p1); pg.click('button[type=submit]'); pg.wait_for_timeout(4000); print('F locked login says:', pg.locator('[role=alert]').inner_text()[:60] if pg.locator('[role=alert]').count() else pg.inner_text('body')[:80])
    b.close()
