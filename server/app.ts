import express from 'express';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { randomUUID } from 'node:crypto';
import { loadData } from './data.ts';
import { categories, repaymentTrend, scoreBorrower, simulateMissedEmi } from './risk.ts';
import type { Assessment } from './risk.ts';
import { createExplainer, explainQuestion } from './explanations.ts';
import type { Explainer } from './explanations.ts';
import type { Borrower } from './types.ts';

type Analyst = { role: 'analyst'; id: string; name: string; assigned: string[] };
type Account = Analyst | { role: 'borrower'; borrowerId: string };
type Session = { account: Account; expires: number };
type BorrowerRecord = { row: Borrower; assessment: Assessment };

declare global {
  namespace Express {
    // Role and assignment middleware populate these before their downstream handlers run.
    interface Locals {
      account: Account;
      token: string;
      analyst: Analyst;
      record: BorrowerRecord;
    }
  }
}

// These public demo profiles simulate sign-in. The server assigns the role and record scope.
const accounts = new Map<string, Account>([
  ['analyst-one', { role: 'analyst', name: 'Riya Mehta', id: 'Analyst 1', assigned: ['B123', 'B124', 'B125', 'B126', 'B127'] }],
  ['analyst-two', { role: 'analyst', name: 'Jordan Lee', id: 'Analyst 2', assigned: ['B128'] }],
  ['borrower-123', { role: 'borrower', borrowerId: 'B123' }],
  ['borrower-128', { role: 'borrower', borrowerId: 'B128' }]
]);
const sessionDuration = 30 * 60 * 1000;
const explainFromRules = createExplainer();

/** Assemble the Express routes with an injectable explanation provider and optional Angular build directory. */
export function createApp({ explain = createExplainer({
  apiKey: process.env.GEMINI_API_KEY, model: process.env.GEMINI_MODEL || undefined
}), clientPath }: { explain?: Explainer; clientPath?: string } = {}) {
  const app = express();
  const data = loadData();
  // Precompute the assessment once for the snapshot so the queue and detail views use the same score.
  const records = new Map(data.borrowers.map((row) => [row.id, { row, assessment: scoreBorrower(row, data.asOf) }]));
  const sessions = new Map<string, Session>();
  function getProfileRecord(id: string): BorrowerRecord {
    const record = records.get(id);
    if (!record) throw new Error('Demo profile references a missing fixture borrower.');
    return record;
  }
  app.disable('x-powered-by');
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/api', express.json({ limit: '4kb' }));

  // Issue a short-lived token for a server-defined demo profile and prune stale sessions.
  app.post('/api/session', (req, res) => {
    const profile: unknown = req.body?.profile;
    const account = typeof profile === 'string' ? accounts.get(profile) : undefined;
    if (!account) return res.status(400).json({ error: 'Choose a demo profile.' });
    const now = Date.now();
    for (const [token, session] of sessions) {
      if (session.expires <= now) sessions.delete(token);
    }
    if (sessions.size >= 1000) {
      const oldest = sessions.keys().next();
      if (!oldest.done) sessions.delete(oldest.value);
    }
    const token = randomUUID();
    sessions.set(token, { account, expires: now + sessionDuration });
    res.json({
      token,
      role: account.role,
      name: account.role === 'analyst' ? account.name : getProfileRecord(account.borrowerId).row.name,
      profileLabel: account.role === 'analyst' ? account.id : account.borrowerId
    });
  });

  // Resolve the bearer token once and attach its account to the current response context.
  app.use('/api', (req, res, next) => {
    const token = req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    const session = token ? sessions.get(token) : undefined;
    if (!token || !session || session.expires <= Date.now()) {
      if (token) sessions.delete(token);
      return res.status(401).json({ error: 'Start a demo session to continue.' });
    }
    res.locals.account = session.account;
    res.locals.token = token;
    next();
  });

  // Delete the token so it cannot authorize a later request.
  app.delete('/api/session', (_req, res) => {
    sessions.delete(res.locals.token);
    res.sendStatus(204);
  });

  /** Restrict analyst operations by role before a route can inspect borrower records. */
  const analystOnly: RequestHandler = (_req, res, next) => {
    if (res.locals.account.role !== 'analyst') return res.status(403).json({ error: 'Analyst access required.' });
    res.locals.analyst = res.locals.account;
    next();
  };

  /** Resolve the requested borrower only when assigned to the authenticated analyst. */
  const assignedRecord: RequestHandler<{ id: string }> = (req, res, next) => {
    const id = req.params.id;
    const record = records.get(id);
    // Use the same response for unknown and unassigned IDs to avoid disclosing record existence.
    if (!res.locals.analyst.assigned.includes(id) || !record) {
      return res.status(404).json({ error: 'Borrower unavailable.' });
    }
    res.locals.record = record;
    next();
  };

  // Return the assigned queue ordered by severity, then score, with borrower ID as a stable tie-breaker.
  app.get('/api/borrowers', analystOnly, (_req, res) => {
    const borrowers = res.locals.analyst.assigned.map((id) => {
      const { row, assessment } = getProfileRecord(id);
      return { id, name: row.name, nextDue: row.nextDue, category: assessment.category, score: assessment.score };
    });
    borrowers.sort((a, b) => categories.indexOf(b.category) - categories.indexOf(a.category) || b.score - a.score || a.id.localeCompare(b.id));
    res.json({ asOf: data.asOf, borrowers });
  });

  // Return the observed assessment and optionally compose its explanation in the same response.
  app.get('/api/borrowers/:id', analystOnly, assignedRecord, async (req, res) => {
    const { row, assessment } = res.locals.record;
    const { id, name, loanAmount, emi, outstanding, nextDue } = row;
    const detail = { id, name, loanAmount, emi, outstanding, nextDue, ...assessment, repaymentTrend: repaymentTrend(row, data.asOf) };
    // The dashboard displays the assessment while the slower explanation request runs separately.
    if (req.query.includeExplanation === 'false') return res.json(detail);
    res.json({ ...detail, explanation: await explain(assessment) });
  });

  // Load or retry the explanation independently of the assessment.
  app.get('/api/borrowers/:id/explanation', analystOnly, assignedRecord, async (_req, res) => {
    res.json(await explain(res.locals.record.assessment));
  });

  // Return the hypothetical result only when the next scheduled EMI falls in the monitoring window.
  app.get('/api/borrowers/:id/scenarios/missed-emi', analystOnly, assignedRecord, (_req, res) => {
    const { row, assessment } = res.locals.record;
    const scenario = simulateMissedEmi(row, assessment);
    if (!scenario) return res.status(422).json({ error: 'The next EMI is outside the current monitoring window.' });
    res.json(scenario);
  });

  // Validate the prompt and answer against the already-authorized assessment.
  app.post('/api/borrowers/:id/questions', analystOnly, assignedRecord, (req, res) => {
    const question: unknown = req.body?.question;
    if (typeof question !== 'string' || !question.trim() || question.length > 250) {
      return res.status(400).json({ error: 'Enter a question of 1 to 250 characters.' });
    }
    res.json({ answer: explainQuestion(question, req.params.id, res.locals.record.assessment) });
  });

  app.get('/api/me/explanation', async (req, res) => {
    // Resolve ownership from the session. Client-supplied IDs cannot select another borrower.
    const account = res.locals.account;
    if (account.role !== 'borrower') return res.status(403).json({ error: 'Borrower access required.' });
    const { row, assessment } = getProfileRecord(account.borrowerId);
    // The profile can display recorded observations while the separate Gemini request runs.
    const compose = req.query.source === 'rules' ? explainFromRules : explain;
    res.json({ id: row.id, name: row.name, explanation: await compose(assessment) });
  });
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpoint unavailable.' }));
  if (clientPath) app.use(express.static(clientPath));
  // Return a safe JSON error to the client without exposing server details.
  const handleError: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined;
    if (status === 400 || status === 413) return res.status(status).json({ error: 'Invalid request body.' });
    res.status(500).json({ error: 'Unable to complete the request.' });
  };
  app.use(handleError);
  return app;
}
