import { readFileSync } from 'node:fs';
import type { Fixture } from './types.ts';

/** Accept UTC date-only strings and reject impossible dates that JavaScript rolls forward. */
function isDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
const nonnegative = (value: number) => Number.isFinite(value) && value >= 0;

/** Load, validate, and order the synthetic fixture used by the assessment engine. */
export function loadData(): Fixture {
  // Validate the fixed snapshot at startup so invalid fixture data cannot silently affect risk scores.
  const data = JSON.parse(readFileSync(new URL('./borrowers.json', import.meta.url), 'utf8')) as Fixture;
  if (!isDate(data.asOf) || !Array.isArray(data.borrowers)) throw new Error('Invalid fixture metadata');
  const ids = new Set();
  for (const row of data.borrowers) {
    const valid = /^B\d+$/.test(row.id) && !ids.has(row.id) && typeof row.name === 'string'
      && [row.loanAmount, row.outstanding, row.emi].every(nonnegative) && row.emi > 0 && isDate(row.nextDue)
      && (row.transactionCoverageStart === null || isDate(row.transactionCoverageStart))
      && Array.isArray(row.repayments) && row.repayments.every(({ due, paid }) => isDate(due) && (paid === null || isDate(paid)))
      && Array.isArray(row.balances) && row.balances.every(({ date, amount }) => isDate(date) && Number.isFinite(amount))
      && Array.isArray(row.utilization) && row.utilization.every(({ date, percent }) => isDate(date) && nonnegative(percent) && percent <= 100)
      && Array.isArray(row.transactions) && row.transactions.every(({ date, kind, amount }) =>
        isDate(date) && ['income', 'failed_debit', 'other'].includes(kind) && nonnegative(amount))
      && (row.partialPlan === null || (isDate(row.partialPlan.due) && row.partialPlan.agreedAmount > 0
        && nonnegative(row.partialPlan.agreedAmount) && nonnegative(row.partialPlan.paidAmount)));
    if (!valid) throw new Error('Invalid borrower fixture record');
    ids.add(row.id);
    // The scoring engine expects the last entry in each date window to be the most recent.
    row.repayments.sort((a, b) => a.due.localeCompare(b.due));
    for (const field of ['balances', 'utilization'] as const) row[field].sort((a, b) => a.date.localeCompare(b.date));
  }
  return data;
}
