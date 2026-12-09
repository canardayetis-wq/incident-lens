import { AnalysisOptions, Grouped, Point } from '../analysis';
import {
  EvidenceDoc,
  ModelAnswer,
  ProxyResult,
  buildEvidence,
  decideFollowUp,
  ProxyCallError,
  investigate,
  proxyCall,
  sumTokens,
  unsupportedNumbers,
  validateAnswer,
  alignedRatios,
  claimClauses,
  isPeakClause,
  isWindowClause,
  numbersIn,
  renderItem,
  statLabel,
} from './index';

// The recorded incident window, 2026-12-05 11:49:00–11:55:00 UTC, Prometheus step 15 s.
const FROM = Date.UTC(2026, 11, 5, 11, 49, 0);
const TO = Date.UTC(2026, 11, 5, 11, 55, 0);
const STEP = 15000;
const N = (TO - FROM) / STEP + 1; // 25
const ONSET = Date.UTC(2026, 11, 5, 11, 51, 15);
const END = Date.UTC(2026, 11, 5, 11, 53, 0);

const series = (f: (t: number) => number): Point[] =>
  Array.from({ length: N }, (_, i) => FROM + i * STEP).map((t) => ({ t, v: f(t) }));
const steady = (v: number) => series(() => v);
const inFault = (t: number) => t >= ONSET && t <= END;

const opts: AnalysisOptions = {
  endpoint: '',
  errorRatioThreshold: 0.05,
  p95ThresholdMs: 500,
  trafficChangeThreshold: 1,
  minPoints: 4,
  expectedPoints: N,
};

function incident(): Grouped {
  return {
    'POST /api/tasks': {
      req: steady(3),
      err: series((t) => (inFault(t) ? 1 : 0)),
      p95: steady(0.02),
      req_prev: steady(3),
      err_prev: steady(0),
      p95_prev: steady(0.02),
    },
    'GET /api/tasks': {
      req: steady(2),
      err: steady(0),
      p95: steady(0.01),
      req_prev: steady(2),
      err_prev: steady(0),
      p95_prev: steady(0.01),
    },
  };
}

const build = (arm: 'raw' | 'summary' | 'selected', g = incident()) =>
  buildEvidence({ arm, grouped: g, options: opts, from: FROM, to: TO, stepMs: STEP });

const find = (doc: EvidenceDoc, endpoint: string, metric: string, window: string) =>
  doc.items.find((i) => i.endpoint === endpoint && i.metric === metric && i.window === window);

describe('buildEvidence: selected arm', () => {
  const doc = build('selected');

  it('sends the breaching endpoint in full, a detail item for the breach, and controls for the rest', () => {
    const ids = doc.items.map((i) => `${i.id} ${i.endpoint} ${i.metric} ${i.window}`);
    expect(ids).toEqual([
      'E1 GET /api/tasks errorRatio current',
      'E2 GET /api/tasks p95 current',
      'E3 POST /api/tasks traffic current',
      'E4 POST /api/tasks traffic previous',
      'E5 POST /api/tasks errorRatio current',
      'E6 POST /api/tasks errorRatio previous',
      'E7 POST /api/tasks errorRatio detail',
      'E8 POST /api/tasks p95 current',
      'E9 POST /api/tasks p95 previous',
    ]);
    expect(doc.gaps).toEqual([]);
  });

  it('the detail item covers the contiguous range above the threshold, with Σerr/Σreq', () => {
    const d = find(doc, 'POST /api/tasks', 'errorRatio', 'detail')!;
    expect([d.from, d.to]).toEqual([ONSET, END]);
    expect(d.points).toBe(8);
    expect(d.value).toBeCloseTo(1 / 3, 6);
    expect(d.breach).toBe(true);
  });

  it('renders one line per item; previous windows are shifted back by the range; the arm is not named', () => {
    expect(doc.text).toContain(
      'E5 | POST /api/tasks | errorRatio | current 2026-12-05T11:49:00Z..2026-12-05T11:55:00Z | whole-window error ratio 0.107 | n=25/25 | threshold 0.050 BREACH'
    );
    expect(doc.text).toContain(
      'E4 | POST /api/tasks | traffic | previous 2026-12-05T11:43:00Z..2026-12-05T11:49:00Z | mean 3 req/s | n=25/25'
    );
    expect(doc.text).not.toMatch(/selected|summary|raw/);
  });

  it('labels each aggregated error ratio with the range it covers; other statistics keep their labels', () => {
    const line = (id: string) => doc.text.split('\n').find((l) => l.startsWith(`${id} |`))!;
    expect(line('E5')).toContain('| whole-window error ratio 0.107 |');
    expect(line('E6')).toContain('| whole-window error ratio 0.000 |');
    expect(line('E7')).toMatch(/\| interval error ratio 0\.333 \| n=8\/8 \| threshold 0\.050 BREACH$/);
    expect(line('E3')).toContain('| mean ');
    expect(line('E8')).toContain('| max ');
    expect(doc.text).not.toMatch(/\| ratio \d/);
    expect(doc.items.map(statLabel)).not.toContain('ratio');
  });

  it('keeps a single error ratio sample labelled as a sample, never as an aggregate', () => {
    const d = find(doc, 'POST /api/tasks', 'errorRatio', 'detail')!;
    const one = {
      ...d,
      id: 'E40',
      from: d.from,
      to: d.from,
      stat: 'sample' as const,
      value: 1,
      points: 1,
      applicable: 1,
    };
    expect(statLabel(one)).toBe('sample');
    expect(renderItem(one)).toContain('| sample 1.000 |');
  });
});

describe('buildEvidence: summary and raw arms', () => {
  it('summary: every endpoint, three metrics, current and previous', () => {
    expect(build('summary').items).toHaveLength(12);
  });

  it('raw: one ID per series with every sample, previous samples at their real times', () => {
    const doc = build('raw');
    expect(doc.items).toHaveLength(12);
    const prev = doc.items.find((i) => i.endpoint === 'POST /api/tasks' && i.series === 'req_prev')!;
    expect(prev.samples![0][0]).toBe(FROM - (TO - FROM));
    expect(prev.samples).toHaveLength(N);
    expect(doc.text).toContain('series err err/s | n=25/25 | 11:49:00=0');
  });

  it('the selected arm is much smaller than the raw arm', () => {
    expect(build('selected').text.length).toBeLessThan(build('raw').text.length / 2);
  });
});

describe('buildEvidence: gaps are listed without IDs (decision 2)', () => {
  it('a missing metric and a sparse baseline become gaps, not items', () => {
    const g = incident();
    delete g['POST /api/tasks'].p95;
    g['POST /api/tasks'].req_prev = steady(3).slice(-3);
    const doc = build('selected', g);
    expect(find(doc, 'POST /api/tasks', 'p95', 'current')).toBeUndefined();
    expect(doc.items.some((i) => i.window === 'previous')).toBe(false);
    expect(doc.text).toContain('gap | POST /api/tasks | p95 | current | missing (0 samples)');
    expect(doc.text).toContain('gap | POST /api/tasks | baseline | previous | sparse');
    expect(doc.text).not.toMatch(/^E\d+ \| POST \/api\/tasks \| p95/m);
  });

  it('request coverage below 80% of the expected steps makes the endpoint uncitable', () => {
    const g = incident();
    g['GET /api/tasks'].req = steady(2).slice(-4);
    const doc = build('selected', g);
    expect(doc.items.filter((i) => i.endpoint === 'GET /api/tasks')).toEqual([]);
    expect(doc.text).toContain(
      'gap | GET /api/tasks | errorRatio | current | partial (request series covers 4 of 25 query steps)'
    );
  });
});

const finding = (o: Partial<ModelAnswer['findings'][0]> = {}): ModelAnswer['findings'][0] => ({
  endpoint: 'POST /api/tasks',
  metric: 'errorRatio',
  from: '2026-12-05T11:51:15Z',
  to: '2026-12-05T11:53:00Z',
  claim: 'POST /api/tasks failed 33.3% of requests between 11:51:15 and 11:53:00 (threshold 5%).',
  evidence_ids: ['E7'],
  ...o,
});

describe('validateAnswer', () => {
  const doc = build('selected');
  const check = (f: ModelAnswer['findings'][0], verdict: ModelAnswer['verdict'] = 'incident') =>
    validateAnswer({ verdict, findings: [f], follow_up: null }, doc);

  it('accepts a finding backed by the cited evidence', () => {
    const r = check(finding());
    expect(r.findings[0].status).toBe('accepted');
    expect(r.findings[0].unsupportedNumbers).toEqual([]);
    expect(r.verdictState).toBe('incident');
  });

  it.each([
    [{ evidence_ids: [] }, 'no evidence cited'],
    [{ evidence_ids: ['E7', 'E42'] }, 'cites E42, which was not sent'],
    [{ endpoint: 'DELETE /api/tasks/:id' }, 'unknown endpoint DELETE /api/tasks/:id'],
    [{ metric: 'cpu' }, 'unknown metric cpu'],
    [{ evidence_ids: ['E1'] }, 'cites E1 (GET /api/tasks errorRatio), not POST /api/tasks errorRatio'],
    [{ from: 'soon' }, 'invalid time range'],
    [{ from: '2026-12-05T11:53:00Z', to: '2026-12-05T11:51:00Z' }, 'invalid time range'],
    [{ from: '2026-12-05T11:40:00Z' }, 'time range outside the cited evidence'],
  ])('rejects %j: %s', (o, reason) => {
    const r = check(finding(o));
    expect(r.findings[0]).toMatchObject({ status: 'rejected', reason });
  });

  it('an incident verdict with no accepted finding is an unsupported verdict', () => {
    expect(check(finding({ evidence_ids: ['E99'] })).verdictState).toBe('unsupported_verdict');
    expect(check(finding({ evidence_ids: ['E99'] }), 'insufficient_evidence').verdictState).toBe(
      'insufficient_evidence'
    );
  });

  it('rejects a finding whose claim has a number no cited value supports', () => {
    const r = check(finding({ claim: 'Half of the requests (50%) failed, up from 0.' }));
    expect(r.findings[0]).toMatchObject({
      status: 'rejected',
      reason: 'unsupported number(s): 50%',
      unsupportedNumbers: ['50%'],
    });
    expect(r.unsupportedNumbers).toBe(1);
    expect(r.verdictState).toBe('unsupported_verdict');
  });

  it('ignores times, IDs, p95 and status codes when checking numbers', () => {
    expect(unsupportedNumbers('E7 at 11:51:15Z, HTTP 500, 5xx, p95, 2026-12-05T11:51:15Z', [])).toEqual([]);
  });
});

describe('decideFollowUp', () => {
  const doc = build('selected');
  const ask = (o: Partial<NonNullable<ModelAnswer['follow_up']>> = {}): ModelAnswer => ({
    verdict: 'insufficient_evidence',
    findings: [],
    follow_up: {
      endpoint: 'POST /api/tasks',
      metric: 'errorRatio',
      from: '2026-12-05T11:51:00Z',
      to: '2026-12-05T11:53:30Z',
      reason: 'onset',
      ...o,
    },
  });

  it('accepts one request for held samples and continues the IDs', () => {
    const d = decideFollowUp(ask(), doc, incident(), false);
    expect(d.status).toBe('accepted');
    if (d.status === 'accepted') {
      expect(d.items.map((i) => i.id)).toEqual([
        'E10',
        'E11',
        'E12',
        'E13',
        'E14',
        'E15',
        'E16',
        'E17',
        'E18',
        'E19',
        'E20',
      ]);
      expect(d.items[1]).toMatchObject({ from: ONSET, value: 1 / 3, breach: true, stat: 'sample' });
      expect(d.text).toMatch(/^follow-up evidence:\nE10 \| POST \/api\/tasks \| errorRatio \| detail/);
    }
  });

  it.each([
    [ask(), true, 'a follow-up was already made'],
    [ask({ endpoint: 'GET /nope' }), false, 'unknown endpoint GET /nope'],
    [ask({ metric: 'cpu' }), false, 'unknown metric cpu'],
    [ask({ from: '2026-12-05T11:30:00Z' }), false, 'range outside the current window'],
    [ask({ to: 'later' }), false, 'invalid time range'],
  ])('refuses %#: %s', (a, made, reason) => {
    expect(decideFollowUp(a, doc, incident(), made)).toEqual({ status: 'refused', reason });
  });

  it('refuses samples that were already sent (raw arm)', () => {
    expect(decideFollowUp(ask(), build('raw'), incident(), false)).toEqual({
      status: 'refused',
      reason: 'those samples were already sent',
    });
  });

  it('returns none without a request', () => {
    expect(decideFollowUp({ ...ask(), follow_up: null }, doc, incident(), false)).toEqual({ status: 'none' });
  });
});

describe('tokens and the investigation loop', () => {
  const result = (answer: ModelAnswer, input: number, output: number, estimated = false): ProxyResult => ({
    answer,
    usage: { input_tokens: input, output_tokens: output, cache_creation_input_tokens: 10, cache_read_input_tokens: 5 },
    estimated,
    provider: estimated ? 'mock' : 'anthropic',
    model: 'claude-opus-5-5',
    latencyMs: 100,
    fallbackRan: false,
  });

  const rec = (r: ProxyResult) => ({
    phase: 'first' as const,
    ok: true,
    result: r,
    usage: r.usage,
    providerCalled: true,
    estimated: r.estimated,
    latencyMs: r.latencyMs,
  });

  it('sums provider usage over all calls, cache tokens as input', () => {
    const t = sumTokens([
      rec(result({ verdict: 'no_incident', findings: [], follow_up: null }, 100, 20)),
      rec(result({ verdict: 'no_incident', findings: [], follow_up: null }, 200, 30, true)),
    ]);
    expect(t).toEqual({
      calls: 2,
      input: 330,
      output: 50,
      total: 380,
      estimated: true,
      latencyMs: 200,
      fallbackRan: false,
      unresolvedCalls: 0,
      complete: true,
    });
  });

  it('makes at most one follow-up call and validates the final answer against the merged evidence', async () => {
    const doc = build('selected');
    const first: ModelAnswer = {
      verdict: 'insufficient_evidence',
      findings: [],
      follow_up: {
        endpoint: 'POST /api/tasks',
        metric: 'errorRatio',
        from: '2026-12-05T11:51:00Z',
        to: '2026-12-05T11:53:30Z',
        reason: 'onset',
      },
    };
    const second: ModelAnswer = {
      verdict: 'incident',
      findings: [
        finding({
          from: '2026-12-05T11:51:15Z',
          to: '2026-12-05T11:51:15Z',
          claim: 'First failing sample: ratio 0.333.',
          evidence_ids: ['E11'],
        }),
      ],
      follow_up: first.follow_up, // a second request is ignored
    };
    const call = jest
      .fn()
      .mockResolvedValueOnce(result(first, 1000, 100))
      .mockResolvedValueOnce(result(second, 1500, 150));
    const inv = await investigate(doc, incident(), 'live', call);
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1][0]).toMatchObject({ mode: 'live', arm: 'selected', previousAnswer: first });
    expect(call.mock.calls[1][0].followUpEvidence).toContain('E11 | POST /api/tasks | errorRatio | detail');
    expect(inv.final!.findings[0].status).toBe('accepted');
    expect(inv.final!.verdictState).toBe('incident');
    expect(inv.totals).toMatchObject({ calls: 2, input: 2530, output: 250 });
  });
});

// review S3-F1: every claim is bound to citations of its own endpoint, metric and time.
describe('regression S3-F1: validation binds claims to matching, connected evidence', () => {
  const t = (hms: string) => Date.parse(`2026-12-05T${hms}Z`);
  const item = (
    id: string,
    endpoint: string,
    metric: 'traffic' | 'errorRatio' | 'p95',
    window: 'current' | 'previous' | 'detail',
    a: string,
    b: string,
    value: number,
    extra: object = {}
  ) => ({
    id,
    endpoint,
    metric,
    window,
    from: t(a),
    to: t(b),
    stat: window === 'detail' && a === b ? ('sample' as const) : ('ratio' as const),
    value,
    unit: metric === 'errorRatio' ? ('ratio' as const) : metric === 'p95' ? ('ms' as const) : ('req/s' as const),
    points: 4,
    applicable: 4,
    ...extra,
  });
  const mkDoc = (items: Array<ReturnType<typeof item>>): EvidenceDoc => ({
    arm: 'selected',
    from: FROM,
    to: TO,
    stepMs: STEP,
    thresholds: { errorRatio: 0.05, p95Ms: 500, trafficChange: 1 },
    endpoints: ['POST /api/tasks', 'GET /health'],
    items: items as EvidenceDoc['items'],
    gaps: [],
    text: '',
  });
  const f = (o: Partial<ModelAnswer['findings'][0]>): ModelAnswer['findings'][0] => ({
    endpoint: 'POST /api/tasks',
    metric: 'errorRatio',
    from: '2026-12-05T11:52:00Z',
    to: '2026-12-05T11:53:00Z',
    claim: 'Failures.',
    evidence_ids: [],
    ...o,
  });
  const run = (doc: EvidenceDoc, fi: ModelAnswer['findings'][0]) =>
    validateAnswer({ verdict: 'incident', findings: [fi], follow_up: null }, doc).findings[0];
  // Since S3-F4 a whole-window aggregate backs only a claim about the whole window.
  const WHOLE = { from: '2026-12-05T11:49:00Z', to: '2026-12-05T11:55:00Z' };

  it('rejects review case: an early POST 2% item plus a disjoint GET /health 99% item', () => {
    const doc = mkDoc([
      item('E1', 'POST /api/tasks', 'errorRatio', 'current', '11:49:00', '11:50:00', 0.02),
      item('E2', 'GET /health', 'errorRatio', 'current', '11:51:00', '11:54:00', 0.99),
    ]);
    const r = run(doc, f({ claim: 'POST failed 99% of requests.', evidence_ids: ['E1', 'E2'] }));
    expect(r).toMatchObject({
      status: 'rejected',
      reason: 'cites E2 (GET /health errorRatio), not POST /api/tasks errorRatio',
    });
  });

  it('rejects a cited item of another metric of the same endpoint', () => {
    const doc = mkDoc([
      item('E1', 'POST /api/tasks', 'errorRatio', 'current', '11:51:00', '11:54:00', 0.3),
      item('E2', 'POST /api/tasks', 'p95', 'current', '11:51:00', '11:54:00', 800),
    ]);
    expect(run(doc, f({ evidence_ids: ['E1', 'E2'], claim: 'x' })).reason).toBe(
      'cites E2 (POST /api/tasks p95), not POST /api/tasks errorRatio'
    );
  });

  it('rejects a range that bridges the gap between two disjoint detail ranges', () => {
    const doc = mkDoc([
      item('E1', 'POST /api/tasks', 'errorRatio', 'detail', '11:50:00', '11:50:45', 0.3),
      item('E2', 'POST /api/tasks', 'errorRatio', 'detail', '11:53:00', '11:53:45', 0.3),
    ]);
    const r = run(
      doc,
      f({ from: '2026-12-05T11:50:00Z', to: '2026-12-05T11:53:45Z', evidence_ids: ['E1', 'E2'], claim: 'x' })
    );
    expect(r.status).toBe('rejected');
    expect(r.reason).toMatch(/disjoint/);
    // each range alone is fine
    expect(
      run(doc, f({ from: '2026-12-05T11:50:00Z', to: '2026-12-05T11:50:45Z', evidence_ids: ['E1', 'E2'], claim: 'x' }))
        .status
    ).toBe('accepted');
  });

  it('joins consecutive follow-up sample items into one stretch', () => {
    const doc = mkDoc(
      ['11:51:15', '11:51:30', '11:51:45', '11:52:00'].map((s, i) =>
        item(`E${i + 1}`, 'POST /api/tasks', 'errorRatio', 'detail', s, s, 0.3)
      )
    );
    const r = run(
      doc,
      f({
        from: '2026-12-05T11:51:15Z',
        to: '2026-12-05T11:52:00Z',
        evidence_ids: ['E1', 'E2', 'E3', 'E4'],
        claim: 'x',
      })
    );
    expect(r.status).toBe('accepted');
    expect(r.support.map((i) => i.id)).toEqual(['E1', 'E2', 'E3', 'E4']);
  });

  it('a previous (baseline) item alone cannot support a finding', () => {
    const doc = mkDoc([item('E1', 'POST /api/tasks', 'errorRatio', 'previous', '11:52:00', '11:53:00', 0.3)]);
    expect(run(doc, f({ evidence_ids: ['E1'], claim: 'x' })).status).toBe('rejected');
  });

  it('accepts numbers from a baseline comparison and exposes support and baseline', () => {
    const doc = mkDoc([
      item('E1', 'POST /api/tasks', 'errorRatio', 'current', '11:49:00', '11:55:00', 0.346),
      item('E2', 'POST /api/tasks', 'errorRatio', 'previous', '11:43:00', '11:49:00', 0),
    ]);
    const r = run(
      doc,
      f({ ...WHOLE, evidence_ids: ['E1', 'E2'], claim: 'Error ratio is 34.6%, up from 0.0% (+34.6 pp).' })
    );
    expect(r.status).toBe('accepted');
    expect(r.support.map((i) => i.id)).toEqual(['E1']);
    expect(r.baseline.map((i) => i.id)).toEqual(['E2']);
  });

  it('an unsupported number rejects the finding', () => {
    const doc = mkDoc([item('E1', 'POST /api/tasks', 'errorRatio', 'current', '11:49:00', '11:55:00', 0.346)]);
    expect(run(doc, f({ ...WHOLE, evidence_ids: ['E1'], claim: '99% failed.' }))).toMatchObject({
      status: 'rejected',
      reason: 'unsupported number(s): 99%',
    });
  });

  it('raw items support only samples inside the range; their mean only for the whole window (S3-F4)', () => {
    const samples: Array<[number, number]> = [
      [t('11:49:00'), 7],
      [t('11:52:00'), 3],
      [t('11:55:00'), 9],
    ];
    const doc = mkDoc([
      item('E1', 'POST /api/tasks', 'traffic', 'current', '11:49:00', '11:55:00', 19 / 3, { samples, series: 'req' }),
    ]);
    const ok = run(doc, f({ metric: 'traffic', evidence_ids: ['E1'], claim: 'Traffic was 3 req/s.' }));
    expect(ok.status).toBe('accepted');
    expect(run(doc, f({ metric: 'traffic', evidence_ids: ['E1'], claim: 'Traffic was 9 req/s.' })).reason).toBe(
      'unsupported number(s): 9'
    );
    expect(run(doc, f({ metric: 'traffic', evidence_ids: ['E1'], claim: 'Traffic averaged 6.33 req/s.' })).reason).toBe(
      'unsupported number(s): 6.33'
    );
    expect(
      run(doc, f({ ...WHOLE, metric: 'traffic', evidence_ids: ['E1'], claim: 'Traffic averaged 6.33 req/s.' })).status
    ).toBe('accepted');
  });
});

// review S3-F4: an aggregate describes only its own range as a whole. A claim about a shorter interval
// needs timestamped samples or an aggregate computed for that interval.
describe('regression S3-F4: a whole-window aggregate cannot back a claim about a shorter interval', () => {
  const t = (hms: string) => Date.parse(`2026-12-05T${hms}Z`);
  const agg = (
    id: string,
    window: 'current' | 'detail',
    a: string,
    b: string,
    value: number,
    extra: object = {}
  ): EvidenceDoc['items'][0] => ({
    id,
    endpoint: 'POST /api/tasks',
    metric: 'errorRatio',
    window,
    from: t(a),
    to: t(b),
    stat: a === b ? 'sample' : 'ratio',
    value,
    unit: 'ratio',
    points: a === b ? 1 : (t(b) - t(a)) / STEP + 1,
    applicable: a === b ? 1 : (t(b) - t(a)) / STEP + 1,
    threshold: 0.05,
    breach: value >= 0.05,
    ...extra,
  });
  const mkDoc = (items: EvidenceDoc['items']): EvidenceDoc => ({
    arm: 'selected',
    from: FROM,
    to: TO,
    stepMs: STEP,
    thresholds: { errorRatio: 0.05, p95Ms: 500, trafficChange: 1 },
    endpoints: ['POST /api/tasks'],
    items,
    gaps: [],
    text: '',
  });
  const claim = (from: string, to: string, text: string, ids: string[]): ModelAnswer['findings'][0] => ({
    endpoint: 'POST /api/tasks',
    metric: 'errorRatio',
    from: `2026-12-05T${from}Z`,
    to: `2026-12-05T${to}Z`,
    claim: text,
    evidence_ids: ids,
  });
  const run = (doc: EvidenceDoc, c: ModelAnswer['findings'][0]) =>
    validateAnswer({ verdict: 'incident', findings: [c], follow_up: null }, doc);
  // The whole 11:49–11:55 window: 2% of requests failed.
  const WINDOW = agg('E1', 'current', '11:49:00', '11:55:00', 0.02);

  it('review case: rejects a 15-second claim backed only by the full-window 2% aggregate', () => {
    const r = run(
      mkDoc([WINDOW]),
      claim('11:52:00', '11:52:15', 'Between 11:52:00 and 11:52:15, 2% of requests failed.', ['E1'])
    );
    expect(r.findings[0].status).toBe('rejected');
    expect(r.findings[0].reason).toMatch(/^no cited evidence describes this interval/);
    expect(r.findings[0].support).toEqual([]);
    expect(r.accepted).toBe(0);
    expect(r.verdictState).toBe('unsupported_verdict');
  });

  it.each([
    ['at the window start', '11:49:00', '11:49:15'],
    ['at the window end', '11:54:45', '11:55:00'],
    ['for one minute', '11:51:00', '11:52:00'],
    ['for five minutes', '11:49:00', '11:54:00'],
  ])('also rejects a shorter claim %s', (_label, from, to) => {
    expect(run(mkDoc([WINDOW]), claim(from, to, '2% of requests failed.', ['E1'])).findings[0].status).toBe('rejected');
  });

  it('preserves a claim about the full window backed by the full-window aggregate', () => {
    const r = run(mkDoc([WINDOW]), claim('11:49:00', '11:55:00', '2% of requests failed over the window.', ['E1']));
    expect(r.findings[0]).toMatchObject({ status: 'accepted', unsupportedNumbers: [] });
    expect(r.findings[0].support.map((i) => i.id)).toEqual(['E1']);
    // one step of tolerance at the edges
    expect(run(mkDoc([WINDOW]), claim('11:49:15', '11:54:45', '2% failed.', ['E1'])).findings[0].status).toBe(
      'accepted'
    );
  });

  it('accepts the 15-second claim when timestamped samples inside it are cited', () => {
    const samples: Array<[number, number]> = [
      [t('11:51:45'), 0],
      [t('11:52:00'), 0.4],
      [t('11:52:15'), 0.4],
      [t('11:52:30'), 0],
    ];
    const raw = mkDoc([agg('E1', 'current', '11:49:00', '11:55:00', 0.02, { stat: 'sample', samples, series: 'err' })]);
    const ok = run(raw, claim('11:52:00', '11:52:15', 'Between 11:52:00 and 11:52:15 the series was at 0.4.', ['E1']));
    expect(ok.findings[0]).toMatchObject({ status: 'accepted', unsupportedNumbers: [] });
    // The series mean describes the whole window, not these 15 seconds.
    expect(run(raw, claim('11:52:00', '11:52:15', '2% of requests failed.', ['E1'])).findings[0].reason).toBe(
      'unsupported number(s): 2%'
    );
  });

  it('accepts the 15-second claim with follow-up sample items; the window aggregate is context, not support', () => {
    const doc = mkDoc([
      WINDOW,
      agg('E2', 'detail', '11:52:00', '11:52:00', 0.4),
      agg('E3', 'detail', '11:52:15', '11:52:15', 0.4),
    ]);
    const ok = run(
      doc,
      claim('11:52:00', '11:52:15', '40% of requests failed from 11:52:00 to 11:52:15.', ['E1', 'E2', 'E3'])
    );
    expect(ok.findings[0].status).toBe('accepted');
    expect(ok.findings[0].support.map((i) => i.id)).toEqual(['E2', 'E3']);
    // The window's 2% cannot be quoted for the 15 seconds, even when the samples are cited too.
    const bad = run(
      doc,
      claim('11:52:00', '11:52:15', '2% of requests failed from 11:52:00 to 11:52:15.', ['E1', 'E2', 'E3'])
    );
    expect(bad.findings[0]).toMatchObject({ status: 'rejected', unsupportedNumbers: ['2%'] });
  });

  it('accepts the 15-second claim with a detail aggregate computed for that interval', () => {
    const doc = mkDoc([WINDOW, agg('E2', 'detail', '11:52:00', '11:52:15', 0.4)]);
    const ok = run(doc, claim('11:52:00', '11:52:15', '40% of requests failed (threshold 5%).', ['E2']));
    expect(ok.findings[0]).toMatchObject({ status: 'accepted', unsupportedNumbers: [] });
    // A detail aggregate is itself an aggregate: it does not back a claim about part of its own range.
    const longer = mkDoc([agg('E2', 'detail', '11:51:00', '11:53:00', 0.4)]);
    expect(run(longer, claim('11:52:00', '11:52:15', '40% failed.', ['E2'])).findings[0].status).toBe('rejected');
  });

  it('a full-window claim may quote the window aggregate and a peak from cited samples inside it', () => {
    const doc = mkDoc([
      WINDOW,
      agg('E2', 'detail', '11:52:00', '11:52:00', 0.4),
      agg('E3', 'detail', '11:52:15', '11:52:15', 0.3),
    ]);
    const r = run(doc, claim('11:49:00', '11:55:00', '2% over the window, peaking at 40%.', ['E1', 'E2', 'E3']));
    expect(r.findings[0]).toMatchObject({ status: 'accepted', unsupportedNumbers: [] });
    // An interval ratio is not a peak (pilot follow-up).
    const agg15 = mkDoc([WINDOW, agg('E2', 'detail', '11:52:00', '11:52:15', 0.4)]);
    expect(
      run(agg15, claim('11:49:00', '11:55:00', '2% over the window, peaking at 40%.', ['E1', 'E2'])).findings[0]
    ).toMatchObject({
      status: 'rejected',
      unsupportedNumbers: ['40%'],
    });
  });

  it('the mock provider (detail range, citing window and detail items) still yields an accepted finding', () => {
    const doc = build('selected');
    const d = find(doc, 'POST /api/tasks', 'errorRatio', 'detail')!;
    const w = find(doc, 'POST /api/tasks', 'errorRatio', 'current')!;
    const r = validateAnswer(
      {
        verdict: 'incident',
        findings: [
          {
            endpoint: 'POST /api/tasks',
            metric: 'errorRatio',
            from: new Date(d.from).toISOString(),
            to: new Date(d.to).toISOString(),
            claim: 'errorRatio breached its threshold on POST /api/tasks: ratio 0.333.',
            evidence_ids: [w.id, d.id],
          },
        ],
        follow_up: null,
      },
      doc
    );
    expect(r.findings[0].status).toBe('accepted');
    expect(r.findings[0].support.map((i) => i.id)).toEqual([d.id]);
  });
});

// First live pilot (6 Dec): numbers are checked per clause. A whole-window value must be attributed to
// the whole window, "peak" needs peak evidence, and a raw error series may be divided by its own request series.
describe('regression pilot: whole-window attribution and peak wording (selected evidence)', () => {
  const t = (hms: string) => Date.parse(`2026-12-05T${hms}Z`);
  const it_ = (
    id: string,
    metric: 'errorRatio' | 'p95',
    window: 'current' | 'previous' | 'detail',
    a: string,
    b: string,
    value: number,
    stat: 'ratio' | 'max' | 'sample'
  ): EvidenceDoc['items'][0] => ({
    id,
    endpoint: 'POST /api/tasks',
    metric,
    window,
    from: t(a),
    to: t(b),
    stat,
    value,
    unit: metric === 'p95' ? 'ms' : 'ratio',
    points: a === b ? 1 : (t(b) - t(a)) / STEP + 1,
    applicable: a === b ? 1 : (t(b) - t(a)) / STEP + 1,
    ...(window !== 'previous'
      ? { threshold: metric === 'p95' ? 500 : 0.05, breach: value >= (metric === 'p95' ? 500 : 0.05) }
      : {}),
  });
  // The pilot's selected evidence, moved to the test window: E9 window 0.319, E10 previous 0, E11 detail 0.723.
  const W = it_('E9', 'errorRatio', 'current', '11:49:00', '11:55:00', 0.319, 'ratio');
  const P = it_('E10', 'errorRatio', 'previous', '11:43:00', '11:49:00', 0, 'ratio');
  const D = it_('E11', 'errorRatio', 'detail', '11:51:15', '11:53:45', 0.723, 'ratio');
  const S = ['11:51:15', '11:51:30', '11:51:45', '11:52:00'].map((h, k) =>
    it_(`E${20 + k}`, 'errorRatio', 'detail', h, h, [0.5, 1, 1, 0.6][k], 'sample')
  );
  const PW = it_('E12', 'p95', 'current', '11:49:00', '11:55:00', 975, 'max');
  const doc: EvidenceDoc = {
    arm: 'selected',
    from: FROM,
    to: TO,
    stepMs: STEP,
    thresholds: { errorRatio: 0.05, p95Ms: 500, trafficChange: 1 },
    endpoints: ['POST /api/tasks'],
    items: [W, P, D, ...S, PW],
    gaps: [],
    text: '',
  };
  const f = (from: string, to: string, claim: string, ids: string[], metric = 'errorRatio') =>
    validateAnswer(
      {
        verdict: 'incident',
        findings: [
          {
            endpoint: 'POST /api/tasks',
            metric,
            from: `2026-12-05T${from}Z`,
            to: `2026-12-05T${to}Z`,
            claim,
            evidence_ids: ids,
          },
        ],
        follow_up: null,
      },
      doc
    ).findings[0];
  const DR = ['11:51:15', '11:53:45'] as const;

  it('pilot selected answer: the window value is accepted as attributed, but "peaking at" an interval ratio is rejected', () => {
    const r = f(
      ...DR,
      'Error ratio breached the 0.050 threshold: 31.9% over the current window, peaking at 72.3% between 11:51:15 and 11:53:45.',
      ['E9', 'E11']
    );
    expect(r).toMatchObject({
      status: 'rejected',
      reason: 'unsupported number(s): 72.3%',
      unsupportedNumbers: ['72.3%'],
    });
  });

  it.each([
    ['named whole window', '31.9% over the current window, and 72.3% between 11:51:15 and 11:53:45.'],
    ['window average', 'The window average was 31.9%; from 11:51:15 to 11:53:45 it was 72.3%.'],
    ['window start and end times', '31.9% from 11:49:00 to 11:55:00, 72.3% from 11:51:15 to 11:53:45.'],
    ['overall', 'Overall 31.9% of requests failed, 72.3% during the breach.'],
  ])('accepts a whole-window value attributed to the window (%s)', (_l, claim) => {
    expect(f(...DR, claim, ['E9', 'E11'])).toMatchObject({ status: 'accepted', unsupportedNumbers: [] });
  });

  it.each([
    [
      'the window value claimed for the shorter interval',
      '31.9% of requests failed between 11:51:15 and 11:53:45.',
      '31.9%',
    ],
    ['the interval value attributed to the whole window', '72.3% of requests failed over the whole window.', '72.3%'],
    ['a window value that does not exist', '40% over the window, 72.3% in the breach.', '40%'],
  ])('rejects %s', (_l, claim, bad) => {
    expect(f(...DR, claim, ['E9', 'E11'])).toMatchObject({ status: 'rejected', unsupportedNumbers: [bad] });
  });

  it('keeps rejecting a short claim backed only by the window aggregate, even when attributed (review S3-F4)', () => {
    expect(f('11:52:00', '11:52:15', '31.9% over the window.', ['E9']).reason).toMatch(
      /^no cited evidence describes this interval/
    );
  });

  it('a peak needs peak evidence: the largest cited sample in the range', () => {
    expect(f(...DR, 'Errors peaked at 100% (1.000).', ['E11', 'E20', 'E21', 'E22', 'E23'])).toMatchObject({
      status: 'accepted',
    });
    expect(f(...DR, 'The highest ratio was 60%.', ['E11', 'E20', 'E21', 'E22', 'E23'])).toMatchObject({
      status: 'rejected',
      unsupportedNumbers: ['60%'],
    });
    // Without peak wording the same sample may be quoted.
    expect(f(...DR, 'At 11:52:00 the ratio was 60%.', ['E11', 'E20', 'E21', 'E22', 'E23'])).toMatchObject({
      status: 'accepted',
    });
  });

  describe('review recheck: explicit times decide the range; a threshold is never a peak', () => {
    const ALL = ['E9', 'E11', 'E20', 'E21', 'E22', 'E23'];
    it('rejects the window value with "on average" and an explicit shorter range', () => {
      expect(f(...DR, 'Error ratio was 31.9% on average during 11:51:15–11:53:45.', ['E9', 'E11'])).toMatchObject({
        status: 'rejected',
        unsupportedNumbers: ['31.9%'],
      });
      // Explicit times also override window words in the same clause.
      expect(
        f(...DR, 'Overall 31.9% of requests failed between 11:51:15 and 11:53:45.', ['E9', 'E11']).unsupportedNumbers
      ).toEqual(['31.9%']);
      // "On average" alone does not name the window, so the claim is about the finding's shorter range.
      expect(f(...DR, 'Error ratio was 31.9% on average.', ['E9', 'E11']).unsupportedNumbers).toEqual(['31.9%']);
    });

    it('rejects a configured threshold given as the observed peak', () => {
      for (const ids of [['E9', 'E11'], ALL]) {
        expect(f(...DR, 'Error ratio peaked at the 5% threshold during 11:51:15–11:53:45.', ids)).toMatchObject({
          status: 'rejected',
          unsupportedNumbers: ['5%'],
        });
      }
      expect(f(...DR, 'The 0.05 threshold was the maximum.', ALL).unsupportedNumbers).toEqual(['0.05']);
      // The baseline is not an observed peak of the interval either.
      expect(f(...DR, 'Errors peaked at 0%.', ALL).unsupportedNumbers).toEqual(['0%']);
    });

    it.each([
      ['a full-window value attributed by words', '31.9% on average over the whole window.', ['E9', 'E11']],
      [
        'a full-window value attributed by times',
        'Error ratio was 31.9% on average from 11:49:00 to 11:55:00.',
        ['E9', 'E11'],
      ],
      [
        'the interval ratio for the short interval',
        'Error ratio was 72.3% on average during 11:51:15–11:53:45.',
        ['E9', 'E11'],
      ],
      ['a peak backed by the measured maximum', 'Error ratio peaked at 100% during 11:51:15–11:53:45.', ALL],
      ['a peak with the threshold as comparison', 'Errors peaked at 100% against the 5% threshold.', ALL],
      ['a peak written before its word', 'The 100% peak came at 11:51:30.', ALL],
    ])('keeps accepting %s', (_l, claim, ids) => {
      expect(f(...DR, claim, ids)).toMatchObject({ status: 'accepted', unsupportedNumbers: [] });
    });
  });

  describe('review S4-F1: signs and units are kept when matching numbers', () => {
    it.each([
      ['a negative percentage', 'Error ratio was -72.3% during 11:51:15–11:53:45.', '-72.3%'],
      ['a negative percentage with a Unicode minus', 'Error ratio was −72.3% during 11:51:15–11:53:45.', '−72.3%'],
      ['the ratio written as a percentage', 'Error ratio was 0.723% during 11:51:15–11:53:45.', '0.723%'],
      ['the percentage written as a plain number', 'Error ratio was 72.3 during 11:51:15–11:53:45.', '72.3'],
    ])('rejects %s', (_l, claim, bad) => {
      expect(f(...DR, claim, ['E9', 'E11'])).toMatchObject({ status: 'rejected', unsupportedNumbers: [bad] });
    });

    it.each([
      ['the ratio as a percentage', 'Error ratio was 72.3% during 11:51:15–11:53:45.'],
      ['the ratio as a plain ratio', 'Error ratio was 0.723 during 11:51:15–11:53:45.'],
      ['the percentage in words', 'Error ratio was 72.3 percent during 11:51:15–11:53:45.'],
      ['a rise in percentage points', 'Over the window the ratio rose by 31.9 pp from 0%.'],
      ['a rise with an explicit plus', 'Over the window the ratio changed by +31.9 pp.'],
    ])('accepts %s', (_l, claim) => {
      expect(f(...DR, claim, ['E9', 'E10', 'E11'])).toMatchObject({ status: 'accepted', unsupportedNumbers: [] });
    });

    it('a minus needs a signed decrease; a fall may be written without a sign', () => {
      const p95Doc: EvidenceDoc = {
        ...doc,
        items: [PW, it_('E13', 'p95', 'previous', '11:43:00', '11:49:00', 1300, 'max')],
      };
      const g = (claim: string) =>
        validateAnswer(
          {
            verdict: 'incident',
            findings: [
              {
                endpoint: 'POST /api/tasks',
                metric: 'p95',
                from: '2026-12-05T11:49:00Z',
                to: '2026-12-05T11:55:00Z',
                claim,
                evidence_ids: ['E12', 'E13'],
              },
            ],
            follow_up: null,
          },
          p95Doc
        ).findings[0];
      expect(g('Over the window p95 changed by -25% from 1300 ms.').status).toBe('accepted');
      expect(g('Over the window p95 fell by 25% from 1300 ms.').status).toBe('accepted');
      expect(g('Over the window p95 changed by +25% from 1300 ms.').unsupportedNumbers).toEqual(['+25%']);
      expect(g('Over the window p95 was -975 ms.').unsupportedNumbers).toEqual(['-975']);
    });

    it('a dash between numbers is a range, not a sign; times and IDs are not numbers', () => {
      expect(
        numbersIn('between 0.5-1 err/s at 11:51:15 (E9-E11, HTTP 500)').map((n) => [n.text, n.value, n.pct])
      ).toEqual([
        ['0.5', 0.5, false],
        ['1', 1, false],
      ]);
      expect(numbersIn('-72.3% and 0.723% and 31.9 pp').map((n) => [n.value, n.pct, n.signed])).toEqual([
        [-72.3, true, true],
        [0.723, true, false],
        [31.9, true, false],
      ]);
    });
  });

  describe('review S4-F2: each number is checked against the range written next to it', () => {
    it.each([
      [
        'the interval value for a range outside the evidence',
        'Error ratio was 72.3% from 11:49:30 to 11:50:00.',
        '72.3%',
      ],
      [
        'the window value attributed to the short interval inside a sentence that names the window',
        'Error ratio was 31.9% during 11:51:15–11:53:45 within the window 11:49:00–11:55:00.',
        '31.9%',
      ],
      [
        'the interval value attributed to the window inside a sentence that names the interval',
        'Error ratio was 72.3% over 11:49:00–11:55:00, peaking during 11:51:15–11:53:45.',
        '72.3%',
      ],
      ['a value at a single time without a sample there', 'At 11:52:00 the error ratio was 72.3%.', '72.3%'],
    ])('rejects %s', (_l, claim, bad) => {
      expect(f(...DR, claim, ['E9', 'E11'])).toMatchObject({ status: 'rejected', unsupportedNumbers: [bad] });
    });

    it('rejects a number whose range cannot be resolved (equally near two ranges, joined to neither)', () => {
      expect(f(...DR, 'Ratio 11:49:00–11:55:00 72.3% 11:51:15–11:53:45.', ['E9', 'E11'])).toMatchObject({
        status: 'rejected',
      });
    });

    it.each([
      ['the short interval', 'Error ratio was 72.3% from 11:51:15 to 11:53:45.'],
      ['the window, by times', 'Error ratio was 31.9% from 11:49:00 to 11:55:00.'],
      ['the window, by words', 'Error ratio was 31.9% over the current window.'],
      ['both, in one sentence', 'Error ratio was 72.3% during 11:51:15–11:53:45 within the window 11:49:00–11:55:00.'],
      [
        'a full-window comparison',
        'Error ratio was 31.9% over 11:49:00–11:55:00 versus 72.3% during 11:51:15–11:53:45.',
      ],
      ['a single sample at its time', 'At 11:52:00 the error ratio was 60%.'],
    ])('accepts a value attributed to %s', (_l, claim) => {
      expect(f(...DR, claim, ['E9', 'E11', 'E20', 'E21', 'E22', 'E23'])).toMatchObject({
        status: 'accepted',
        unsupportedNumbers: [],
      });
    });

    it('keeps peak validation strict for an explicit range', () => {
      const ids = ['E9', 'E11', 'E20', 'E21', 'E22', 'E23'];
      expect(f(...DR, 'Error ratio peaked at 72.3% during 11:51:15–11:53:45.', ids).unsupportedNumbers).toEqual([
        '72.3%',
      ]);
      expect(f(...DR, 'Error ratio peaked at 100% during 11:51:15–11:53:45.', ids).status).toBe('accepted');
      // The maximum lies at 11:51:30–11:51:45, outside the written range.
      expect(f(...DR, 'Error ratio peaked at 100% from 11:52:15 to 11:53:00.', ids).unsupportedNumbers).toEqual([
        '100%',
      ]);
    });
  });

  describe('review S4-F3: a peak for a written range uses only samples inside its bounds', () => {
    const ids = ['E9', 'E11', 'E20', 'E21', 'E22', 'E23'];
    // Single-sample items: 11:51:15 50%, 11:51:30 100%, 11:51:45 100%, 11:52:00 60%.
    it.each([
      ['the maximum one step after the range', 'Error ratio peaked at 100% from 11:51:00 to 11:51:15.'],
      ['the maximum one step before the range', 'Error ratio peaked at 100% from 11:52:00 to 11:52:30.'],
      ['the maximum one step after a single instant', 'Error ratio peaked at 100% at 11:51:15.'],
    ])('rejects %s', (_l, claim) => {
      expect(f(...DR, claim, ids)).toMatchObject({ status: 'rejected', unsupportedNumbers: ['100%'] });
    });
    it.each([
      ['the measured peak inside the range', 'Error ratio peaked at 50% from 11:51:00 to 11:51:15.'],
      ['the measured peak inside the range', 'Error ratio peaked at 60% from 11:52:00 to 11:52:30.'],
      ['the measured peak at a single instant', 'Error ratio peaked at 50% at 11:51:15.'],
      ['a peak on the range start, inclusive', 'Error ratio peaked at 100% from 11:51:45 to 11:52:00.'],
      ['a peak on the range end, inclusive', 'Error ratio peaked at 100% from 11:51:15 to 11:51:30.'],
    ])('accepts %s', (_l, claim) => {
      expect(f(...DR, claim, ids)).toMatchObject({ status: 'accepted', unsupportedNumbers: [] });
    });
    it('uses the same bounds for a value that is not a peak', () => {
      expect(f(...DR, 'Error ratio was 100% from 11:51:00 to 11:51:15.', ids)).toMatchObject({
        status: 'rejected',
        unsupportedNumbers: ['100%'],
      });
      expect(f(...DR, 'Error ratio was 50% from 11:51:00 to 11:51:15.', ids)).toMatchObject({ status: 'accepted' });
      // An aggregate keeps its one-step tolerance: E11 (11:51:15–11:53:45) still names 11:51:30–11:53:45.
      expect(f(...DR, 'Error ratio was 72.3% from 11:51:30 to 11:53:45.', ids)).toMatchObject({ status: 'accepted' });
    });
    it('keeps the one-step tolerance for a max aggregate whose range is the written range', () => {
      // E12 is the p95 maximum over 11:49:00–11:55:00; a range one step shorter still names that aggregate.
      expect(
        f('11:49:00', '11:55:00', 'p95 peaked at 975 ms from 11:49:15 to 11:55:00.', ['E12'], 'p95')
      ).toMatchObject({
        status: 'accepted',
        unsupportedNumbers: [],
      });
    });
  });

  it('a p95 max item is peak evidence for the window', () => {
    expect(f('11:49:00', '11:55:00', 'p95 peaked at 975 ms over the window.', ['E12'], 'p95')).toMatchObject({
      status: 'accepted',
    });
    expect(f('11:49:00', '11:55:00', 'p95 peaked at 900 ms.', ['E12'], 'p95')).toMatchObject({
      status: 'rejected',
      unsupportedNumbers: ['900'],
    });
  });

  it('splits clauses only at punctuation and conjunctions, not inside numbers or times', () => {
    expect(claimClauses('31.9% over the window, peaking at 72.3% between 11:51:15 and 11:53:45.')).toEqual([
      '31.9% over the window',
      'peaking at 72.3% between 11:51:15 and 11:53:45',
    ]);
    expect(claimClauses('they held at 2 err/s while traffic was 2 req/s')).toEqual([
      'they held at 2 err/s',
      'while traffic was 2 req/s',
    ]);
    expect(isWindowClause('in the previous window', doc)).toBe(false);
    expect(isWindowClause('from 11:49:00 to 11:55:00', doc)).toBe(true);
    expect(isPeakClause('peaking at 72.3%')).toBe(true);
  });
});

describe("regression pilot: raw error series divided by the same endpoint's request series", () => {
  const t = (hms: string) => Date.parse(`2026-12-05T${hms}Z`);
  const times = ['11:51:00', '11:51:15', '11:51:30', '11:51:45', '11:52:00', '11:52:15'];
  const raw = (
    id: string,
    endpoint: string,
    metric: 'traffic' | 'errorRatio',
    window: 'current' | 'previous',
    values: number[]
  ): EvidenceDoc['items'][0] => {
    const shift = window === 'previous' ? 6 * 60_000 : 0;
    const samples: Array<[number, number]> = times.map((h, k) => [t(h) - shift, values[k]]);
    return {
      id,
      endpoint,
      metric,
      window,
      from: window === 'previous' ? FROM - 6 * 60_000 : FROM,
      to: window === 'previous' ? FROM : TO,
      stat: 'sample',
      value: values.reduce((a, b) => a + b, 0) / values.length,
      unit: metric === 'traffic' ? 'req/s' : 'err/s',
      points: values.length,
      applicable: values.length,
      series:
        window === 'previous' ? (metric === 'traffic' ? 'req_prev' : 'err_prev') : metric === 'traffic' ? 'req' : 'err',
      samples,
    };
  };
  // err/s and req/s at the same timestamps: ratios 0, 0.25, 0.8, 1, 0.5, 0.
  const ERR = raw('E21', 'POST /api/tasks', 'errorRatio', 'current', [0, 0.5, 2, 2, 1, 0]);
  const REQ = raw('E19', 'POST /api/tasks', 'traffic', 'current', [2, 2, 2.5, 2, 2, 2]);
  const ERRP = raw('E22', 'POST /api/tasks', 'errorRatio', 'previous', [0, 0, 0, 0, 0, 0]);
  const REQP = raw('E20', 'POST /api/tasks', 'traffic', 'previous', [2, 2, 2, 2, 2, 2]);
  const OTHER = raw('E1', 'GET /api/tasks', 'traffic', 'current', [2, 2, 2, 2, 2, 2]);
  const P95 = {
    ...raw('E23', 'POST /api/tasks', 'traffic', 'current', [20, 20, 20, 20, 20, 20]),
    metric: 'p95' as const,
    unit: 'ms' as const,
    series: 'p95',
  };
  const AGG = { ...REQ, id: 'E30', samples: undefined, series: undefined, stat: 'mean' as const };
  const doc: EvidenceDoc = {
    arm: 'raw',
    from: FROM,
    to: TO,
    stepMs: STEP,
    thresholds: { errorRatio: 0.05, p95Ms: 500, trafficChange: 1 },
    endpoints: ['POST /api/tasks', 'GET /api/tasks'],
    items: [ERR, REQ, ERRP, REQP, OTHER, P95, AGG],
    gaps: [],
    text: '',
  };
  const f = (claim: string, ids: string[], metric = 'errorRatio', from = '11:51:15', to = '11:52:00') =>
    validateAnswer(
      {
        verdict: 'incident',
        findings: [
          {
            endpoint: 'POST /api/tasks',
            metric,
            from: `2026-12-05T${from}Z`,
            to: `2026-12-05T${to}Z`,
            claim,
            evidence_ids: ids,
          },
        ],
        follow_up: null,
      },
      doc
    ).findings[0];

  it('pilot raw answer shape: error and request samples, a threshold from the header and a zero baseline are accepted', () => {
    const r = f(
      'Errors began at 11:51:15 at 0.5 err/s. From 11:51:30 to 11:51:45 they held at 2 err/s while traffic was 2 req/s, so nearly every request failed, far above the 0.05 threshold. The previous window had 0 errors.',
      ['E21', 'E19', 'E22']
    );
    expect(r).toMatchObject({ status: 'accepted', unsupportedNumbers: [] });
    expect(r.support.map((i) => i.id)).toEqual(['E21']);
    expect(r.denominator.map((i) => i.id)).toEqual(['E19']);
    expect(r.baseline.map((i) => i.id)).toEqual(['E22']);
  });

  it('accepts ratios computed at timestamps present in both series, and their peak', () => {
    expect(f('At 11:51:45 the error ratio was 100%, and 25% at 11:51:15.', ['E21', 'E19'])).toMatchObject({
      status: 'accepted',
    });
    expect(f('The error ratio peaked at 100%.', ['E21', 'E19'])).toMatchObject({ status: 'accepted' });
    expect(f('At 11:51:30 the error ratio was 80% (2 of 2.5 req/s).', ['E21', 'E19'])).toMatchObject({
      status: 'accepted',
    });
  });

  it('accepts the whole-window ratio Σerr/Σreq only in a whole-window clause', () => {
    const total = alignedRatios(ERR, REQ, null, STEP).total!;
    const pct = (total * 100).toFixed(1);
    // Over 11:51:30–11:51:45 (exact bounds) the ratio is 4 / 4.5, not the window's 5.5 / 12.5.
    expect(pct).toBe('44.0');
    expect(f(`Over the window, ${pct}% of requests failed.`, ['E21', 'E19'])).toMatchObject({ status: 'accepted' });
    expect(
      f(
        `${pct}% of requests failed between 11:51:30 and 11:51:45.`,
        ['E21', 'E19'],
        'errorRatio',
        '11:51:30',
        '11:51:45'
      )
    ).toMatchObject({
      status: 'rejected',
      unsupportedNumbers: [`${pct}%`],
    });
  });

  it('review S4-F3: a peak for a written range uses only aligned pairs inside its bounds', () => {
    // Aligned ratios: 11:51:15 25%, 11:51:30 80%, 11:51:45 100%, 11:52:00 50%.
    const peak = (claim: string) => f(claim, ['E21', 'E19']);
    expect(peak('The error ratio peaked at 100% during 11:51:15–11:51:30.')).toMatchObject({
      status: 'rejected',
      unsupportedNumbers: ['100%'],
    });
    expect(peak('The error ratio peaked at 80% during 11:51:15–11:51:30.')).toMatchObject({ status: 'accepted' });
    expect(peak('The error ratio peaked at 100% during 11:52:00–11:52:15.')).toMatchObject({
      status: 'rejected',
      unsupportedNumbers: ['100%'],
    });
    expect(peak('The error ratio peaked at 50% during 11:52:00–11:52:15.')).toMatchObject({ status: 'accepted' });
    expect(peak('The error ratio peaked at 100% during 11:51:30–11:51:45.')).toMatchObject({ status: 'accepted' });
    // Raw err/s samples follow the same bounds: 2 err/s first appears at 11:51:30.
    expect(peak('Errors peaked at 2 err/s during 11:51:00–11:51:15.')).toMatchObject({
      status: 'rejected',
      unsupportedNumbers: ['2'],
    });
    expect(peak('Errors peaked at 0.5 err/s during 11:51:00–11:51:15.')).toMatchObject({ status: 'accepted' });
  });

  it('exact bounds for any value with a written range, not only peaks', () => {
    // Aligned ratios: 11:51:15 25%, 11:51:30 80%, 11:51:45 100%, 11:52:00 50%; err/s 0.5, 2, 2, 1; req/s 2, 2.5, 2, 2.
    const was = (claim: string) => f(claim, ['E21', 'E19']);
    expect(was('The error ratio was 100% during 11:51:15–11:51:30.')).toMatchObject({
      status: 'rejected',
      unsupportedNumbers: ['100%'],
    });
    expect(was('The error ratio was 80% during 11:51:15–11:51:30.')).toMatchObject({ status: 'accepted' });
    expect(was('The error ratio was 100% at 11:51:30.')).toMatchObject({
      status: 'rejected',
      unsupportedNumbers: ['100%'],
    });
    expect(was('The error ratio was 100% at 11:51:45.')).toMatchObject({ status: 'accepted' });
    expect(was('Traffic was 2.5 req/s during 11:51:45–11:52:00.')).toMatchObject({
      status: 'rejected',
      unsupportedNumbers: ['2.5'],
    });
    expect(was('Traffic was 2.5 req/s during 11:51:30–11:51:45.')).toMatchObject({ status: 'accepted' });
    // Σerr/Σreq over 11:51:30–11:51:45 is 4 / 4.5 = 88.9%; the old one-step widening gave 5.5 / 8.5 = 64.7%.
    expect(was('88.9% of requests failed during 11:51:30–11:51:45.')).toMatchObject({ status: 'accepted' });
    expect(was('64.7% of requests failed during 11:51:30–11:51:45.')).toMatchObject({
      status: 'rejected',
      unsupportedNumbers: ['64.7%'],
    });
  });

  it('rejects unsupported arithmetic: a ratio from misaligned samples or no sample at all', () => {
    // 0.5 err/s at 11:51:15 over 2.5 req/s at 11:51:30 is 20%: the timestamps differ.
    expect(f('At 11:51:15 the error ratio was 20%.', ['E21', 'E19'])).toMatchObject({
      status: 'rejected',
      unsupportedNumbers: ['20%'],
    });
    expect(f('The error ratio was 40%.', ['E21', 'E19'])).toMatchObject({
      status: 'rejected',
      unsupportedNumbers: ['40%'],
    });
    expect(f('The error ratio peaked at 80%.', ['E21', 'E19'])).toMatchObject({
      status: 'rejected',
      unsupportedNumbers: ['80%'],
    });
    // Without the request series no ratio can be quoted.
    expect(f('At 11:51:45 the error ratio was 100%.', ['E21'])).toMatchObject({
      status: 'rejected',
      unsupportedNumbers: ['100%'],
    });
  });

  it.each([
    [
      "another endpoint's request series",
      ['E21', 'E1'],
      'errorRatio',
      'cites E1 (GET /api/tasks traffic), not POST /api/tasks errorRatio',
    ],
    [
      'a request series without the error series',
      ['E19'],
      'errorRatio',
      'cites E19 (POST /api/tasks traffic), not POST /api/tasks errorRatio',
    ],
    [
      'a previous request series with only the current error series',
      ['E21', 'E20'],
      'errorRatio',
      'cites E20 (POST /api/tasks traffic), not POST /api/tasks errorRatio',
    ],
    [
      'a request aggregate without samples (summary arm)',
      ['E21', 'E30'],
      'errorRatio',
      'cites E30 (POST /api/tasks traffic), not POST /api/tasks errorRatio',
    ],
    [
      'a request series for a p95 finding',
      ['E23', 'E19'],
      'p95',
      'cites E19 (POST /api/tasks traffic), not POST /api/tasks p95',
    ],
  ])('keeps rejecting unrelated metrics: %s', (_l, ids, metric, reason) => {
    expect(f('x', ids, metric)).toMatchObject({ status: 'rejected', reason });
  });

  it('a request series as denominator never supports the range on its own', () => {
    expect(f('2 req/s.', ['E21', 'E19'], 'errorRatio', '11:53:00', '11:54:00')).toMatchObject({
      status: 'rejected',
      reason: expect.stringMatching(/^no cited evidence describes this interval/),
    });
  });
});

// review S3-F2: failed calls keep the first answer and every known usage; unknown usage is flagged.
describe('regression S3-F2: failed calls', () => {
  const doc = build('selected');
  const first: ModelAnswer = {
    verdict: 'insufficient_evidence',
    findings: [],
    follow_up: {
      endpoint: 'POST /api/tasks',
      metric: 'errorRatio',
      from: '2026-12-05T11:51:00Z',
      to: '2026-12-05T11:53:30Z',
      reason: 'onset',
    },
  };
  const ok = (a: ModelAnswer, input: number, output: number): ProxyResult => ({
    answer: a,
    usage: { input_tokens: input, output_tokens: output },
    estimated: false,
    provider: 'anthropic',
    model: 'm',
    latencyMs: 10,
    fallbackRan: false,
  });
  const fail = (status: number, usage: ProxyCallError['usage'], providerCalled: boolean | null, msg = 'boom') =>
    new ProxyCallError(msg, status, usage, providerCalled);

  it('review case: a 502 refusal on the follow-up keeps the first answer and counts both usages', async () => {
    const call = jest
      .fn()
      .mockResolvedValueOnce(ok(first, 100, 20))
      .mockRejectedValueOnce(fail(502, { input_tokens: 80, output_tokens: 11 }, true, 'refusal'));
    const inv = await investigate(doc, incident(), 'live', call);
    expect(inv.status).toBe('follow_up_failed');
    expect(inv.final).toBe(inv.first);
    expect(inv.final?.verdict).toBe('insufficient_evidence');
    expect(inv.followUp).toMatchObject({ status: 'failed', reason: 'refusal' });
    expect(inv.totals).toMatchObject({
      input: 180,
      output: 31,
      total: 211,
      calls: 2,
      unresolvedCalls: 0,
      complete: false,
    });
    expect(inv.calls.map((c) => [c.phase, c.ok])).toEqual([
      ['first', true],
      ['follow_up', false],
    ]);
  });

  it('a follow-up network failure leaves one call with unknown usage', async () => {
    const call = jest
      .fn()
      .mockResolvedValueOnce(ok(first, 100, 20))
      .mockRejectedValueOnce(fail(0, null, null, 'ai-proxy unreachable at x'));
    const inv = await investigate(doc, incident(), 'live', call);
    expect(inv.status).toBe('follow_up_failed');
    expect(inv.totals).toMatchObject({ input: 100, output: 20, unresolvedCalls: 1, complete: false });
  });

  it('a raw error thrown by the call function is treated as an unknown-usage failure', async () => {
    const inv = await investigate(
      doc,
      incident(),
      'live',
      jest.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );
    expect(inv.status).toBe('failed');
    expect(inv.totals.unresolvedCalls).toBe(1);
  });

  it('a first-call 503 without credential is a clean failure with no unknown usage', async () => {
    const inv = await investigate(
      doc,
      incident(),
      'live',
      jest.fn().mockRejectedValue(fail(503, null, false, 'no credential'))
    );
    expect(inv.status).toBe('failed');
    expect(inv.first).toBeNull();
    expect(inv.final).toBeNull();
    expect(inv.error).toBe('no credential');
    expect(inv.totals).toMatchObject({ calls: 1, input: 0, unresolvedCalls: 0, complete: false });
  });

  it('a first-call network failure is failed with one unknown-usage call', async () => {
    const inv = await investigate(
      doc,
      incident(),
      'live',
      jest.fn().mockRejectedValue(fail(0, null, null, 'ai-proxy unreachable at x'))
    );
    expect(inv.status).toBe('failed');
    expect(inv.totals).toMatchObject({ unresolvedCalls: 1, complete: false });
  });

  it('a successful run is complete', async () => {
    const done: ModelAnswer = { verdict: 'no_incident', findings: [], follow_up: null };
    const inv = await investigate(doc, incident(), 'live', jest.fn().mockResolvedValue(ok(done, 5, 1)));
    expect(inv.status).toBe('complete');
    expect(inv.totals.complete).toBe(true);
  });

  it('proxyCall carries status, usage and providerCalled from the error body; a fetch failure has nulls', async () => {
    const body = { error: 'refused', usage: { input_tokens: 80, output_tokens: 11 }, providerCalled: true };
    const f = jest.fn().mockResolvedValue({ ok: false, status: 502, json: async () => body });
    await expect(
      proxyCall('http://x', f as unknown as typeof fetch)({ mode: 'live', arm: 'selected', evidence: 'e' })
    ).rejects.toMatchObject({
      message: 'refused',
      status: 502,
      usage: body.usage,
      providerCalled: true,
    });
    const g = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(
      proxyCall('http://x', g as unknown as typeof fetch)({ mode: 'live', arm: 'selected', evidence: 'e' })
    ).rejects.toMatchObject({
      message: 'ai-proxy unreachable at http://x',
      usage: null,
      providerCalled: null,
    });
  });

  // Self-review 1.3 (engineer finding 3): a 200 without an answer used to reach the validator and crash it.
  it('regression 1.3.2: proxyCall rejects a 200 body without an answer or usage as a failed call', async () => {
    for (const body of [{}, { answer: { verdict: 'incident' }, usage: { input_tokens: 1, output_tokens: 1 } }, { answer: { verdict: 'incident', findings: [] } }]) {
      const f = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body });
      await expect(
        proxyCall('http://x', f as unknown as typeof fetch)({ mode: 'live', arm: 'selected', evidence: 'e' })
      ).rejects.toMatchObject({ message: 'ai-proxy answer is malformed: no answer or usage', status: 200 });
    }
  });
});

// review S3-F3 at the evidence level.
describe('regression S3-F3: evidence from an untrusted or sparse step', () => {
  const T5 = [0, 1, 2, 3, 4].map((i) => FROM + i * 60000);
  const sparse = (): Grouped => ({
    'GET /a': {
      req: T5.map((t) => ({ t, v: 10 })),
      err: T5.map((t) => ({ t, v: 0 })),
      p95: T5.map((t) => ({ t, v: 0.02 })),
    },
  });
  const to = FROM + 240000;
  it('request step 15 s: 5/17, no current item, a gap line, and the window line names the source', () => {
    const doc = buildEvidence({
      arm: 'summary',
      grouped: sparse(),
      options: { ...opts, expectedPoints: 17, stepTrusted: true },
      from: FROM,
      to,
      stepMs: 15000,
      stepSource: 'request',
    });
    expect(doc.items).toEqual([]);
    expect(doc.text).toContain('step 15s (request)');
    expect(doc.text).toContain('gap | GET /a | traffic | current | partial (5 of 17 samples)');
    expect(doc.text).toContain(
      'gap | GET /a | errorRatio | current | partial (request series covers 5 of 17 query steps)'
    );
  });
  it('inferred step: untrusted, gaps say coverage unverified', () => {
    const doc = buildEvidence({
      arm: 'summary',
      grouped: sparse(),
      options: { ...opts, expectedPoints: 5, stepTrusted: false },
      from: FROM,
      to,
      stepMs: 60000,
      stepSource: 'inferred',
    });
    expect(doc.items).toEqual([]);
    expect(doc.text).toContain('step 60s (inferred)');
    for (const m of ['traffic', 'errorRatio', 'p95']) {
      expect(doc.text).toContain(`gap | GET /a | ${m} | current | coverage unverified (query step inferred)`);
    }
  });
  it('a frame step keeps the full-window evidence', () => {
    const doc = build('selected');
    expect(doc.items.length).toBeGreaterThan(0);
  });
});
