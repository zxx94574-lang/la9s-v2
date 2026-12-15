// 12-15 Frank：点开的明细（指标 ☰、看板 ☰ 等）也算「一步」—— 按「← 返回」或 Esc 先把它收起来，没有开着的再回上一页。
// 用法：useBackClose(open, () => setOpen(false))；App 的 navBack 先问 popBack()。
import { useEffect, useRef } from 'react';

const stack = [];
const ping = () => window.dispatchEvent(new CustomEvent('la9s:backstack', { detail: stack.length }));
export const backDepth = () => stack.length;
export function popBack() {
  const top = stack.pop(); if (!top) return false;
  ping(); top.fn.current?.(); return true;
}
export function useBackClose(open, close) {
  const fn = useRef(close); fn.current = close;
  useEffect(() => {
    if (!open) return undefined;
    const item = { fn }; stack.push(item); ping();
    return () => { const i = stack.indexOf(item); if (i >= 0) { stack.splice(i, 1); ping(); } };
  }, [open]);
}
