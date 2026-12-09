import { CurrencyPipe, DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { afterNextRender, Component, computed, ElementRef, inject, Injector, signal, viewChild, WritableSignal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTableModule } from '@angular/material/table';
import { Category, Detail, Explanation, OwnExplanation, Portfolio, RiskApi, Scenario, Session } from './risk-api.service';
import { TypewriterComponent } from './typewriter.component';

@Component({
  selector: 'app-root',
  imports: [CurrencyPipe, DatePipe, FormsModule, MatButtonModule, MatCardModule, MatFormFieldModule, MatInputModule, MatProgressSpinnerModule, MatTableModule, TypewriterComponent],
  templateUrl: './app.component.html',
})
/**
 * Coordinates the profile picker and both workspaces. Express owns authorization,
 * borrower assessments, and the source of each explanation.
 */
export class AppComponent {
  private readonly api = inject(RiskApi);
  private readonly injector = inject(Injector);
  private readonly detailHeading = viewChild<ElementRef<HTMLElement>>('detailHeading');
  private readonly workspaceHeading = viewChild<ElementRef<HTMLElement>>('workspaceHeading');
  private readonly profileHeading = viewChild<ElementRef<HTMLElement>>('profileHeading');
  // Closing or switching reviews invalidates pending responses from the previous borrower.
  private detailRequest = 0;
  readonly appTitle = 'Loan Default Risk Early Warning System';
  readonly profiles = [
    { key: 'analyst-one', label: 'Analyst 1', name: 'Riya Mehta', description: 'Credit monitoring', initials: 'RM', tone: 'forest' },
    { key: 'analyst-two', label: 'Analyst 2', name: 'Jordan Lee', description: 'Credit monitoring', initials: 'JL', tone: 'teal' },
    { key: 'borrower-123', label: 'Borrower B123', name: 'Asha Rao', description: 'Borrower access', initials: 'AR', tone: 'olive' },
    { key: 'borrower-128', label: 'Borrower B128', name: 'Nina Chen', description: 'Borrower access', initials: 'NC', tone: 'slate' }
  ];
  readonly openingProfile = signal('');
  readonly failedProfile = signal('');
  readonly columns = ['borrower', 'category', 'score', 'due'];
  // The active session and its role-specific response determine which workspace the template can display.
  readonly session = signal<Session | null>(null);
  readonly portfolio = signal<Portfolio | null>(null);
  readonly own = signal<OwnExplanation | null>(null);
  readonly detail = signal<Detail | null>(null);
  readonly selected = signal('');
  readonly busy = signal(false);
  readonly loadingDetail = signal(false);
  readonly asking = signal(false);
  readonly error = signal('');
  readonly detailError = signal('');
  readonly questionError = signal('');
  readonly scenarioError = signal('');
  readonly explanationError = signal('');
  readonly explanation = signal<Explanation | null>(null);
  readonly loadingExplanation = signal(false);
  readonly answer = signal('');
  readonly scenario = signal<Scenario | null>(null);
  readonly simulating = signal(false);
  readonly completedSteps = signal<string[]>([]);
  // Derive the filter and distribution from the authorized queue without modifying the server response.
  readonly filter = signal<Category | null>(null);
  /** Count all assigned borrowers by severity so the distribution stays stable while filtering. */
  readonly distribution = computed(() => {
    const rows = this.portfolio()?.borrowers ?? [];
    const categories: Category[] = ['Critical', 'High Risk', 'Watchlist', 'Low'];
    return categories.map((category) => ({ category, count: rows.filter((row) => row.category === category).length }));
  });
  /** Apply the selected severity to the queue while preserving the server's priority order. */
  readonly visibleRows = computed(() => {
    const rows = this.portfolio()?.borrowers ?? [];
    return this.filter() ? rows.filter((row) => row.category === this.filter()) : rows;
  });
  /** Scale repayment bars against the largest observed delay, with a minimum of one to avoid division by zero. */
  readonly repaymentMax = computed(() => Math.max(1, ...(this.detail()?.repaymentTrend ?? []).map((item) => item.daysPastDue)));
  /** Present scored signals in explanation order once the explanation is ready. */
  readonly orderedEvidence = computed(() => {
    const detail = this.detail();
    if (!detail) return [];
    // Use the explanation order for display while retaining original statements and points.
    const order = this.explanation()?.references;
    if (!order) return detail.evidence;
    return [...detail.evidence].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  });
  /** Pair each authorized observation with a plain-language label and display icon. */
  readonly borrowerObservations = computed(() => {
    const explanation = this.own()?.explanation;
    // Each observation shares its index with an evidence ID that supplies the customer-facing label.
    return explanation?.observations.map((text, index) => {
      const topic = this.observationTopics[explanation.references[index]];
      return { text, label: topic?.label ?? 'Account activity', icon: topic?.icon ?? 'list' };
    }) ?? [];
  });
  private readonly observationTopics: Record<string, { label: string; icon: string }> = {
    repayment: { label: 'Payment timing', icon: 'calendar' },
    debits: { label: 'Automatic payments', icon: 'card' },
    balance: { label: 'Account balance', icon: 'wallet' },
    utilization: { label: 'Credit usage', icon: 'chart' },
    income: { label: 'Money coming in', icon: 'transfer' },
    partial: { label: 'Agreed partial payment', icon: 'receipt' },
    coverage: { label: 'Information available', icon: 'info' }
  };
  question = '';

  /** Open the workspace only after loading the data for the returned session role. */
  async signIn(profile: string) {
    if (this.busy()) return;
    this.openingProfile.set(profile);
    this.failedProfile.set('');
    this.busy.set(true);
    this.error.set('');
    let session: Session | undefined;
    try {
      session = await this.api.signIn(profile);
      if (session.role === 'analyst') this.portfolio.set(await this.api.portfolio(session));
      else this.own.set(await this.api.ownExplanation(session, 'rules'));
      this.session.set(session);
      afterNextRender(() => this.workspaceHeading()?.nativeElement.focus(), { injector: this.injector });
      if (session.role === 'borrower') void this.refreshOwnExplanation();
    } catch (error) {
      // A session may already exist when the follow-up workspace request fails.
      if (session) void this.api.signOut(session).catch(() => {});
      this.failedProfile.set(profile);
      this.showError(error);
    } finally {
      this.busy.set(false);
      this.openingProfile.set('');
    }
  }

  /** Clear private workspace state immediately and revoke the token on the server. */
  signOut() {
    const session = this.session();
    this.session.set(null);
    this.detailRequest++;
    this.portfolio.set(null);
    this.filter.set(null);
    this.own.set(null);
    this.failedProfile.set('');
    this.clearDetail('');
    this.loadingDetail.set(false);
    this.error.set('');
    if (session) void this.api.signOut(session).catch(() => {});
    afterNextRender(() => this.profileHeading()?.nativeElement.focus(), { injector: this.injector });
  }

  /** Open or collapse a review. A newer review supersedes any pending response. */
  async open(id: string) {
    const session = this.session();
    if (!session) return;
    if (this.selected() === id && (this.detail() || this.loadingDetail())) {
      this.closeDetail();
      return;
    }
    const request = ++this.detailRequest;
    this.clearDetail(id);
    this.error.set('');
    this.loadingDetail.set(true);
    try {
      const detail = await this.api.detail(session, id);
      if (request === this.detailRequest) {
        this.detail.set(detail);
        afterNextRender(() => {
          // Move keyboard focus only after Angular has created the heading.
          if (request === this.detailRequest) this.detailHeading()?.nativeElement.focus();
        }, { injector: this.injector });
        void this.loadExplanation();
      }
    } catch (error) {
      if (request === this.detailRequest) this.showError(error, this.detailError);
    } finally {
      if (request === this.detailRequest) this.loadingDetail.set(false);
    }
  }

  /** Refresh the explanation independently so its latency does not block the assessment. */
  async loadExplanation() {
    const session = this.session();
    const detail = this.detail();
    const request = this.detailRequest;
    if (!session || !detail || this.loadingExplanation()) return;
    this.loadingExplanation.set(true);
    this.explanationError.set('');
    try {
      const explanation = await this.api.explanation(session, detail.id);
      if (request === this.detailRequest) this.explanation.set(explanation);
    } catch (error) {
      if (request === this.detailRequest) this.showError(error, this.explanationError);
    } finally {
      if (request === this.detailRequest) this.loadingExplanation.set(false);
    }
  }

  /** Retry the current borrower's explanation and discard any result received after a profile switch. */
  async refreshOwnExplanation() {
    const session = this.session();
    if (session?.role !== 'borrower' || this.loadingExplanation()) return;
    this.loadingExplanation.set(true);
    this.explanationError.set('');
    try {
      const explanation = await this.api.ownExplanation(session);
      if (this.session() === session) this.own.set(explanation);
    } catch (error) {
      if (this.session() === session) this.showError(error, this.explanationError);
    } finally {
      if (this.session() === session) this.loadingExplanation.set(false);
    }
  }

  /** Close the review, invalidate its pending requests, and return focus to its queue row. */
  closeDetail() {
    const id = this.selected();
    this.detailRequest++;
    this.clearDetail('');
    this.loadingDetail.set(false);
    afterNextRender(() => document.getElementById('review-' + id)?.focus(), { injector: this.injector });
  }

  /** Use up to two name parts for the avatar shown in the header or queue. */
  initials(name: string) {
    return name.split(' ').slice(0, 2).map((part) => part[0]).join('');
  }

  /** Update the temporary checklist for this review. Checking a step never sends an outreach request. */
  toggleStep(step: string, checked: boolean) {
    this.completedSteps.update((steps) => checked ? [...steps, step] : steps.filter((item) => item !== step));
  }

  /** Submit a question about the open assessment and ignore an answer from a previous review. */
  async ask() {
    const session = this.session();
    const detail = this.detail();
    const request = this.detailRequest;
    if (!session || !detail || !this.question.trim() || this.asking()) return;
    this.asking.set(true);
    this.answer.set('');
    this.questionError.set('');
    try {
      const { answer } = await this.api.ask(session, detail.id, this.question);
      if (request === this.detailRequest) this.answer.set(answer);
    } catch (error) {
      if (request === this.detailRequest) this.showError(error, this.questionError);
    } finally {
      if (request === this.detailRequest) this.asking.set(false);
    }
  }

  /** Display the missed-EMI preview alongside the original, observed assessment. */
  async simulate() {
    const session = this.session();
    const detail = this.detail();
    const request = this.detailRequest;
    if (!session || !detail?.nextPaymentInWindow || this.simulating()) return;
    this.simulating.set(true);
    this.scenarioError.set('');
    try {
      const scenario = await this.api.simulate(session, detail.id);
      if (request === this.detailRequest) this.scenario.set(scenario);
    } catch (error) {
      if (request === this.detailRequest) this.showError(error, this.scenarioError);
    } finally {
      if (request === this.detailRequest) this.simulating.set(false);
    }
  }

  /** Reset review-specific data before opening another borrower or leaving the workspace. */
  private clearDetail(id: string) {
    // Checkboxes, questions, and simulation results belong to the review being closed.
    this.selected.set(id);
    this.detail.set(null);
    this.explanation.set(null);
    this.loadingExplanation.set(false);
    this.detailError.set('');
    this.explanationError.set('');
    this.questionError.set('');
    this.scenarioError.set('');
    this.answer.set('');
    this.asking.set(false);
    this.scenario.set(null);
    this.simulating.set(false);
    this.completedSteps.set([]);
    this.question = '';
  }

  /** Send request errors to their owning panel and return expired sessions to the profile picker. */
  private showError(error: unknown, target: WritableSignal<string> = this.error) {
    // An expired session affects the whole workspace. Other failures stay next to their retry control.
    if (error instanceof HttpErrorResponse && error.status === 401) {
      this.signOut();
      this.error.set('Your session has ended. Choose a profile to continue.');
      return;
    }
    target.set(error instanceof HttpErrorResponse && typeof error.error?.error === 'string'
      ? error.error.error : 'The request could not be completed. Try again.');
  }
}
