// 564 (Frank 12-04): 持有人往来 —— Roland 的银行 / Wave / 现金是「过路账」。一张明细、一个总数：
//   代收（三个渠道只是标签）记加；交回现金、财务核对过的代付记减；个人借款单独一个小数（借出加、交现金还 / 工资里扣减）。
//   不分渠道各算余额：公司只管他总共欠多少。
import React, { useState } from 'react';
import { q, call } from '../db/client.js';
import { useApp, useData, Pill, Modal, Info, MoneyIn, DatePicker, PhotoInput, Choice, Assumed } from './ui.jsx';
import { OptChoice, useOpts } from './Opts.jsx';
import Grid from './Grid.jsx';
import { hasAny } from '../lib/domain.js';
import { money, dDate, today, friendlyError } from '../lib/format.js';

const N = (v) => Number(v || 0);
const CH = { bank: '银行', wave: 'Wave', cash: '现金', orange: 'Orange', other: '其他' };

export function useHolders() {
  const { org, role, tick } = useApp();
  const { data } = useData(async () => {
    if (!hasAny(role, ['admin', 'finance'])) return null;
    const [accs, loans] = await Promise.all([
      q(`select a.id, a.name, a.kind, a.currency, a.holder_employee_id as holder_id, e.short_name as holder from app.cash_accounts a join app.employees e on e.id = a.holder_employee_id
         where a.org_id = $1 and a.active and a.is_public order by a.sort nulls last, a.name`, [org]),
      q(`select l.id, l.employee_id, e.short_name as emp, l.kind, l.amount, l.on_date, l.note, l.payroll_month, l.created_at from app.staff_loans l join app.employees e on e.id = l.employee_id where l.org_id = $1 order by l.on_date, l.created_at`, [org]).catch(() => [])]);
    const moves = accs.length ? await q(`select m.id, m.account_id, m.amount, m.on_date, m.kind, m.status, m.payer, m.note, m.category, m.created_at, app.move_sign(m) as sign, c.name as customer, r.rcv_no
      from app.cash_moves m left join app.customers c on c.id = m.customer_id left join app.receipts r on r.id = m.receipt_id where m.account_id = any($1::uuid[]) order by m.on_date, m.created_at`, [accs.map((a) => a.id)]) : [];
    const ids = [...new Set([...accs.map((a) => a.holder_id), ...loans.map((l) => l.employee_id)])];
    return ids.map((id) => {
      const mine = accs.filter((a) => a.holder_id === id); const accOf = Object.fromEntries(mine.map((a) => [a.id, a]));
      const name = mine[0]?.holder || loans.find((l) => l.employee_id === id)?.emp; const cur = mine[0]?.currency || 'XOF';
      const rows = [
        ...moves.filter((m) => accOf[m.account_id]).map((m) => { const s = N(m.sign); const pend = s === 0 && m.status === 'pending';
          const what = s > 0 ? `代收 ${m.customer || m.payer || ''}${m.rcv_no ? ` · ${m.rcv_no}` : ''}` : m.kind === 'handover' ? '交回现金' : m.kind === 'expense' ? `代付 ${m.note || ''}${m.category ? `（${m.category}）` : ''}` : (m.note || m.kind);
          return { id: m.id, d: m.on_date, at: m.created_at, what, ch: s > 0 ? CH[accOf[m.account_id].kind] : '', plus: s > 0 ? N(m.amount) : 0, minus: s < 0 ? N(m.amount) : 0, pend: pend ? N(m.amount) : 0, pk: m.kind, bucket: '代收', status: m.status }; })
          .filter((r) => r.plus || r.minus || r.pend),
        ...loans.filter((l) => l.employee_id === id).map((l) => ({ id: l.id, d: l.on_date, at: l.created_at, what: l.kind === 'lend' ? `借款 ${l.note || ''}` : l.kind === 'repay_cash' ? `还借款（现金）${l.note || ''}` : `还借款（${String(l.payroll_month || '').slice(0, 7)} 工资里扣）`,
          ch: '', plus: l.kind === 'lend' ? N(l.amount) : 0, minus: l.kind === 'lend' ? 0 : N(l.amount), pend: 0, bucket: '借款' })),
      ].map((r) => ({ ...r, k: `${dDate(r.d)} ${r.at ? new Date(r.at).toISOString() : ''}` })).sort((x, y) => (x.k < y.k ? -1 : x.k > y.k ? 1 : 0));
      let run = 0; for (const r of rows) { run += r.plus - r.minus; r.run = run; }
      const held = rows.filter((r) => r.bucket === '代收').reduce((s, r) => s + r.plus - r.minus, 0);
      const loan = rows.filter((r) => r.bucket === '借款').reduce((s, r) => s + r.plus - r.minus, 0);
      return { id, name, cur, accounts: mine, rows, held, loan, total: held + loan, pendExp: rows.filter((r) => r.pk === 'expense' && r.pend).reduce((s, r) => s + r.pend, 0), pendHand: rows.filter((r) => r.pk === 'handover' && r.pend).reduce((s, r) => s + r.pend, 0) };
    });
  }, [org, role, tick]);
  return data;
}

export default function HolderLedger({ accounts }) {
  const { role } = useApp();
  const data = useHolders(); const [open, setOpen] = useState(null); const [m, setM] = useState(null);
  if (!data) return null;
  const admin = hasAny(role, ['admin']);
  const cols = [
    { key: 'd', label: '日期', w: 100, render: (r) => dDate(r.d) },
    { key: 'what', label: '事项', w: 300, render: (r) => <>{r.what}{r.pend > 0 && <Pill tone="amber">{r.pk === 'handover' ? '等中方确认收到' : '等财务核对'} {money(r.pend)}</Pill>}</> },
    { key: 'ch', label: '渠道', w: 80 },
    { key: 'bucket', label: '哪一类', w: 80 },
    { key: 'plus', label: '加', w: 110, type: 'money', value: (r) => r.plus || null, render: (r) => (r.plus ? money(r.plus) : '') },
    { key: 'minus', label: '减', w: 110, type: 'money', value: (r) => r.minus || null, render: (r) => (r.minus ? money(r.minus) : '') },
    { key: 'run', label: '他还欠', w: 120, type: 'money', value: (r) => r.run, render: (r) => <b>{money(r.run)}</b> },
  ];
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="card-h"><h2>往来（钱在个人手里）<Info>客户把钱付到他的银行、Wave 或现金：客户的账当下就冲了，钱记在他头上，直到他把现金交到公司。三个渠道只是标签，不分开算余额；公司只看他总共欠多少。他替公司付的钱，财务核对选好分类后才减。借款是他个人欠的，单独一个数。</Info></h2>
        <span className="grow" />
        <button type="button" className="btn sm" onClick={() => setM({ t: 'hexp' })}>替他记一笔代付</button>
        <button type="button" className="btn sm" onClick={() => setM({ t: 'loan' })}>员工借款 / 还款</button></div>
      {!data.length && <div className="small muted" style={{ padding: 12 }}>没有人手里拿着公司的钱，也没有借款。</div>}
      <div className="numblocks">
        {data.map((h) => (
          <button type="button" key={h.id} className={`numblock ${h.total > 0 ? 'amber' : ''} ${open === h.id ? 'on' : ''}`} aria-expanded={open === h.id} onClick={() => setOpen(open === h.id ? null : h.id)}>
            <b>{money(h.total, h.cur)}</b><span>{h.name} 共欠公司{h.accounts.length ? '' : '（只有借款）'}</span>
            <span className="small">代收没交的 <b>{money(h.held, h.cur)}</b> · 个人借款 <b>{money(h.loan, h.cur)}</b></span>
            {(h.pendExp > 0 || h.pendHand > 0) && <span className="small">{h.pendExp > 0 && <Pill tone="amber">代付等核对 {money(h.pendExp)}</Pill>} {h.pendHand > 0 && <Pill tone="blue">交款等确认 {money(h.pendHand)}</Pill>}</span>}
          </button>))}
      </div>
      {data.filter((h) => h.id === open).map((h) => <Grid key={h.id} id="holder-ledger" maxHeight={420} rows={[...h.rows].reverse()} columns={cols} empty="还没有记录"
        foot={(rows) => ({ d: `${rows.length} 笔`, plus: money(rows.reduce((s, r) => s + r.plus, 0)), minus: money(rows.reduce((s, r) => s + r.minus, 0)), run: money(h.total) })} />)}
      {m?.t === 'loan' && <LoanModal accounts={accounts} admin={admin} onClose={() => setM(null)} />}
      {m?.t === 'hexp' && <HolderExpenseModal holders={data.filter((h) => h.accounts.length)} onClose={() => setM(null)} />}
    </div>);
}

// 借款三件事：借出（只中方）/ 交现金还 / 工资里扣（只中方）
export function LoanModal({ accounts, admin, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const [t, setT] = useState(admin ? 'lend' : 'cash');
  const [f, setF] = useState({ emp: '', account: accounts.find((a) => !a.is_public && a.kind === 'cash')?.account_id || '', amount: '', date: today(), month: today().slice(0, 7), proof: '', note: '' });
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v?.target ? v.target.value : v }));
  const { data } = useData(async () => q(`select e.id, e.short_name, app.loan_balance(e.id) as bal from app.employees e where e.org_id = $1 and e.deleted_at is null and coalesce(e.active, true) order by e.short_name`, [org]), [org]);
  const staff = data || []; const e = staff.find((x) => x.id === f.emp); const bal = N(e?.bal); const a = accounts.find((x) => x.account_id === f.account);
  const [sure, setSure] = useState(false); const [busy, setBusy] = useState(false);
  const miss = [!f.emp && '员工', !(N(f.amount) > 0) && '金额', t !== 'pay' && !f.account && '账户', t !== 'pay' && !f.proof && '凭证', t !== 'lend' && N(f.amount) > bal && `他只欠 ${money(bal)}`].filter(Boolean);
  const go = async () => {
    setBusy(true);
    try {
      if (t === 'lend') await call(role, `select app.lend_staff($1,$2,$3,$4,$5,$6)`, [f.emp, f.account, N(f.amount), f.date, f.proof, f.note || null]);
      if (t === 'cash') await call(role, `select app.repay_staff_cash($1,$2,$3,$4,$5,$6)`, [f.emp, f.account, N(f.amount), f.date, f.proof, f.note || null]);
      if (t === 'pay') await call(role, `select app.repay_staff_payroll($1,$2,$3,$4,$5)`, [org, `${f.month}-01`, f.emp, N(f.amount), f.note || null]);
      toast(t === 'lend' ? '借款已记：公司账户出一笔，他欠的借款加上了' : t === 'cash' ? '还款已记' : '已从工资里扣'); refresh(); onClose();
    } catch (err) { toast(friendlyError(err), 'err'); setSure(false); } finally { setBusy(false); }
  };
  const says = t === 'lend' ? `从「${a?.name}」拿出 ${money(f.amount)} 借给 ${e?.short_name}。不算费用，他欠公司的借款变成 ${money(bal + N(f.amount))}。`
    : t === 'cash' ? `${e?.short_name} 交现金还借款 ${money(f.amount)}，进「${a?.name}」。不算收入，他还欠借款 ${money(bal - N(f.amount))}。`
      : `${f.month} 的工资里扣 ${e?.short_name} ${money(f.amount)}：实发少这么多，公司账户不另记流水。他还欠借款 ${money(bal - N(f.amount))}。`;
  return (
    <Modal title="员工借款 / 还款" wide onClose={onClose} footer={<>{miss.length > 0 && <span className="why">还差：{miss.join('、')}</span>}<button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={miss.length > 0} onClick={() => setSure(true)}>保存</button></>}>
      <div className="stack">
        <div className="field"><label>做哪件事</label><Choice flat value={t} onChange={setT} options={[...(admin ? [['lend', '借钱给员工']] : []), ['cash', '员工交现金还'], ...(admin ? [['pay', '从工资里扣']] : [])]} /></div>
        <div className="grid2">
          <div className="field req"><label>员工</label><OptChoice optKey="emp_list" title="员工名单" data value={f.emp} onChange={(v) => set('emp')(v)} options={staff.map((x) => [x.id, `${x.short_name}${N(x.bal) > 0 ? ` · 欠 ${money(x.bal)}` : ''}`])} placeholder="选员工" /></div>
          <div className="field req"><label>金额 XOF{e ? <span className="small muted"> · 他现在欠借款 {money(bal)}</span> : null}</label><MoneyIn className="in" inputMode="numeric" value={f.amount} onChange={(ev) => set('amount')(ev.target.value.replace(/[^\d.]/g, ''))} /></div>
          {t !== 'pay' && <div className="field req"><label>{t === 'lend' ? '从哪个账户出' : '进哪个账户'}</label><OptChoice optKey="cash_accounts" title="资金账户" data value={f.account} onChange={(v) => set('account')(v)} options={accounts.filter((x) => !x.is_public).map((x) => [x.account_id, x.name])} /></div>}
          {t !== 'pay' && <div className="field req"><label>日期</label><DatePicker value={f.date} onChange={set('date')} /></div>}
          {t === 'pay' && <div className="field req"><label>哪个月的工资</label><input className="in" type="month" value={f.month} onChange={set('month')} /></div>}
          <div className="field" style={t === 'pay' ? undefined : { gridColumn: '1 / -1' }}><label>说明</label><input className="in" value={f.note} onChange={set('note')} /></div>
        </div>
        {t !== 'pay' && <div className="field req"><label>凭证（借条 / 收条 / 转账截图）</label><PhotoInput value={f.proof} onChange={set('proof')} invalid={!f.proof} /></div>}
      </div>
      {sure && <Modal title="确认" risk="red" onClose={() => setSure(false)} footer={<><button type="button" className="btn" onClick={() => setSure(false)}>回去改</button><button type="button" className="btn primary" disabled={busy} onClick={go}>确认</button></>}><div style={{ fontSize: 14, lineHeight: 1.6 }}>{says}</div></Modal>}
    </Modal>);
}

// 持有人记代付：金额 / 日期 / 事项 / 凭证，不选账户、不选分类（财务核对时选）。holders 传进来 = 财务替他记；不传 = 本人记
export function HolderExpenseModal({ holders, onClose }) {
  const { org, role, toast, refresh } = useApp();
  const [f, setF] = useState({ holder: holders?.[0]?.id || '', amount: '', date: today(), note: '', proof: '' });
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v?.target ? v.target.value : v }));
  const [sure, setSure] = useState(false); const [busy, setBusy] = useState(false);
  const miss = [holders && !f.holder && '谁付的', !(N(f.amount) > 0) && '金额', !f.note.trim() && '花在哪', !f.proof && '凭证'].filter(Boolean);
  const go = async () => {
    setBusy(true);
    try { await call(role, `select app.holder_expense($1,$2)`, [org, JSON.stringify({ holder_id: holders ? f.holder : '', amount: N(f.amount), on: f.date, note: f.note, proof: f.proof })]);
      toast('已记，等财务核对；核对后才从欠公司的钱里减'); refresh(); onClose(); }
    catch (err) { toast(friendlyError(err), 'err'); setSure(false); } finally { setBusy(false); }
  };
  return (
    <Modal title={holders ? '替他记一笔代付' : '记一笔代付（我替公司付的钱）'} onClose={onClose} footer={<>{miss.length > 0 && <span className="why">还差：{miss.join('、')}</span>}<button type="button" className="btn" onClick={onClose}>取消</button><button type="button" className="btn primary" disabled={miss.length > 0} onClick={() => setSure(true)}>保存</button></>}>
      <div className="stack">
        <div className="grid2">
          {holders && <div className="field req"><label>谁付的</label><Choice value={f.holder} onChange={set('holder')} options={holders.map((h) => [h.id, h.name])} /></div>}
          <div className="field req"><label>日期</label><DatePicker value={f.date} onChange={set('date')} /></div>
          <div className="field req"><label>金额 XOF</label><MoneyIn className="in" inputMode="numeric" value={f.amount} onChange={(ev) => set('amount')(ev.target.value.replace(/[^\d.]/g, ''))} /></div>
        </div>
        <div className="field req"><label>花在哪（写清楚）</label><input className="in" value={f.note} onChange={set('note')} placeholder="例：送 KABRE 的货，Yango 货车" /></div>
        <div className="field req"><label>凭证（收条 / 转账截图）</label><PhotoInput value={f.proof} onChange={set('proof')} invalid={!f.proof} /></div>
      </div>
      {sure && <Modal title="确认这笔代付" risk="yellow" onClose={() => setSure(false)} footer={<><button type="button" className="btn" onClick={() => setSure(false)}>回去改</button><button type="button" className="btn primary" disabled={busy} onClick={go}>确认</button></>}>
        <div style={{ fontSize: 14, lineHeight: 1.6 }}>{dDate(f.date)} 替公司付了 <b>{money(f.amount)} XOF</b>：{f.note}。财务核对后才从欠公司的钱里减。</div></Modal>}
    </Modal>);
}

// 财务核对持有人的代付：选分类 = 生效
export function VerifyHolderExpense({ m, classes, onClose }) {
  const { role, toast, refresh } = useApp();
  // 647：系统自动生成的代付（到货运费等）已经按规则带好分类 → 直接用，核对只点一下
  const [f, setF] = useState({ biz: m.biz_type || '备件', flow: m.flow_class || '运营费用', cat: m.category || '', note: '' }); const [no, setNo] = useState(false);
  const B = useOpts('cash_biz', classes.biz, f.biz), F = useOpts('cash_flow_out', undefined, f.flow), S = useOpts('cash_subject', classes.subject.filter((x) => x !== '退款'), f.cat);
  const lab = (o, v) => (o.all || []).find(([k]) => String(k) === String(v))?.[1] || (String(v || '').startsWith('x:') ? String(v).slice(2) : v || '');
  const needCat = f.flow === '运营费用';
  const go = async (ok) => {
    try { await call(role, `select app.verify_holder_expense($1,$2,$3)`, [m.id, ok, JSON.stringify(ok ? { biz: lab(B, f.biz), flow: lab(F, f.flow), category: needCat ? lab(S, f.cat) : '', note: f.note } : { note: f.note })]);
      toast(ok ? '已核对：记成公司支出，他欠的钱减掉这一笔' : '已标成不认'); refresh(); onClose(); }
    catch (e) { toast(friendlyError(e), 'err'); }
  };
  return (
    <Modal title="核对这笔代付" onClose={onClose} footer={<><button type="button" className="btn" onClick={() => (no ? go(false) : setNo(true))} disabled={no && !f.note.trim()}>{no ? '确认不认' : '不认'}</button><span className="grow" /><button type="button" className="btn" onClick={onClose}>取消</button>
      <button type="button" className="btn primary" disabled={needCat && !f.cat} onClick={() => go(true)}>核对无误</button></>}>
      <div className="stack">
        <div className="small">{dDate(m.on_date)} · {m.account} · <b>{money(m.amount, m.currency)} {m.currency}</b> · {m.note}</div>
        <div className="grid2">
          <div className="field req"><label>业务板块</label><OptChoice optKey="cash_biz" title="业务板块" value={f.biz} onChange={(v) => setF((x) => ({ ...x, biz: v }))} options={classes.biz} flat /></div>
          <div className="field req"><label>收支大类</label><OptChoice optKey="cash_flow_out" title="支出的收支大类" value={f.flow} onChange={(v) => setF((x) => ({ ...x, flow: v, cat: '' }))} flat /></div>
          {needCat && <div className="field req"><label>科目</label><OptChoice optKey="cash_subject" title="财务科目" value={f.cat} onChange={(v) => setF((x) => ({ ...x, cat: v }))} options={classes.subject.filter((x) => x !== '退款')} /></div>}
          <div className={`field ${no ? 'req' : ''}`}><label>{no ? '为什么不认' : '说明'}</label><input className="in" value={f.note} onChange={(e) => setF((x) => ({ ...x, note: e.target.value }))} /></div>
        </div>
        <Assumed>核对后这笔记成公司的一条支出，同时从他欠公司的钱里减掉；公司自己手里的现金不变（钱是他从代收的钱里付的）。</Assumed>
      </div>
    </Modal>);
}
