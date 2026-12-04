// 0127 密码规矩（和数据库 app.pw_problem 一致；数据库那边才是最后一道）
const WEAK = new Set(['password1', 'password123', 'abcd1234', 'a1234567', 'qwer1234', 'qwerty123', '1234abcd', '12345678a', 'aa123456', 'la9s1234', 'la9s2026', 'la&9s123', 'azerty123', 'admin123', 'admin1234']);
export const PW_RULE = '至少 8 位，字母和数字都要有，不能带工号';
export function pwProblem(pw, login) {
  const s = String(pw || '');
  if (s.length < 8) return '密码至少 8 位';
  if (!/[A-Za-z]/.test(s) || !/[0-9]/.test(s)) return '密码要同时有字母和数字';
  if (login && s.toLowerCase().includes(String(login).toLowerCase())) return '密码里不能带工号';
  if (WEAK.has(s.toLowerCase())) return '这个密码太常见，换一个';
  if (/^(.)\1+$/.test(s)) return '这个密码太简单，换一个';
  return null;
}
