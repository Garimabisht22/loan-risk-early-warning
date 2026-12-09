export interface Transaction {
  date: string;
  kind: 'income' | 'failed_debit' | 'other';
  amount: number;
}

export interface Borrower {
  id: string;
  name: string;
  loanAmount: number;
  emi: number;
  outstanding: number;
  nextDue: string;
  repayments: { due: string; paid: string | null }[];
  balances: { date: string; amount: number }[];
  utilization: { date: string; percent: number }[];
  transactionCoverageStart: string | null;
  transactions: Transaction[];
  partialPlan: { due: string; agreedAmount: number; paidAmount: number } | null;
}

export interface Fixture {
  asOf: string;
  borrowers: Borrower[];
}

export type EvidenceId = 'repayment' | 'balance' | 'debits' | 'utilization' | 'income' | 'partial';

export interface Evidence {
  id: EvidenceId;
  points: number;
  statement: string;
}

export interface Explanation {
  source: 'Gemini' | 'Rules';
  fallbackReason?: 'no-evidence' | 'not-configured' | 'provider-unavailable';
  summary: string;
  introduction?: string;
  observations: string[];
  references: string[];
}
