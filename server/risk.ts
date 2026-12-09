import type { Borrower, Evidence, Transaction } from './types.ts';

const DAY = 86_400_000;
export const categories = ['Low', 'Watchlist', 'High Risk', 'Critical'] as const;
type Category = (typeof categories)[number];
export type Assessment = ReturnType<typeof scoreBorrower>;
const actionByCategory = {
  Low: 'Continue routine monitoring.',
  Watchlist: 'Send a soft reminder before the next EMI.',
  'High Risk': 'Make a proactive call and discuss a payment plan if appropriate.',
  Critical: 'Prioritize a proactive call and refer for restructuring review.'
};
const stepsByCategory = {
  Low: ['Confirm the next installment date.', 'Keep the account on the routine monitoring schedule.'],
  Watchlist: ['Check the due date and review recent account activity.', 'Prepare a soft reminder using the approved outreach channel.'],
  'High Risk': ['Review the overdue installments and failed debit attempts.', 'Prepare a proactive call to confirm what the borrower can pay.', 'Discuss available payment-plan options if appropriate.'],
  Critical: ['Verify the outstanding payment and the signals behind the alert.', 'Prioritize a proactive call through the approved contact process.', 'Prepare the account for restructuring review if the concern is confirmed.']
};

/**
 * Scores a validated borrower record against a fixed UTC snapshot.
 * Evidence, coverage gaps, and actions are derived here before any model request.
 */
export function scoreBorrower(borrower: Borrower, asOf: string) {
  const daysAgo = (date: string) => (Date.parse(asOf) - Date.parse(date)) / DAY;
  const evidence: Evidence[] = [];
  const gaps: string[] = [];
  // Keep the facts and their point contribution together for tracing and explanation.
  function record(id: Evidence['id'], points: number, statement: string) {
    evidence.push({ id, points, statement });
  }
  // Compare the latest snapshot in each 30-day window only when both windows have data.
  function compare<Field extends 'amount' | 'percent'>(
    series: ({ date: string } & Record<Field, number>)[],
    field: Field,
    evaluate: (previous: number, recent: number) => void
  ) {
    const recent = series.filter((entry) => daysAgo(entry.date) >= 0 && daysAgo(entry.date) < 30).at(-1);
    const previous = series.filter((entry) => daysAgo(entry.date) >= 30 && daysAgo(entry.date) < 60).at(-1);
    if (recent && previous) evaluate(previous[field], recent[field]);
    return Boolean(recent && previous);
  }

  // An installment paid after the snapshot was still overdue at the time of assessment.
  const installments = borrower.repayments.filter(({ due }) => daysAgo(due) > 0 && daysAgo(due) <= 90).slice(-3);
  const delays = installments.map(({ due, paid }) => Math.max(0, daysAgo(due) - (paid && daysAgo(paid) >= 0 ? daysAgo(paid) : 0)));
  const latestDelay = delays.at(-1);
  const previousDelay = delays.at(-2);
  const latestPaid = installments.at(-1)?.paid;
  if (delays.length < 2) gaps.push('Repayment history');
  if (latestDelay !== undefined && latestDelay >= 7 && ((previousDelay !== undefined && latestDelay > previousDelay) || !latestPaid || daysAgo(latestPaid) < 0)) {
    record('repayment', 3, `Latest observed installment reached ${latestDelay} days past due${previousDelay !== undefined ? ` (previous: ${previousDelay} days)` : ''}.`);
  }

  if (!compare(borrower.balances, 'amount', (previous, recent) => {
    if (previous > 0 && recent <= previous * 0.75) {
      record('balance', 2, `Account balance fell from $${previous} to $${recent}.`);
    }
  })) gaps.push('Account balance snapshots');

  if (!compare(borrower.utilization, 'percent', (previous, recent) => {
    if (recent - previous >= 15 && recent >= 75) {
      record('utilization', 2, `Credit utilization rose from ${previous}% to ${recent}%.`);
    }
  })) gaps.push('Credit utilization snapshots');

  // Distinguish an observed absence of transactions from an incomplete transaction feed.
  const coverage = borrower.transactionCoverageStart ? daysAgo(borrower.transactionCoverageStart) : 0;
  const recentTransactions = borrower.transactions.filter(({ date }) => daysAgo(date) >= 0 && daysAgo(date) < 30);
  if (coverage >= 29) {
    const failed = recentTransactions.filter(({ kind }) => kind === 'failed_debit').length;
    if (failed >= 2) record('debits', 2, `${failed} automatic debit attempts failed in the past 30 days.`);
  } else gaps.push('Recent debit history');

  if (coverage >= 59) {
    const income = (items: Transaction[]) => items.reduce((total, entry) => total + (entry.kind === 'income' ? entry.amount : 0), 0);
    const baseline = income(borrower.transactions.filter(({ date }) => daysAgo(date) >= 30 && daysAgo(date) < 60));
    const recent = income(recentTransactions);
    if (baseline > 0 && recent <= baseline * 0.7) {
      record('income', 2, `Recorded income inflows fell from $${baseline} to $${recent} between the two 30-day windows.`);
    }
  } else gaps.push('Comparable income history');

  const plan = borrower.partialPlan;
  if (plan && daysAgo(plan.due) > 0 && daysAgo(plan.due) <= 30 && plan.paidAmount < plan.agreedAmount) {
    record('partial', 2, `Recorded payment of $${plan.paidAmount} was below the agreed partial payment of $${plan.agreedAmount}.`);
  }

  return {
    ...summarize(evidence, gaps),
    nextPaymentInWindow: daysAgo(borrower.nextDue) <= 0 && daysAgo(borrower.nextDue) >= -30
  };
}

/** Convert evidence points and data coverage into a severity and an analyst action. */
function summarize(evidence: Evidence[], gaps: string[]) {
  const score = evidence.reduce((total, item) => total + item.points, 0);
  let category: Category = score >= 9 ? 'Critical' : score >= 5 ? 'High Risk' : score >= 2 ? 'Watchlist' : 'Low';
  const limitedHistory = gaps.length >= 3;
  // A low score with sparse data needs human review before it can be treated as routine.
  if (limitedHistory && category === 'Low') category = 'Watchlist';
  const action = limitedHistory ? 'Request manual analyst review to verify missing history.' : actionByCategory[category];
  const actionSteps = limitedHistory
    ? ['Identify which required records are missing.', 'Verify the repayment and transaction history before relying on the score.']
    : stepsByCategory[category];
  return { category, score, evidence, gaps, action, actionSteps };
}

/** Build the chart series from the last six due installments as observed at the snapshot. */
export function repaymentTrend(borrower: Borrower, asOf: string) {
  const cutoff = Date.parse(asOf);
  return borrower.repayments.filter(({ due }) => Date.parse(due) < cutoff).slice(-6).map(({ due, paid }) => ({
    due,
    daysPastDue: Math.max(0, (Math.min(paid ? Date.parse(paid) : cutoff, cutoff) - Date.parse(due)) / DAY)
  }));
}

/** Preview a scheduled EMI seven days overdue while preserving the original assessment. */
export function simulateMissedEmi(borrower: Borrower, assessment: Assessment) {
  if (!assessment.nextPaymentInWindow) return null;
  // Hold the other signals fixed and replace the repayment contribution to avoid double counting.
  const evidence = assessment.evidence.filter(({ id }) => id !== 'repayment');
  evidence.push({ id: 'repayment', points: 3, statement: 'The next EMI is simulated as unpaid seven days after its due date.' });
  const result = summarize(evidence, assessment.gaps);
  const observationDate = new Date(Date.parse(borrower.nextDue) + 7 * DAY).toISOString().slice(0, 10);
  return { observationDate, score: result.score, category: result.category, action: result.action };
}
