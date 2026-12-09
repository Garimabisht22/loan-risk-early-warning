import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export type Category = 'Low' | 'Watchlist' | 'High Risk' | 'Critical';
export interface Session { token: string; role: 'analyst' | 'borrower'; name: string; profileLabel: string; }
export interface BorrowerRow { id: string; name: string; nextDue: string; category: Category; score: number; }
export interface Portfolio { asOf: string; borrowers: BorrowerRow[]; }
/** Server-provided explanation with evidence references in the chosen display order. */
export interface Explanation {
  source: 'Gemini' | 'Rules';
  fallbackReason?: 'no-evidence' | 'not-configured' | 'provider-unavailable';
  summary: string;
  introduction?: string;
  // Each observation and its reference use the same index.
  observations: string[];
  references: string[];
}
export interface OwnExplanation { id: string; name: string; explanation: Explanation; }
export interface Scenario { observationDate: string; category: Category; score: number; action: string; }
export interface Detail extends BorrowerRow {
  loanAmount: number;
  emi: number;
  outstanding: number;
  action: string;
  actionSteps: string[];
  nextPaymentInWindow: boolean;
  gaps: string[];
  evidence: { id: string; statement: string; points: number }[];
  repaymentTrend: { due: string; daysPastDue: number }[];
}

/** Centralizes typed API calls and the session token used by protected routes. */
@Injectable({ providedIn: 'root' })
export class RiskApi {
  private readonly http = inject(HttpClient);
  /** Attach the server-issued bearer token to a protected request. */
  private headers(session: Session) {
    return { Authorization: 'Bearer ' + session.token };
  }
  /** Exchange a demo profile key for a session token and its server-assigned display identity. */
  signIn(profile: string) {
    return firstValueFrom(this.http.post<Session>('/api/session', { profile }, { timeout: 10000 }));
  }
  /** Ask Express to revoke the current token. */
  signOut(session: Session) {
    return firstValueFrom(this.http.delete<void>('/api/session', { headers: this.headers(session) }));
  }
  /** Load the analyst's assigned queue and the snapshot date shown in the dashboard. */
  portfolio(session: Session) {
    return firstValueFrom(this.http.get<Portfolio>('/api/borrowers', { headers: this.headers(session), timeout: 10000 }));
  }
  /** Load the selected assessment, scoring evidence, and repayment history. */
  detail(session: Session, id: string) {
    // Fetch deterministic assessment data independently of the provider request.
    return firstValueFrom(this.http.get<Detail>('/api/borrowers/' + encodeURIComponent(id), {
      headers: this.headers(session), params: { includeExplanation: 'false' }, timeout: 10000
    }));
  }
  /** Load an assigned borrower's explanation and the source used to compose it. */
  explanation(session: Session, id: string) {
    // The client deadline gives the server time to finish its provider timeout and return fallback evidence.
    return firstValueFrom(this.http.get<Explanation>('/api/borrowers/' + encodeURIComponent(id) + '/explanation', {
      headers: this.headers(session), timeout: 20000
    }));
  }
  /** Load the borrower self-service view using the current session. */
  ownExplanation(session: Session, source?: 'rules') {
    // The API derives borrower identity from the token, so this call takes no borrower ID.
    return firstValueFrom(this.http.get<OwnExplanation>('/api/me/explanation', {
      headers: this.headers(session),
      params: source ? { source } : {},
      timeout: source ? 10000 : 20000
    }));
  }
  /** Request a hypothetical missed-EMI result without updating the underlying loan record. */
  simulate(session: Session, id: string) {
    return firstValueFrom(this.http.get<Scenario>(
      '/api/borrowers/' + encodeURIComponent(id) + '/scenarios/missed-emi', { headers: this.headers(session), timeout: 10000 }
    ));
  }
  /** Submit a question scoped to a borrower assigned to the signed-in analyst. */
  ask(session: Session, id: string, question: string) {
    return firstValueFrom(this.http.post<{ answer: string }>(
      '/api/borrowers/' + encodeURIComponent(id) + '/questions', { question }, { headers: this.headers(session), timeout: 10000 }
    ));
  }
}
