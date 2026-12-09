import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from './app.ts';
import { createExplainer } from './explanations.ts';

test('API scopes analyst assignments and self-service explanations before calling the explainer', async (t) => {
  let calls = 0;
  const fallback = createExplainer();
  const server = createApp({ explain: (assessment) => { calls++; return fallback(assessment); } }).listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, 'listening');

  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port + '/api';
  function request(path: string, { token, method = 'GET', body }: { token?: string; method?: string; body?: unknown } = {}) {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(url + path, { method, headers, body: JSON.stringify(body) });
  }
  async function signIn(profile: string) {
    const response = await request('/session', { method: 'POST', body: { profile } });
    assert.equal(response.status, 200);
    const session = await response.json();
    if (profile === 'analyst-one') {
      assert.equal(session.name, 'Riya Mehta');
      assert.equal(session.profileLabel, 'Analyst 1');
    }
    if (profile === 'borrower-128') assert.equal(session.name, 'Nina Chen');
    assert.equal(typeof session.token, 'string');
    return session.token as string;
  }

  assert.equal((await request('/borrowers')).status, 401);
  const analyst = await signIn('analyst-one');
  const assigned = await request('/borrowers', { token: analyst });
  assert.equal(assigned.headers.get('cache-control'), 'no-store');
  const queue = await assigned.json() as { borrowers: { id: string }[] };
  assert.deepEqual(queue.borrowers.map(({ id }) => id), ['B123', 'B124', 'B125', 'B127', 'B126']);
  assert.equal((await request('/borrowers/B128', { token: analyst })).status, 404);
  assert.equal((await request('/borrowers/B999', { token: analyst })).status, 404);
  assert.equal((await request('/borrowers/B128/scenarios/missed-emi', { token: analyst })).status, 404);
  assert.equal((await request('/borrowers/B128/explanation', { token: analyst })).status, 404);
  const quickReview = await request('/borrowers/B123?includeExplanation=false', { token: analyst });
  assert.equal('explanation' in await quickReview.json(), false);
  assert.equal((await (await request('/borrowers/B126/scenarios/missed-emi', { token: analyst })).json()).category, 'Watchlist');
  assert.equal((await request('/borrowers/B128/questions', { token: analyst, method: 'POST',
    body: { question: 'Why was borrower B128 flagged?' } })).status, 404);
  assert.equal(calls, 0);
  const detail = await request('/borrowers/B123', { token: analyst });
  const alert = await detail.json();
  assert.equal(alert.category, 'Critical');
  assert.match(alert.actionSteps[1], /proactive call/);
  const explanation = await request('/borrowers/B123/explanation', { token: analyst });
  assert.equal((await explanation.json()).fallbackReason, 'not-configured');
  const answer = await request('/borrowers/B123/questions', { token: analyst, method: 'POST',
    body: { question: 'Why was borrower B123 flagged?' } });
  assert.match((await answer.json()).answer, /automatic debit/);
  assert.equal((await request('/borrowers/B123/questions', { token: analyst, method: 'POST',
    body: { question: [] } })).status, 400);

  const borrower = await signIn('borrower-123');
  assert.equal((await request('/borrowers', { token: borrower })).status, 403);
  assert.equal((await request('/borrowers/B123', { token: borrower })).status, 403);
  assert.equal((await request('/borrowers/B123/scenarios/missed-emi', { token: borrower })).status, 403);
  assert.equal((await request('/me/explanation', { token: analyst })).status, 403);
  const callsBeforePreview = calls;
  const preview = await request('/me/explanation?source=rules&id=B128', { token: borrower });
  const profile = await preview.json();
  assert.equal(profile.id, 'B123');
  assert.equal(profile.explanation.source, 'Rules');
  assert.equal(profile.explanation.observations.length, 6);
  assert.equal(calls, callsBeforePreview);
  const own = await request('/me/explanation?id=B128', { token: borrower });
  assert.deepEqual(Object.keys(await own.clone().json()).sort(), ['explanation', 'id', 'name']);
  assert.equal((await own.json()).id, 'B123');
  assert.equal(calls, 3);
  const secondBorrower = await signIn('borrower-128');
  assert.equal((await (await request('/me/explanation?id=B123', { token: secondBorrower })).json()).id, 'B128');
  assert.equal((await request('/session', { token: borrower, method: 'DELETE' })).status, 204);
  assert.equal((await request('/me/explanation', { token: borrower })).status, 401);
});
