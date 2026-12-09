# Loan Default Risk Early Warning System

Biz2X Senior Software Engineer hiring assessment submission. This local prototype helps credit-monitoring analysts prioritize assigned borrowers for review over a 30-day horizon. It calculates risk categories from synthetic lending records, explains the supporting signals, and suggests follow-up for a human reviewer.

[Run the evaluation demo](DEMO_GUIDE.md)

## Quick start

Use Node.js 22.12 or later in the 22.x line, or Node.js 24.x, with npm. From the extracted project directory:

```sh
npm ci
npm test
npm run build
npm start
```

Open http://127.0.0.1:3000 and select **Riya Mehta (Analyst 1)**. Open **B123 / Asha Rao** to see the Critical assessment. The fixture is dated **June 30, 2026** so the demo produces repeatable results. The basic workflow runs without Gemini credentials. For development, run `npm start` and `npm run dev` in separate terminals, then open http://localhost:4200. Angular forwards API requests to Express in development.

| Setting | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Local Express port. The Angular development proxy targets port 3000. |
| `GEMINI_API_KEY` | Unset | Enables live explanations. Copy `.env.example` to `.env` and supply a key locally. |
| `GEMINI_MODEL` | `gemini-3.5-flash` | Gemini model used for structured responses. |

Restart Express after editing `.env`. A response labeled **Gemini-assisted** confirms the provider supplied a valid response for that request. **Rules-based** indicates the deterministic explanation path in the analyst view. Use the same source ZIP in either mode and keep `.env` outside the submission.

## Architecture and data flow

Angular and Express both use TypeScript. Node runs the server's `.ts` files directly by stripping type annotations. The compiler checks the server separately with `tsconfig.server.json`. This keeps startup simple and gives developers editor feedback in the API, risk engine, and tests.

| Layer | Responsibility |
| --- | --- |
| [Angular client](client/) | Profile picker, severity queue, borrower review, borrower self-service, and a typed HTTP client |
| [Express API](server/app.ts) | Demo sessions, authorization, and role-specific responses |
| [Server data types](server/types.ts) | Borrower records, evidence, and explanation contracts |
| [Fixture loader](server/data.ts) and [risk engine](server/risk.ts) | Validate synthetic data at startup, calculate assessments, and simulate a missed installment |
| [Explanation service](server/explanations.ts) | Compose grounded explanations, fall back on provider failure, and answer supported analyst questions |

Express loads the dated fixture and computes a deterministic assessment per borrower at startup. The API checks the session and record assignment or ownership before serving restricted data. For an explanation, Gemini receives a map of approved evidence statements. It selects an approved lead and orders evidence IDs. Express validates the ID set and renders the original statements. The score, severity, and recommended action come from the risk engine. If the provider is unavailable, exceeds the 15-second timeout, or returns invalid output, Express returns the recorded evidence in rule order. Analyst questions use deterministic topic matching against the authorized assessment and can report insufficient data for unsupported topics.

Local JSON and in-memory sessions keep setup reproducible and require no database. Each restart reloads the fixture and clears existing sessions. Serving the Angular build through Express keeps production-mode demo traffic same-origin. The 16 bundled Material Design Icons work offline. [Icon license](MDI-LICENSE.md)

## Data and scoring

[The synthetic fixture](server/borrowers.json) contains `asOf` and a `borrowers` array. Dates use UTC calendar dates and amounts are USD.

| Fields | Meaning |
| --- | --- |
| `id`, `name` | Borrower identifier and display name |
| `loanAmount`, `emi`, `outstanding`, `nextDue` | Original loan, scheduled installment, remaining loan balance, and next due date |
| `repayments` | Due and paid dates. A null paid date represents an open installment. |
| `balances`, `utilization` | Dated account balance and revolving-credit utilization snapshots |
| `transactions`, `transactionCoverageStart` | Dated income and debit events and the start of complete transaction coverage. A null coverage start means coverage is unknown. |
| `partialPlan` | Optional agreed partial payment, due date, and recorded amount paid |

The recent window includes days 0–29 before the snapshot. The comparison window includes days 30–59. Balance and utilization comparisons use the latest snapshot in each window.

| Signal | Condition | Points |
| --- | --- | ---: |
| Repayment deterioration | Latest eligible installment in the prior 90 days reached at least seven days past due and had a higher delay than the preceding installment or was still open at the snapshot | 3 |
| Account balance decline | At least a 25% decline from a positive prior balance | 2 |
| Failed automatic payments | At least two failed debits in a fully covered recent window | 2 |
| Higher credit utilization | At least a 15 percentage-point increase and recent utilization of at least 75% | 2 |
| Lower recorded income | At least a 30% decrease from positive prior income with both windows covered | 2 |
| Partial payment shortfall | Recorded payment below the agreed amount for a payment due 1–30 days ago | 2 |

Scores map to **Low** (0–1), **Watchlist** (2–4), **High Risk** (5–8), and **Critical** (9–13). Recommended actions progress from routine monitoring to a soft reminder, proactive contact and discussion of a payment plan, or prioritized contact and restructuring review. Unknown inputs contribute zero points and appear as coverage gaps. Three or more gaps trigger manual review and raise a Low result to Watchlist. An absent partial-payment plan contributes zero points.

The repayment chart shows days past due for up to six prior installments. The simulation applies three repayment points if the next scheduled installment in the monitoring window is hypothetically unpaid seven days after its due date. It replaces any existing repayment contribution, keeps all other signals fixed, and leaves the observed assessment intact.

## API and access boundaries

`POST /api/session` accepts a demo profile and issues a 30-minute in-memory bearer token. All other routes require that token in the `Authorization` header.

| Method and path | Access and response |
| --- | --- |
| `POST /api/session` | Demo profile selection. Returns session token, role, and display identity. |
| `DELETE /api/session` | Ends the caller's session. |
| `GET /api/borrowers` | Analyst. Returns the assigned queue sorted by severity and score. |
| `GET /api/borrowers/:id` | Assigned analyst. Returns assessment, evidence, action, explanation, and repayment history. Set `includeExplanation=false` to load the assessment independently. |
| `GET /api/borrowers/:id/explanation` | Assigned analyst. Returns the alert explanation and source without recalculating the score. |
| `POST /api/borrowers/:id/questions` | Assigned analyst. Accepts a `question` string of up to 250 characters and returns a grounded answer. |
| `GET /api/borrowers/:id/scenarios/missed-emi` | Assigned analyst. Returns the hypothetical assessment or HTTP 422 if the due date is outside the monitoring window. |
| `GET /api/me/explanation` | Borrower. Resolves ownership from the session. The profile first requests `source=rules` to display its recorded observations immediately, then requests the assisted explanation in the background. |

A missing or expired session returns HTTP 401, a role mismatch returns 403, and a missing or unassigned borrower returns 404. Authorization occurs before assessment access or a Gemini call. The Gemini request omits names, borrower IDs, raw transactions, and analyst questions. It still contains derived financial evidence. Demo profile selection is public on the local instance and exists to exercise authorization after sign-in.

A production deployment would require verified user identities, per-request tenant and assignment checks, encrypted transport and storage, managed secrets, and access and model audit records. Production use of any model provider would also require review of retention, data minimization, and permitted financial data.

## Verification and limitations

`npm test` type-checks the server and covers score thresholds, missing history, date cutoffs, Gemini response validation and fallback, question matching, missed-EMI behavior, and access isolation. `npm run build` type-checks the server and compiles the production-mode client. Use `npm run typecheck:server` to check a backend edit on its own. The [evaluation demo](DEMO_GUIDE.md) defines reproducible UI and HTTP checks.

| Evaluation scenario | Expected behavior |
| --- | --- |
| Review B123 with all six warning signals | Critical, 13 points, with contributing evidence and a prioritized call and restructuring review |
| Review B127 with sparse data | Watchlist, zero observed points, with explicit coverage gaps and manual verification |
| Assess an installment paid after the snapshot | Treat it as open at the snapshot and calculate overdue days accordingly |
| Ask about B123's failed automatic payments | Return the recorded failed-debit count. A request for a default probability receives an insufficient-data answer. |
| Request B128 with Analyst 1's token | Return 404 before invoking Gemini. Borrower self-service uses the borrower ID from the session. |
| Receive malformed, incomplete, or unavailable Gemini output | Display a labeled rules-based explanation while the deterministic assessment remains available |
| Simulate a missed installment for B126 | Display Watchlist (3) in the hypothetical result while the observed assessment stays Low (0) |

Gemini supplies the framing and evidence order for an alert explanation when a review is opened. The displayed statements and introduction come from server-approved text. This limits narrative flexibility and makes each displayed claim traceable to its evidence. Analyst questions use supported intents and synonyms. Firmly grounding broader question types would require additional validation against the authorized fixture.

The thresholds are illustrative and the score is a prioritization heuristic with no calibrated probability. The dataset contains one loan per borrower and one fixed snapshot. The app performs no outreach or account changes. Checklist state is local to the open review. Historical risk scores and a separate manager role are outside the delivered scope. A live B123 explanation was verified locally using `gemini-3.5-flash-lite`. Live use requires a local key.
