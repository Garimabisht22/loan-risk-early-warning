import { request as httpsRequest } from 'node:https';
import type { Assessment } from './risk.ts';
import type { EvidenceId, Explanation } from './types.ts';

interface GeminiRequestOptions {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
}

type GeminiRequest = (url: string, options: GeminiRequestOptions) => Promise<{
  ok: boolean;
  json: () => unknown;
}>;

interface GeminiEnvelope {
  candidates?: {
    finishReason?: string;
    content?: { parts?: { thought?: boolean; text?: string }[] };
  }[];
}

export type Explainer = (assessment: Pick<Assessment, 'evidence' | 'gaps'>) => Promise<Explanation>;

const introductions = {
  direct: 'The following recorded signals contributed to this alert.',
  follow_up: 'These observations can guide the next conversation.',
  history: 'The alert reflects the available repayment and account history.'
};

/** Answer supported topics from one authorized assessment or return an insufficient-data response. */
export function explainQuestion(question: string, borrowerId: string, assessment: Pick<Assessment, 'evidence' | 'gaps' | 'action'>) {
  // The caller has already authorized this assessment. Topic matching never retrieves additional records.
  const normalized = question.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const unsupported = 'The available data cannot answer that question. Ask about risk signals, missing data, or the recommended action.';
  const mentioned = normalized.match(/\bb\s*\d+\b/g) ?? [];
  if (mentioned.some((id) => id.replace(/\s/g, '') !== borrowerId.toLowerCase())
      || /\b(probability|chance|predict|forecast|guarantee|approve|salary|address)\b/.test(normalized)) return unsupported;
  if (/\b(missing|gaps?|insufficient|coverage|incomplete)\b/.test(normalized)) {
    return assessment.gaps.length ? 'Missing history: ' + assessment.gaps.join(', ') + '.'
      : 'No coverage gaps were detected by the scoring rules.';
  }
  if (/\b(recommend\w*|actions?|next steps?|follow up|outreach|should i do|should we do)\b/.test(normalized)) {
    return assessment.action;
  }
  const topics: [EvidenceId, RegExp][] = [
    ['repayment', /\b(repayment|overdue|late payments?|dpd|past due)\b/],
    ['balance', /\b(balance|balances)\b/],
    ['debits', /\b(debits?|autopay|auto pay|bounces?)\b/],
    ['utilization', /\b(utilization|utilisation|credit usage)\b/],
    ['income', /\b(income|inflows?|cash flow)\b/],
    ['partial', /\b(partial|shortfall)\b/]
  ];
  const matching = topics.filter(([, pattern]) => pattern.test(normalized)).map(([id]) => id);
  if (matching.length) {
    const facts = assessment.evidence.filter(({ id }) => matching.includes(id));
    return facts.length ? facts.map(({ statement }) => statement).join(' ')
      : 'No threshold breach for that signal is recorded in this assessment.' +
        (assessment.gaps.length ? ' Missing history: ' + assessment.gaps.join(', ') + '.' : '');
  }
  if (/\b(flag\w*|risk|alert|critical|watchlist|severity|drivers?|signals?)\b/.test(normalized)) {
    return assessment.evidence.length
      ? assessment.evidence.map(({ statement }) => statement).join(' ')
      : 'No threshold breach was recorded in the available evidence.' +
        (assessment.gaps.length ? ' Missing history: ' + assessment.gaps.join(', ') + '.' : '');
  }
  return unsupported;
}

/** Send an abortable HTTPS request and expose the response fields needed by the explainer. */
const requestGemini: GeminiRequest = (url, { method, headers, body, signal }) => {
  return new Promise((resolve, reject) => {
    // Prefer the IPv4 route verified for the demo environment.
    const request = httpsRequest(url, { method, headers, signal, family: 4 }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        const status = response.statusCode ?? 0;
        resolve({
          ok: status >= 200 && status < 300,
          json: () => JSON.parse(Buffer.concat(chunks).toString('utf8'))
        });
      });
    });
    request.on('error', reject);
    request.end(body);
  });
};

/**
 * Create an explanation function whose provider can be replaced in tests.
 * Validated model choices control presentation. Fallbacks preserve the recorded evidence.
 */
export function createExplainer({
  apiKey, model = 'gemini-3.5-flash', request = requestGemini
}: { apiKey?: string; model?: string; request?: GeminiRequest } = {}): Explainer {
  return async ({ evidence, gaps }) => {
    // Minimize provider input to server-approved statements. The model chooses presentation only.
    const statements = new Map<string, string>(evidence.map(({ id, statement }) => [id, statement]));
    if (gaps.length) statements.set('coverage', 'Missing history: ' + gaps.join(', ') + '.');
    const fallback: Explanation = {
      source: 'Rules',
      fallbackReason: !statements.size ? 'no-evidence' : !apiKey ? 'not-configured' : 'provider-unavailable',
      summary: statements.size ? [...statements.values()].join(' ') : 'No early-warning thresholds were crossed in the available data.',
      observations: [...statements.values()],
      references: [...statements.keys()]
    };
    if (!apiKey || !statements.size) return fallback;

    try {
      const response = await request(
        'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          signal: AbortSignal.timeout(15000),
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: 'Compose a grounded alert explanation by choosing a lead and ordering the supplied evidence IDs by importance. Include every ID exactly once. Use history for coverage-only alerts. Output only the requested JSON.' }] },
            contents: [{ parts: [{ text: JSON.stringify(Object.fromEntries(statements)) }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              responseJsonSchema: {
                type: 'object',
                properties: {
                  lead: { type: 'string', enum: Object.keys(introductions) },
                  evidenceIds: { type: 'array', items: { type: 'string', enum: [...statements.keys()] } }
                },
                required: ['lead', 'evidenceIds']
              }
            }
          })
        }
      );
      if (!response.ok) return fallback;
      const result = await response.json() as GeminiEnvelope;
      const candidate = result.candidates?.[0];
      if (candidate?.finishReason !== 'STOP') return fallback;
      const output = JSON.parse(candidate.content?.parts?.filter((part) => !part.thought).map((part) => part.text).join('') ?? '') as {
        lead?: unknown;
        evidenceIds?: unknown;
      };
      // A schema-valid response can still omit or duplicate evidence. Check the exact ID set before rendering.
      if (typeof output.lead !== 'string' || !Object.hasOwn(introductions, output.lead) || !Array.isArray(output.evidenceIds)
          || output.evidenceIds.length !== statements.size || new Set(output.evidenceIds).size !== statements.size
          || (!evidence.length && output.lead !== 'history')) return fallback;

      const references: string[] = [];
      const observations: string[] = [];
      for (const id of output.evidenceIds as unknown[]) {
        if (typeof id !== 'string') return fallback;
        const observation = statements.get(id);
        if (observation === undefined) return fallback;
        references.push(id);
        observations.push(observation);
      }
      const introduction = introductions[output.lead as keyof typeof introductions];
      return {
        source: 'Gemini',
        summary: [introduction, ...observations].join(' '),
        introduction,
        observations,
        references
      };
    } catch {
      return fallback;
    }
  };
}
