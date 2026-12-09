import { Grouped } from '../analysis';
import { FollowUpDecision, decideFollowUp } from './followUp';
import { validateAnswer } from './validate';
import { Arm, CheckedAnswer, EvidenceDoc, EvidenceItem, ModelAnswer, ProxyResult, TokenTotals, Usage } from './types';

/** mock: estimates; live: the ai-proxy's Claude call; browser: the in-browser model (no request leaves the browser). */
export type ProviderMode = 'mock' | 'live' | 'browser';

export interface ProxyRequest {
  mode: ProviderMode;
  arm: Arm;
  evidence: string;
  previousAnswer?: ModelAnswer;
  followUpEvidence?: string;
}

export type ProxyCall = (req: ProxyRequest) => Promise<ProxyResult>;

export type InvestigationStatus = 'complete' | 'follow_up_failed' | 'failed';

export type FollowUpState = FollowUpDecision | { status: 'failed'; reason: string; items: EvidenceItem[] };

/** One attempted call, successful or not, with whatever usage is known. */
export interface CallRecord {
  phase: 'first' | 'follow_up';
  ok: boolean;
  result?: ProxyResult;
  error?: string;
  /** Provider-reported usage; null when unknown or when no provider request was made. */
  usage: Usage | null;
  /** false: no provider request was made. null: unknown (network failure). */
  providerCalled: boolean | null;
  estimated: boolean;
  latencyMs?: number;
}

export interface Investigation {
  mode: ProviderMode;
  status: InvestigationStatus;
  /** The evidence of the final answer: the first document plus any follow-up items. */
  doc: EvidenceDoc;
  calls: CallRecord[];
  first: CheckedAnswer | null;
  final: CheckedAnswer | null;
  followUp: FollowUpState;
  /** Why the first call failed (status failed). */
  error?: string;
  totals: TokenTotals;
}

/** A failed ai-proxy call, with the usage and provider flag from the proxy's error body. */
export class ProxyCallError extends Error {
  status: number | null;
  usage: Usage | null;
  providerCalled: boolean | null;
  constructor(message: string, status: number | null, usage: Usage | null, providerCalled: boolean | null) {
    super(message);
    this.name = 'ProxyCallError';
    this.status = status;
    this.usage = usage;
    this.providerCalled = providerCalled;
  }
}

/** Every known usage summed, failed calls included. Calls that may have reached the provider with unknown usage are counted apart. */
export function sumTokens(calls: CallRecord[]): TokenTotals {
  const t: TokenTotals = {
    calls: calls.length,
    input: 0,
    output: 0,
    total: 0,
    estimated: false,
    latencyMs: 0,
    fallbackRan: false,
    unresolvedCalls: 0,
    complete: false,
  };
  for (const c of calls) {
    const u = c.usage;
    if (u) {
      t.input += u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      t.output += u.output_tokens;
    } else if (c.providerCalled !== false) {
      t.unresolvedCalls++;
    }
    t.estimated = t.estimated || c.estimated;
    t.latencyMs += c.latencyMs ?? c.result?.latencyMs ?? 0;
    t.fallbackRan = t.fallbackRan || (c.result?.fallbackRan ?? false);
  }
  t.total = t.input + t.output;
  t.complete = calls.length > 0 && calls.every((c) => c.ok) && t.unresolvedCalls === 0;
  return t;
}

/** POST to the local ai-proxy. The browser sends evidence only; the proxy holds the prompt and credential. */
export function proxyCall(url: string, fetchFn: typeof fetch = fetch): ProxyCall {
  return async (req) => {
    let res: Response;
    try {
      res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) });
    } catch {
      throw new ProxyCallError(`ai-proxy unreachable at ${url}`, null, null, null);
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ProxyCallError(
        typeof body?.error === 'string' ? body.error : `ai-proxy answered ${res.status}`,
        res.status,
        body?.usage ?? null,
        typeof body?.providerCalled === 'boolean' ? body.providerCalled : null
      );
    }
    if (!body || typeof body !== 'object' || !body.answer || !Array.isArray(body.answer.findings) || !body.usage) {
      throw new ProxyCallError('ai-proxy answer is malformed: no answer or usage', res.status, null, null);
    }
    return body as ProxyResult;
  };
}

const okRecord = (phase: CallRecord['phase'], r: ProxyResult): CallRecord => ({
  phase,
  ok: true,
  result: r,
  usage: r.usage,
  providerCalled: true,
  estimated: r.estimated,
  latencyMs: r.latencyMs,
});

const failRecord = (phase: CallRecord['phase'], e: unknown): CallRecord => {
  const pe = e instanceof ProxyCallError ? e : null;
  return {
    phase,
    ok: false,
    error: e instanceof Error ? e.message : String(e),
    usage: pe?.usage ?? null,
    providerCalled: pe ? pe.providerCalled : null,
    estimated: false,
  };
};

/** One investigation: a first call, validation, at most one follow-up call, validation again. Proxy failures never throw. */
export async function investigate(doc: EvidenceDoc, grouped: Grouped, mode: ProviderMode, call: ProxyCall): Promise<Investigation> {
  const finish = (
    status: InvestigationStatus,
    calls: CallRecord[],
    first: CheckedAnswer | null,
    final: CheckedAnswer | null,
    followUp: FollowUpState,
    d: EvidenceDoc,
    error?: string
  ): Investigation => {
    const totals = sumTokens(calls);
    totals.complete = status === 'complete' && totals.unresolvedCalls === 0;
    return { mode, status, doc: d, calls, first, final, followUp, totals, ...(error !== undefined ? { error } : {}) };
  };

  let r1: ProxyResult;
  try {
    r1 = await call({ mode, arm: doc.arm, evidence: doc.text });
  } catch (e) {
    const rec = failRecord('first', e);
    return finish('failed', [rec], null, null, { status: 'none' }, doc, rec.error);
  }
  const c1 = okRecord('first', r1);
  const first = validateAnswer(r1.answer, doc);
  const followUp = decideFollowUp(r1.answer, doc, grouped, false);
  if (followUp.status !== 'accepted') {
    return finish('complete', [c1], first, first, followUp, doc);
  }
  let r2: ProxyResult;
  try {
    r2 = await call({ mode, arm: doc.arm, evidence: doc.text, previousAnswer: r1.answer, followUpEvidence: followUp.text });
  } catch (e) {
    const rec = failRecord('follow_up', e);
    return finish('follow_up_failed', [c1, rec], first, first, { status: 'failed', reason: rec.error ?? 'failed', items: followUp.items }, doc);
  }
  const merged: EvidenceDoc = { ...doc, items: [...doc.items, ...followUp.items], text: `${doc.text}\n${followUp.text}` };
  const final = validateAnswer({ ...r2.answer, follow_up: null }, merged);
  return finish('complete', [c1, okRecord('follow_up', r2)], first, final, followUp, merged);
}
