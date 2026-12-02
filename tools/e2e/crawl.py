import asyncio, sys, json, re
sys.path.insert(0, '/home/claude/e2e')
from lib import *
ROUTES = ['dashboard','todo','sop','attendance','kpi','report','poprofit','margin','rules','options','changes','decisions','health','codes','orders','inquiry','fob','accounts','customers','hotline','visits','stores',
  'receipts','balances','ar','cash','kingdee','stock','bins','count','po','replenish','unmet','purchase','cnfin','pricing','materials','staff','import','quote/new']
LIST = """() => { const main = document.querySelector('main.content'); const out = []; const bad = /删除|作废|撤销|确认|提交|保存|导出|打印|复制|发送|批|驳回|重置|清空|导入整库|恢复|上传|拍照|粘贴|选图|下推|签到|打卡|登出|退出/;
  [...main.querySelectorAll('button')].forEach((b, i) => { const r = b.getBoundingClientRect(); const t = (b.innerText || b.title || b.getAttribute('aria-label') || '').trim().slice(0, 14);
    if (r.width < 4 || b.disabled || bad.test(t) || b.closest('table, .tabs, .grid-tools, .modal, .gridwrap')) return;
    if (/^[＋+]|新|⚙|设置|参数|登记|添加|规则|筛选|编辑|改|记|申请|派|ⓘ|明细|☰|调/.test(t) || b.classList.contains('gear') || t === '') { b.setAttribute('data-crawl', String(out.length)); out.push(t); } });
  return out; }"""
CHK = """() => { const vw = innerWidth, vh = innerHeight; const ms = [...document.querySelectorAll('.modal, .drawer, .pop, .menu, .sheet')].filter(m => m.getBoundingClientRect().width > 0);
  return ms.map(m => { const r = m.getBoundingClientRect(); const prob = []; if (r.left < -1 || r.right > vw + 1) prob.push('出屏 x ' + Math.round(r.left) + '..' + Math.round(r.right)); if (r.top < -1) prob.push('出屏 top ' + Math.round(r.top));
    if (m.scrollWidth > m.clientWidth + 2) prob.push('横向溢出 ' + (m.scrollWidth - m.clientWidth));
    for (const el of m.querySelectorAll('*')) { const e = el.getBoundingClientRect(); if (e.width > 0 && e.right > r.right + 3 && !el.closest('.gridwrap, table, .tw, .catf, [style*="overflow"]')) { prob.push('子元素超框 ' + el.tagName + '.' + String(el.className).slice(0, 20) + ' +' + Math.round(e.right - r.right)); break; } }
    return { cls: m.className.slice(0, 24), title: (m.querySelector('h2,h3,.modal-h')?.innerText || '').slice(0, 20), prob }; }); }"""
async def run(width, height, mobile):
    s = await start(width, height, mobile=mobile); p = s.page; found = []; n = 0; opened = 0
    for r in ROUTES:
        await go(s, r, 1100)
        names = await p.evaluate(LIST)
        for i, t in enumerate(names[:14]):
            e0 = len(s.errors)
            try:
                loc = p.locator(f'[data-crawl="{i}"]').first
                if not await loc.count() or not await loc.is_visible(): continue
                await loc.click(timeout=2500); n += 1; await p.wait_for_timeout(350)
                res = await p.evaluate(CHK)
                if res: opened += 1
                for m in res:
                    if m['prob']: found.append((r, t, m['title'], m['prob']))
                if len(s.errors) > e0: found.append((r, t, 'ERR', s.errors[e0:][:2]))
                for _ in range(3):
                    if not await p.evaluate("() => !!document.querySelector('.modal, .drawer, .scrim, .pop, .menu, .sheet')"): break
                    await p.keyboard.press('Escape'); await p.wait_for_timeout(200)
                else: found.append((r, t, 'Esc 关不掉', []))
                if not (await p.evaluate("() => location.hash")).endswith(r):
                    await go(s, r, 900); await p.evaluate(LIST)
            except Exception as ex:
                found.append((r, t, 'CLICK', str(ex)[:90])); await go(s, r, 900); await p.evaluate(LIST)
    print(f'{width}px: clicked {n}, layers opened {opened}, findings {len(found)}')
    for f in found: print('  ', json.dumps(f, ensure_ascii=False)[:260])
    await stop(s)
async def main():
    await run(1440, 900, False); await run(390, 800, True)
asyncio.run(main())
