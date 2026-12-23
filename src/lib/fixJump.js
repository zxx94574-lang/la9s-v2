// 652（12-23 Frank：「某些步骤卡住了，我点了之后，它应该能够自动跳转到那一步骤，这个是全局的」）
// 每个能解开卡点的地方挂 data-fix="名字"（那一条横幅 / 那一块），里面真正要点的按钮挂 data-fix-go。
// 任何红色报错提示（toast err）都会过一遍 RULES：认得出是被什么拦的，就滑到那里、闪一下，并替他点开。
// 新加一种「会拦人」的规矩：这里加一行 + 那个地方挂 data-fix，就自动会跳。
export const RULES = [
  [/首单|第一次出货|首次出货/, 'first'],
  [/改价.*(批|审)|等中方(审批|批)|待审批|申请特价/, 'approve'],
  [/档位(没定|没确认)|定档位|申请定级/, 'tier'],
  [/超过客户确认的数量/, 'qty'],
  [/先找货、不出库|先别出库|卡住出库|等中方放行出库/, 'hold'],
  [/退货.*(对清|没走完)/, 'returns'],
  [/欠款|超账期|超上限|上限|没结清|没付清|放行|名下.*没收回/, 'debt'],
];
export function fixJump(key) {
  const box = [...document.querySelectorAll(`[data-fix="${key}"]`)].find((x) => x.offsetParent !== null); if (!box) return false;
  const top = (document.querySelector('header.top')?.offsetHeight || 0) + (document.querySelector('.flow2.stuck, .flow2')?.offsetHeight || 0) + 12;
  window.scrollTo({ top: Math.max(0, window.scrollY + box.getBoundingClientRect().top - top), behavior: 'smooth' });
  box.classList.remove('fix-flash'); void box.offsetWidth; box.classList.add('fix-flash'); setTimeout(() => box.classList.remove('fix-flash'), 2600);
  const b = box.querySelector('[data-fix-go]'); if (b && !b.disabled) setTimeout(() => { if (b.isConnected && !document.querySelector('.overlay')) b.click(); }, 450);
  return true;
}
export function fixFor(text) { if (document.querySelector('.overlay')) return false;   // 弹窗里的报错就在弹窗里改
  const r = RULES.find(([re]) => re.test(String(text || ''))); return r ? fixJump(r[1]) : false; }
