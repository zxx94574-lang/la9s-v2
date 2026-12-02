import os
from playwright.sync_api import sync_playwright
px=os.environ.get('HTTPS_PROXY')
JS="""() => { const out=[]; const vw=document.documentElement.clientWidth;
 if (document.documentElement.scrollWidth>vw+1) out.push('hscroll '+document.documentElement.scrollWidth);
 for (const el of document.querySelectorAll('.login-card *')) { const r=el.getBoundingClientRect(); if(!r.width) continue; if (r.right>vw+1||r.left<-1) out.push('out '+el.className); 
   if (el.children.length===0 && el.textContent.trim().length>3 && r.width<24 && r.height>60) out.push('vertical '+el.textContent.slice(0,10)); }
 const c=document.querySelector('.login-card').getBoundingClientRect(); const lang=document.querySelector('.login-lang').getBoundingClientRect(); const logo=document.querySelector('.login-logo').getBoundingClientRect();
 if (lang.bottom>logo.top+1) out.push('lang overlaps logo'); return out; }"""
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'], proxy={'server':px,'bypass':'127.0.0.1,localhost'})
    pg=b.new_context(viewport={'width':1280,'height':860}).new_page(); pg.goto('http://127.0.0.1:5180/'); pg.wait_for_timeout(2500)
    bad=[]
    for lang in ['Français','English','中文']:
        pg.get_by_role('button', name=lang, exact=True).click()
        for w in range(360,2561,40):
            pg.set_viewport_size({'width':w,'height':860}); r=pg.evaluate(JS)
            if r: bad.append((lang,w,r[:3]))
    print('width sweep problems', len(bad), bad[:6])
    pg.set_viewport_size({'width':1280,'height':860})
    pg.get_by_role('button', name='Français', exact=True).click(); pg.screenshot(path='/tmp/login-fr.png')
    # 眼睛
    pg.locator('#la9s-pass').fill('abc'); t1=pg.locator('#la9s-pass').get_attribute('type'); pg.locator('.pwin-eye').click(); t2=pg.locator('#la9s-pass').get_attribute('type'); print('eye', t1, '->', t2)
    # 错密码：提交时变回密码框
    pg.locator('#la9s-user').fill('S999'); pg.locator('button[type=submit]').click(); pg.wait_for_timeout(3500)
    print('wrong ->', pg.locator('[role=alert]').inner_text(), '| type', pg.locator('#la9s-pass').get_attribute('type'))
    # 忘记密码
    pg.get_by_role('button', name='Mot de passe oublié ?').click(); pg.wait_for_timeout(300); pg.screenshot(path='/tmp/login-forgot.png')
    pg.locator('#la9s-fid').fill('S999'); pg.locator('button[type=submit]').click(); pg.wait_for_timeout(3000)
    print('forgot ->', pg.locator('[role=status]').inner_text()[:80])
    pg.get_by_role('button', name='← Retour').click(); pg.wait_for_timeout(200); print('back ok', pg.locator('#la9s-user').count())
    print('attrs', pg.locator('#la9s-user').get_attribute('name'), pg.locator('#la9s-user').get_attribute('autocomplete'), pg.locator('#la9s-pass').get_attribute('name'), pg.locator('#la9s-pass').get_attribute('autocomplete'))
    b.close()
