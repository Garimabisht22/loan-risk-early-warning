import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExplainer, explainQuestion } from './explanations.ts';
import type { Assessment } from './risk.ts';

const assessment: Pick<Assessment, 'evidence' | 'gaps' | 'action'> = {
  evidence: [{ id: 'debits', points: 2, statement: 'Two debits failed.' }],
  gaps: ['Income'], action: 'Call the borrower.'
};
function provider(output: unknown, finishReason = 'STOP') {
  return new Response(JSON.stringify({ candidates: [{ finishReason, content: { parts: [{ text: JSON.stringify(output) }] } }] }));
}

test('Gemini can compose an explanation using server-owned statements only', async () => {
  const explain = createExplainer({ apiKey: 'fake-for-test', request: async (url, options) => {
    assert.match(url, /generativelanguage\.googleapis\.com/);
    assert.equal(options.headers['x-goog-api-key'], 'fake-for-test');
    assert.ok(!options.body.includes('Call the borrower.'));
    const { generationConfig } = JSON.parse(options.body);
    assert.deepEqual(generationConfig.responseJsonSchema.properties.evidenceIds.items.enum, ['debits', 'coverage']);
    return provider({ lead: 'direct', evidenceIds: ['coverage', 'debits'], text: 'Invented details' });
  } });
  const output = await explain(assessment);
  assert.equal(output.source, 'Gemini');
  assert.deepEqual(output.references, ['coverage', 'debits']);
  assert.match(output.summary, /Missing history: Income\. Two debits failed\./);
  assert.ok(!output.summary.includes('Invented'));
});

test('invalid, duplicate, partial and truncated model evidence falls back', async () => {
  const cases: [output: unknown, finishReason?: string][] = [
    [{ lead: 'direct', evidenceIds: ['unknown', 'coverage'] }],
    [{ lead: 'direct', evidenceIds: ['debits', 'debits'] }],
    [{ lead: 'direct', evidenceIds: ['debits'] }],
    [{ lead: 'direct', evidenceIds: ['debits', 'coverage'] }, 'MAX_TOKENS']
  ];
  for (const args of cases) {
    const explain = createExplainer({ apiKey: 'fake-for-test', request: async () => provider(...args) });
    assert.equal((await explain(assessment)).source, 'Rules');
  }
});

test('no key, provider HTTP error, and timeout yield explainable fallback', async () => {
  const settings = [
    {},
    { apiKey: 'fake-for-test', request: async () => new Response(null, { status: 429 }) },
    { apiKey: 'fake-for-test', request: async () => { throw new DOMException('Timed out', 'TimeoutError'); } }
  ];
  for (const config of settings) {
    assert.match((await createExplainer(config)(assessment)).summary, /Two debits failed/);
  }
});

test('question handling stays within selected data and rejects unsupported intents', () => {
  assert.equal(explainQuestion('Why was borrower B123 flagged?', 'B123', assessment), 'Two debits failed.');
  assert.equal(explainQuestion('What data is missing?', 'B123', assessment), 'Missing history: Income.');
  assert.match(explainQuestion('Why was borrower B128 flagged?', 'B123', assessment), /cannot answer/);
  assert.match(explainQuestion('Predict an exact default probability', 'B123', assessment), /cannot answer/);
  assert.equal(explainQuestion('Which factors drove the risk rating here?', 'B123', assessment), 'Two debits failed.');
  assert.equal(explainQuestion('Any autopay issues for b-123?', 'B123', assessment), 'Two debits failed.');
  assert.equal(explainQuestion('How should we follow up?', 'B123', assessment), 'Call the borrower.');
  assert.match(explainQuestion('How did B 128 and B123 compare on risk?', 'B123', assessment), /cannot answer/);
});
