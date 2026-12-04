// 服务器版登录 (工号 + 密码) · 12-01 Frank 重做：放大、小眼睛、忘记密码走中方待办、Chrome 能记住密码、中英法
import React, { useState } from 'react';
import { login, logout, changePassword, forgot } from '../db/server.js';
import { getLang, setLang, LANGS } from '../lib/i18n.js';
import PwInput from './PwInput.jsx';
import { pwProblem } from '../lib/pwRule.js';

export async function doLogout() { await logout(); location.reload(); }

// 登录页自己的三语小词表（没登录时全站词表还没必要加载判断，这里几句话直接写）
const W = {
  title: ['员工登录', 'Staff sign in', 'Connexion employé'],
  sub: ['LA&9S 科特迪瓦业务系统', 'LA&9S Côte d’Ivoire', 'LA&9S Côte d’Ivoire'],
  id: ['工号', 'Staff ID', 'Matricule'], pw: ['密码', 'Password', 'Mot de passe'],
  go: ['登录', 'Sign in', 'Se connecter'], going: ['登录中…', 'Signing in…', 'Connexion…'],
  forgot: ['忘记密码？', 'Forgot password?', 'Mot de passe oublié ?'],
  caps: ['大写锁定开着', 'Caps Lock is on', 'Verr. Maj activé'],
  see: ['看密码', 'Show password', 'Afficher'], hide: ['藏起来', 'Hide password', 'Masquer'],
  bad: ['工号或密码不对', 'Wrong staff ID or password', 'Matricule ou mot de passe incorrect'],
  seen: ['系统认到的工号', 'ID as read', 'Matricule lu'],
  banned: ['这个账号被锁住或已停用，请找中方', 'This account is locked or disabled. Ask the Chinese team.', 'Compte bloqué ou désactivé. Voir l’équipe chinoise.'],
  noMember: ['这个账号还没开通或已经停用，请联系中方。', 'This account is not active. Contact the Chinese team.', 'Ce compte n’est pas actif. Contactez l’équipe chinoise.'],
  other: ['换个账号', 'Use another account', 'Autre compte'],
  fTitle: ['忘记密码', 'Forgot password', 'Mot de passe oublié'],
  fSub: ['填你的工号，系统会通知中方。中方会给你一个新密码（当面或 WhatsApp），你用它登录后再换成自己的。', 'Enter your staff ID. The Chinese team is notified and will give you a new password (in person or WhatsApp). Sign in with it, then set your own.', 'Saisissez votre matricule. L’équipe chinoise est prévenue et vous donnera un nouveau mot de passe (sur place ou WhatsApp). Connectez-vous avec, puis choisissez le vôtre.'],
  fGo: ['通知中方', 'Notify the Chinese team', 'Prévenir l’équipe chinoise'],
  fDone: ['好了。如果工号没填错，中方已经收到。拿到新密码后回这里登录。', 'Done. If the ID is right, the Chinese team has been notified. Come back here once you get the new password.', 'C’est fait. Si le matricule est correct, l’équipe chinoise est prévenue. Revenez ici avec le nouveau mot de passe.'],
  back: ['← 回登录', '← Back to sign in', '← Retour'],
  cTitle: ['第一次登录，先换成你自己的密码', 'First sign-in: set your own password', 'Première connexion : choisissez votre mot de passe'],
  cTitle2: ['改密码', 'Change password', 'Changer le mot de passe'],
  cSub: ['现在的密码是中方帮你设的。换成只有你自己知道的，以后系统里记的「谁做的」就只认你。', 'Your current password was set by the Chinese team. Choose one only you know: from now on the system records what you do under your name.', 'Le mot de passe actuel a été défini par l’équipe chinoise. Choisissez-en un que vous seul connaissez : le système enregistre vos actions à votre nom.'],
  old: ['原密码', 'Current password', 'Mot de passe actuel'], oldF: ['原密码（中方给你的那个）', 'Current password (the one you were given)', 'Mot de passe actuel (celui reçu)'],
  n1: ['新密码（至少 8 位，字母和数字都要有）', 'New password (8+ characters, letters and numbers)', 'Nouveau mot de passe (8 caractères min., lettres et chiffres)'], n2: ['再输一次新密码', 'New password again', 'Répétez le nouveau mot de passe'],
  save: ['保存新密码', 'Save new password', 'Enregistrer'], saving: ['保存中…', 'Saving…', 'Enregistrement…'], cancel: ['取消', 'Cancel', 'Annuler'],
  eOld: ['还差：原密码', 'Enter the current password', 'Saisissez le mot de passe actuel'], eLen: ['新密码至少 8 位', 'New password needs 8+ characters', '8 caractères minimum'],
  eMix: ['新密码要同时有字母和数字', 'Use both letters and numbers', 'Mettez des lettres et des chiffres'],
  eLogin: ['新密码里不能带工号', 'Do not put your ID in the password', 'N’utilisez pas votre matricule'],
  eWeak: ['这个密码太常见，换一个', 'This password is too common, choose another', 'Mot de passe trop courant, choisissez-en un autre'],
  eExpired: ['初始密码已经过期了（3 天内没改），找中方重设一次。', 'Your starting password has expired (not changed within 3 days). Ask the Chinese team to reset it.', 'Le mot de passe de départ a expiré (non changé sous 3 jours). Demandez à l’équipe chinoise de le réinitialiser.'],
  eSame: ['两次输入的新密码不一样', 'The two new passwords differ', 'Les deux mots de passe diffèrent'], eEq: ['新密码不能和原来的一样', 'New password must differ from the current one', 'Le nouveau doit être différent de l’actuel'],
  eWrong: ['原密码不对', 'Current password is wrong', 'Mot de passe actuel incorrect'],
  cForgot: ['忘了原密码：找中方重设。', 'Forgot it? Ask the Chinese team to reset it.', 'Oublié ? Demandez à l’équipe chinoise.'],
};
const useW = () => { const [lang, set] = useState(getLang()); const w = (k) => W[k][lang === 'en' ? 1 : lang === 'fr' ? 2 : 0]; return [w, lang, (l) => { setLang(l); set(l); }]; };
const LangBar = ({ lang, pick }) => (
  <div className="login-lang" role="group" aria-label="Language">{LANGS.map(([k, n]) => <button key={k} type="button" className={lang === k ? 'on' : ''} aria-pressed={lang === k} onClick={() => pick(k)}>{n}</button>)}</div>);

// 让浏览器（Chrome / Edge）弹「要保存密码吗」：表单本身是标准写法（name + autocomplete）；能用凭据接口的再明说一次
async function offerSave(id, password) {
  try {
    if (window.PasswordCredential && navigator.credentials?.store) await navigator.credentials.store(new window.PasswordCredential({ id, password, name: id }));
  } catch { /* 用户点了不保存 / 浏览器不支持：不影响登录 */ }
}
const normId = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, '').toUpperCase();

export function StaffLogin({ noMember }) {
  const [w, lang, pick] = useW();
  const [id, setId] = useState(''); const [pw, setPw] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false); const [caps, setCaps] = useState(false); const [mode, setMode] = useState('login'); const [sent, setSent] = useState(false);
  const go = async (e) => {
    e.preventDefault(); if (busy || !id || !pw) return; setBusy(true); setErr(''); setShow(false);   // 交上去时一定是密码框，浏览器才认得出这是登录
    try { await login(id, pw); await offerSave(normId(id), pw); location.reload(); }
    catch (x) { const m = String(x.message || x); setErr(/banned|停用|锁/.test(m) ? w('banned') : /不对|invalid/i.test(m) ? `${w('bad')}（${w('seen')}：${(m.match(/：([A-Z0-9]+)）/) || [])[1] || normId(id)}）` : m); setBusy(false); }
  };
  const ask = async (e) => { e.preventDefault(); if (busy || !id) return; setBusy(true); try { await forgot(id); } catch { /* 对不对都回同一句 */ } setSent(true); setBusy(false); };
  return (
    <div className="login-page">
      <div className="login-card">
        <LangBar lang={lang} pick={pick} />
        <img className="login-logo" src="./la9s-logo.png" alt="LA&9S" />
        {mode === 'login' ? (
          <form onSubmit={go} className="login-form" autoComplete="on">
            <h1>{w('title')}</h1><div className="login-sub">{w('sub')}</div>
            {noMember && <div className="banner warn">{w('noMember')} <button type="button" className="btn sm" onClick={doLogout}>{w('other')}</button></div>}
            <label htmlFor="la9s-user">{w('id')}</label>
            <input className="in" id="la9s-user" name="username" autoFocus autoComplete="username" autoCapitalize="characters" autoCorrect="off" spellCheck={false} placeholder="S001" value={id} onChange={(e) => setId(e.target.value)} />
            <label htmlFor="la9s-pass">{w('pw')}</label>
            <PwInput big id="la9s-pass" name="password" value={pw} onChange={setPw} shown={show} onShown={setShow} onCaps={setCaps} labels={[w('see'), w('hide')]} />
            {caps && <div className="login-caps">⇪ {w('caps')}</div>}
            {err && <div className="banner warn" role="alert">{err}</div>}
            <button type="submit" className="btn primary login-go" disabled={busy || !id || !pw}>{busy ? w('going') : w('go')}</button>
            <button type="button" className="login-link" onClick={() => { setMode('forgot'); setErr(''); setSent(false); }}>{w('forgot')}</button>
          </form>
        ) : (
          <form onSubmit={ask} className="login-form">
            <h1>{w('fTitle')}</h1><div className="login-sub left">{w('fSub')}</div>
            {sent ? <div className="banner ok" role="status">{w('fDone')}</div> : <>
              <label htmlFor="la9s-fid">{w('id')}</label>
              <input className="in" id="la9s-fid" autoFocus autoComplete="username" autoCapitalize="characters" placeholder="S001" value={id} onChange={(e) => setId(e.target.value)} />
              <button type="submit" className="btn primary login-go" disabled={busy || !id}>{w('fGo')}</button></>}
            <button type="button" className="login-link" onClick={() => setMode('login')}>{w('back')}</button>
          </form>
        )}
      </div>
      <div className="login-foot">LA&9S · la9s.com</div>
    </div>
  );
}

// 0116：改密码。中方设 / 重设密码后第一次登录必须改（forced）；平时在「我的」里也能改
export function ChangePassword({ forced, who, login: loginId, expired, onDone, onCancel }) {
  const [w, lang, pick] = useW();
  const [old, setOld] = useState(''); const [a, setA] = useState(''); const [b, setB] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const pp = a ? pwProblem(a, loginId) : '密码至少 8 位';
  const ppW = (m) => (/8 位/.test(m) ? w('eLen') : /字母和数字/.test(m) ? w('eMix') : /工号/.test(m) ? w('eLogin') : /常见|简单/.test(m) ? w('eWeak') : /过期/.test(m) ? w('eExpired') : m);
  const why = !old ? w('eOld') : pp ? ppW(pp) : a !== b ? w('eSame') : a === old ? w('eEq') : '';
  const go = async (e) => {
    e.preventDefault(); if (why) { setErr(why); return; } setBusy(true); setErr('');
    try { await changePassword(old, a); if (loginId) await offerSave(normId(loginId), a); onDone?.(); }
    catch (x) { const m = String(x.message || x).replace(/^[A-Z_]+:\s*/, ''); setErr(/原密码不对/.test(m) ? w('eWrong') : ppW(m)); setBusy(false); }
  };
  const form = (
    <form onSubmit={go} className="login-form" autoComplete="on">
      <h1>{forced ? w('cTitle') : w('cTitle2')}</h1>
      {forced && <div className="login-sub left">{who ? `${who}，` : ''}{w('cSub')}</div>}
      {expired && <div className="banner warn" role="alert">{w('eExpired')}</div>}
      {/* 给浏览器的密码管理器认人用：改完它会问「要更新保存的密码吗」 */}
      <input type="text" name="username" autoComplete="username" value={loginId || ''} readOnly hidden />
      <label>{forced ? w('oldF') : w('old')}</label>
      <PwInput big name="current-password" autoFocus autoComplete="current-password" value={old} onChange={setOld} labels={[w('see'), w('hide')]} />
      <label>{w('n1')}</label>
      <PwInput big name="new-password" autoComplete="new-password" value={a} onChange={setA} labels={[w('see'), w('hide')]} />
      <label>{w('n2')}</label>
      <PwInput big name="new-password-2" autoComplete="new-password" value={b} onChange={setB} labels={[w('see'), w('hide')]} />
      {err && <div className="banner warn" role="alert">{err}</div>}
      <div className="row" style={{ gap: 10, marginTop: 22 }}>
        {forced ? <button type="button" className="btn login-2nd" onClick={doLogout}>{w('other')}</button> : <button type="button" className="btn login-2nd" onClick={onCancel}>{w('cancel')}</button>}
        <span className="grow" />
        <button type="submit" className="btn primary login-go" style={{ width: 'auto', minWidth: 160, marginTop: 0 }} disabled={busy}>{busy ? w('saving') : w('save')}</button>
      </div>
      <div className="login-sub left" style={{ marginTop: 10 }}>{w('cForgot')}</div>
    </form>);
  if (!forced) return <div className="login-inline">{form}</div>;
  return (
    <div className="login-page">
      <div className="login-card wide"><LangBar lang={lang} pick={pick} /><img className="login-logo" src="./la9s-logo.png" alt="LA&9S" />{form}</div>
    </div>);
}
