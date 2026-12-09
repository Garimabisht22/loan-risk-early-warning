import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadData } from './data.ts';
import { repaymentTrend, scoreBorrower, simulateMissedEmi } from './risk.ts';

const { asOf, borrowers } = loadData();

test('fixture scoring covers all four categories and the sparse-history override', () => {
  assert.deepEqual(borrowers.map((row) => {
    const { category, score } = scoreBorrower(row, asOf);
    return [category, score];
  }), [['Critical', 13], ['High Risk', 7], ['Watchlist', 2], ['Low', 0], ['Watchlist', 0], ['Critical', 11]]);
  const sparse = scoreBorrower(borrowers[4], asOf);
  assert.equal(sparse.gaps.length, 5);
  assert.match(sparse.action, /manual analyst review/);
  assert.match(sparse.actionSteps[0], /records are missing/);
});

test('a payment posted after the assessment date remains overdue at the snapshot', () => {
  const row = structuredClone(borrowers[3]);
  const installment = row.repayments.at(-1);
  assert.ok(installment);
  installment.paid = '2026-07-02';
  row.nextDue = '2026-07-31';
  const result = scoreBorrower(row, asOf);
  assert.match(result.evidence[0].statement, /20 days past due/);
  assert.equal(result.nextPaymentInWindow, false);
  row.nextDue = '2026-07-30';
  assert.equal(scoreBorrower(row, asOf).nextPaymentInWindow, true);
});

test('category boundaries include scores of exactly 5 and 9', () => {
  const row = structuredClone(borrowers[1]);
  row.transactions = row.transactions.filter(({ kind }) => kind !== 'failed_debit');
  assert.equal(scoreBorrower(row, asOf).score, 5);
  assert.equal(scoreBorrower(row, asOf).category, 'High Risk');
  const balance = row.balances.at(-1);
  const transaction = row.transactions.at(-1);
  assert.ok(balance && transaction);
  balance.amount = 1500;
  transaction.amount = 2100;
  assert.equal(scoreBorrower(row, asOf).score, 9);
  assert.equal(scoreBorrower(row, asOf).category, 'Critical');
});

test('a failed debit at 30 days and future snapshots are excluded from recent evidence', () => {
  const row = structuredClone(borrowers[3]);
  row.transactions.push({ date: '2026-05-31', kind: 'failed_debit', amount: 500 },
    { date: '2026-06-01', kind: 'failed_debit', amount: 500 });
  row.balances.push({ date: '2026-07-01', amount: 0 });
  assert.equal(scoreBorrower(row, asOf).score, 0);
});

test('missed-EMI scenario replaces the repayment signal and preserves the baseline', () => {
  const low = borrowers[3];
  const assessment = scoreBorrower(low, asOf);
  assert.deepEqual(simulateMissedEmi(low, assessment), {
    observationDate: '2026-07-17', score: 3, category: 'Watchlist', action: 'Send a soft reminder before the next EMI.'
  });
  assert.equal(assessment.score, 0);
  assert.deepEqual(assessment.evidence, []);
  const critical = borrowers[0];
  assert.equal(simulateMissedEmi(critical, scoreBorrower(critical, asOf))?.score, 13);
  const outside = { ...low, nextDue: '2026-07-31' };
  assert.equal(simulateMissedEmi(outside, scoreBorrower(outside, asOf)), null);
});

test('repayment history caps open and future-posted payments at the snapshot', () => {
  const row = structuredClone(borrowers[3]);
  const installment = row.repayments.at(-1);
  assert.ok(installment);
  installment.paid = '2026-07-02';
  assert.equal(repaymentTrend(row, asOf).at(-1)?.daysPastDue, 20);
  assert.deepEqual(repaymentTrend(borrowers[4], asOf), []);
});
