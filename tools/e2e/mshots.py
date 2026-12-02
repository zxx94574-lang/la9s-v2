import asyncio, sys
sys.path.insert(0, '/home/claude/e2e')
import lib
from lib import *
async def main():
    s = await start(width=390, height=844, mobile=True, profile='/home/claude/e2e/profile-fg'); p = s.page
    for r in ['dashboard','todo','orders','stock','staff']:
        await go(s, r, 3500); await p.screenshot(path=f'/tmp/m-{r}.png')
    # 底栏
    tabs = await p.locator('.mtab, .mbar button, nav.mobile-bar button').count(); print('bottom tabs', tabs)
    print('errors', s.errors[:5]); await stop(s)
asyncio.run(main())
