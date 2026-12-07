import test from 'node:test'; import assert from 'node:assert/strict';
import { creditReview, addMonths, dayDiff } from '../src/lib/creditReview.js';
const d = (shipped_on, amount, paid_on, due = 0, id = shipped_on) => ({ deal_id: id, biz_no: id, shipped_on, amount, paid_on, due });

test('日期：加月不跨月尾、天数差', () => { assert.equal(addMonths('2027-01-31', 1), '2027-02-28'); assert.equal(addMonths('2027-01-05', 6), '2027-07-05'); assert.equal(dayDiff('2027-01-05', '2027-01-15'), 10); });

test('现金客户：每月都来、量在涨、每单当天结清，满 6 个月 → 可以考虑给账期', () => {
  const deals = [1, 2, 3, 4, 5, 6].map((m) => d(`2027-0${m}-10`, 100000 * m, `2027-0${m}-10`));
  const r = creditReview({ credit_days: 0, credit_limit: null }, deals, '2027-07-20', 6);
  assert.equal(r.first, '2027-01-10'); assert.equal(r.full, true); assert.equal(r.vol.tone, 'green'); assert.equal(r.pay.late, 0); assert.equal(r.stab.ratio, 100);
  assert.equal(r.verdict, 'can_credit'); assert.deepEqual(r.marks, ['m1', 'm3', 'm6']); assert.equal(r.periods.length, 6);
});

test('现金客户：观察期没满 → 再观察；只到 m1', () => {
  const r = creditReview({ credit_days: 0, credit_limit: null }, [d('2027-01-10', 100000, '2027-01-10'), d('2027-02-01', 120000, '2027-02-01')], '2027-02-20', 6);
  assert.equal(r.full, false); assert.equal(r.verdict, 'watch'); assert.deepEqual(r.marks, ['m1']); assert.match(r.why[0], /还没满/);
});

test('现金客户：过夜才结清算晚；最近 3 单都晚 → 维持现金', () => {
  const deals = [d('2027-01-10', 100000, '2027-01-10'), d('2027-02-10', 100000, '2027-02-12'), d('2027-03-10', 100000, '2027-03-15'), d('2027-04-10', 100000, null, 100000)];
  const r = creditReview({ credit_days: 0, credit_limit: null }, deals, '2027-04-20', 3);
  assert.equal(r.pay.late, 3);   // 3 个月的窗口到 04-10（含当天那单，到今天还没付）
  const r6 = creditReview({ credit_days: 0, credit_limit: null }, deals, '2027-04-20', 6);
  assert.equal(r6.pay.late, 3); assert.equal(r6.pay.streak, true); assert.equal(r6.verdict, 'keep_cash'); assert.equal(r6.pay.maxLate, 10);
});

test('有账期 30 天：30 天内付清不算晚；连着 3 单超期 → 建议收紧账期', () => {
  const ok = creditReview({ credit_days: 30, credit_limit: 5000000 }, [d('2027-01-10', 1, '2027-02-05'), d('2027-02-10', 1, '2027-03-01')], '2027-03-20', 3);
  assert.equal(ok.pay.late, 0); assert.equal(ok.verdict, 'keep_credit');
  const bad = creditReview({ credit_days: 30, credit_limit: 5000000 }, [d('2027-01-10', 1, '2027-03-01'), d('2027-02-10', 1, '2027-04-01'), d('2027-03-10', 1, null, 1)], '2027-05-01', 6);
  assert.equal(bad.pay.streak, true); assert.equal(bad.verdict, 'tighten'); assert.match(bad.why.join(), /最近 3 单都超期/);
});

test('提货量跌 + 长时间没来 → 红；没有出库单 → empty', () => {
  const r = creditReview({ credit_days: 0, credit_limit: null }, [d('2027-01-10', 500000, '2027-01-10'), d('2027-01-20', 500000, '2027-01-20'), d('2027-05-01', 50000, '2027-05-01')], '2027-07-20', 6);
  assert.equal(r.vol.tone, 'red'); assert.equal(r.stab.tone, 'red'); assert.equal(r.verdict, 'keep_cash');
  assert.equal(creditReview({}, [], '2027-01-01', 6).empty, true);
});
