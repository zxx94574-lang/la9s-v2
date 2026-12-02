import asyncio, json, sys, os, time
from playwright.async_api import async_playwright
BASE = 'http://127.0.0.1:5177/index.html'
PROFILE = '/home/claude/e2e/profile'
class S:
    pass
async def start(width=1440, height=900, mobile=False, profile=PROFILE, lang=None):
    s = S(); s.pw = await async_playwright().start()
    kw = dict(executable_path='/usr/bin/google-chrome', headless=True, viewport={'width': width, 'height': height}, args=['--no-sandbox'])
    if mobile: kw.update(has_touch=True, is_mobile=True, device_scale_factor=2)
    s.ctx = await s.pw.chromium.launch_persistent_context(profile, **kw)
    s.page = s.ctx.pages[0] if s.ctx.pages else await s.ctx.new_page()
    s.errors = []
    s.page.on('pageerror', lambda e: s.errors.append('PAGEERROR ' + str(e)[:300]))
    s.page.on('console', lambda m: s.errors.append('CONSOLE ' + m.text[:300]) if m.type == 'error' else None)
    await s.page.goto(BASE)
    await s.page.wait_for_selector('main.content, .content', timeout=240000)
    return s
async def go(s, route, wait=700):
    await s.page.evaluate("r => { location.hash = '#/' + r }", route)
    await s.page.wait_for_timeout(wait)
async def stop(s):
    await s.ctx.close(); await s.pw.stop()
