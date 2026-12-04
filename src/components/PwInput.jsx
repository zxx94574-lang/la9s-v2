// 密码输入框：右边一只小眼睛（点一下看 / 再点藏），全站密码框统一用这一个（12-01 Frank：不要「显示」两个字）
import React, { useState } from 'react';

export const Eye = ({ off, size = 20 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z" />
    <circle cx="12" cy="12" r="3" />
    {off && <path d="M4 4l16 16" />}
  </svg>);

export default function PwInput({ value, onChange, className = 'in', style, wrapStyle, autoComplete = 'current-password', name, id, placeholder, autoFocus, onKeyDown, onCaps, big, shown, onShown, inputMode, labels = ['看密码', '藏起来'] }) {
  const [own, setOwn] = useState(false);
  const show = shown ?? own; const setShow = onShown ?? setOwn;
  const caps = (e) => { try { onCaps?.(!!e.getModifierState?.('CapsLock')); } catch { /* 老浏览器没有 */ } };
  return (
    <span className={`pwin ${big ? 'big' : ''}`} style={wrapStyle}>
      <input className={className} style={style} type={show ? 'text' : 'password'} name={name} id={id} autoComplete={autoComplete} placeholder={placeholder} autoFocus={autoFocus} inputMode={inputMode}
        autoCapitalize="off" autoCorrect="off" spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={onKeyDown} onKeyUp={caps} />
      <button type="button" className="pwin-eye" tabIndex={-1} aria-label={show ? labels[1] : labels[0]} title={show ? labels[1] : labels[0]} aria-pressed={show} onClick={() => setShow(!show)}><Eye off={show} /></button>
    </span>);
}
