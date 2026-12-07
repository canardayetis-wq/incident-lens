import { FieldType, toDataFrame } from '@grafana/data';
import {
  AnalysisOptions,
  Grouped,
  compareEndpoint,
  expectedPoints,
  groupFrames,
  stepInfo,
  pickEndpoint,
  summarizeWindow,
} from './index';

const opts: AnalysisOptions = {
  endpoint: '',
  errorRatioThreshold: 0.05,
  p95ThresholdMs: 500,
  trafficChangeThreshold: 1,
  minPoints: 4,
};

const pts = (vals: number[], start = 0) => vals.map((v, i) => ({ t: (start + i) * 1000, v }));

function frame(refId: string, method: string, route: string, times: number[], values: Array<number | null>) {
  return toDataFrame({
    refId,
    fields: [
      { name: 'Time', type: FieldType.time, values: times },
      { name: 'Value', type: FieldType.number, values, labels: { method, route } },
    ],
  });
}

describe('groupFrames', () => {
  it('groups by endpoint and refId, drops NaN/null, sorts', () => {
    const g = groupFrames([
      frame('req', 'GET', '/a', [3, 1, 2, 4], [3, 1, NaN, null]),
      frame('err', 'GET', '/a', [1], [0.5]),
    ]);
    expect(Object.keys(g)).toEqual(['GET /a']);
    expect(g['GET /a'].req).toEqual([
      { t: 1, v: 1 },
      { t: 3, v: 3 },
    ]);
    expect(g['GET /a'].err).toEqual([{ t: 1, v: 0.5 }]);
  });
});

describe('summarizeWindow', () => {
  it('aligns errors by timestamp and converts p95 to ms', () => {
    const s = summarizeWindow(
      pts([10, 10, 10, 10]),
      [
        { t: 1000, v: 2 },
        { t: 99000, v: 50 },
      ],
      pts([0.1, 0.25]),
      1
    );
    expect(s.traffic).toEqual({ value: 10, points: 4, applicable: 4, availability: 'ok' });
    // only t=1000 exists in both series; t=99000 has no request sample and is ignored
    expect(s.errorRatio.value).toBeCloseTo(2 / 10);
    expect(s.errorRatio.points).toBe(1);
    expect(s.errorRatio.availability).toBe('partial'); // 1 of 4 request timestamps
    expect(s.p95.value).toBeCloseTo(250);
  });
});

// review stage 2 finding 1: missing observations must not become healthy zeroes.
describe('regression F1: metric availability', () => {
  it('missing error and latency series are "missing", not 0, and are not tested', () => {
    const g: Grouped = { 'GET /a': { req: pts([1, 1, 1, 1]) } };
    const c = compareEndpoint(g, 'GET /a', opts);
    expect(c.current.errorRatio).toEqual({ value: null, points: 0, applicable: 4, availability: 'missing' });
    expect(c.current.p95).toEqual({ value: null, points: 0, applicable: 4, availability: 'missing' });
    expect(c.status).toBe('insufficient');
    expect(c.untested).toEqual(expect.arrayContaining(['errorRatio', 'p95']));
  });
  it('an idle window has undefined error ratio and latency and status "idle"', () => {
    const g: Grouped = { 'GET /a': { req: pts([0, 0, 0, 0]), err: pts([0, 0, 0, 0]) } };
    const c = compareEndpoint(g, 'GET /a', opts);
    expect(c.current.traffic).toEqual({ value: 0, points: 4, applicable: 4, availability: 'ok' });
    expect(c.current.errorRatio.availability).toBe('idle');
    expect(c.current.errorRatio.value).toBeNull();
    expect(c.current.p95.availability).toBe('idle');
    expect(c.current.p95.value).toBeNull();
    expect(c.status).toBe('idle');
  });
  it('observed zero errors with traffic are a valid 0 and status "ok"', () => {
    const c = compareEndpoint(build([10, 10, 10, 10], [0, 0, 0, 0], [0.02, 0.02, 0.02, 0.02]), 'GET /a', opts);
    expect(c.current.errorRatio).toEqual({ value: 0, points: 4, applicable: 4, availability: 'ok' });
    expect(c.current.p95.value).toBeCloseTo(20);
    expect(c.status).toBe('ok');
  });
  it('fewer error samples than minPoints are "sparse" and not tested', () => {
    const g: Grouped = { 'GET /a': { req: pts([10, 10, 10, 10]), err: pts([9, 9]), p95: pts([0.1, 0.1, 0.1, 0.1]) } };
    const c = compareEndpoint(g, 'GET /a', opts);
    expect(c.current.errorRatio.availability).toBe('sparse');
    expect(c.breaches).toEqual([]);
    expect(c.untested).toContain('errorRatio');
  });
  it('a missing metric still allows an absolute breach on another metric', () => {
    const g: Grouped = { 'GET /a': { req: pts([10, 10, 10, 10]), err: pts([5, 5, 5, 5]) } };
    const c = compareEndpoint(g, 'GET /a', opts);
    expect(c.status).toBe('breach');
    expect(c.breaches.map((b) => b.metric)).toEqual(['errorRatio']);
    expect(c.untested).toContain('p95');
  });
});

function build(cur: number[], err: number[], p95: number[], prev?: number[]): Grouped {
  return {
    'GET /a': {
      req: pts(cur),
      err: pts(err),
      p95: pts(p95),
      ...(prev ? { req_prev: pts(prev), err_prev: pts(prev.map(() => 0)), p95_prev: pts(prev.map(() => 0.1)) } : {}),
    },
  };
}

describe('compareEndpoint', () => {
  it('flags breaches against a full baseline', () => {
    const c = compareEndpoint(
      build([10, 10, 10, 10], [5, 5, 5, 5], [0.1, 0.9, 0.1, 0.1], [2, 2, 2, 2]),
      'GET /a',
      opts
    );
    expect(c.baseline).toBe('ok');
    expect(c.status).toBe('breach');
    expect(c.breaches.map((b) => b.metric).sort()).toEqual(['errorRatio', 'p95', 'traffic']);
    expect(c.previous?.traffic.value).toBe(2);
  });
  it('is ok when nothing exceeds thresholds', () => {
    const c = compareEndpoint(
      build([10, 10, 10, 10], [0, 0, 0, 0], [0.1, 0.1, 0.1, 0.1], [10, 10, 10, 10]),
      'GET /a',
      opts
    );
    expect(c.status).toBe('ok');
    expect(c.breaches).toEqual([]);
  });
  it('is insufficient below minPoints', () => {
    const c = compareEndpoint(build([10, 10], [10, 10], [2, 2]), 'GET /a', opts);
    expect(c.status).toBe('insufficient');
  });
  it('has no baseline and no traffic breach without previous data', () => {
    const c = compareEndpoint(build([10, 10, 10, 10], [0, 0, 0, 0], [0.1, 0.1, 0.1, 0.1]), 'GET /a', opts);
    expect(c.previous).toBeNull();
    expect(c.baseline).toBe('none');
    expect(c.breaches).toEqual([]);
  });
});

// review stage 2 finding 5: a metric observed at a small share of the window is not full-window evidence.
describe('regression F5: per-metric coverage', () => {
  const hundred = (v: number) => Array(100).fill(v);
  const g = (errN: number, p95N: number): Grouped => ({
    'GET /a': {
      req: pts(hundred(10)),
      err: pts(Array(errN).fill(0), 100 - errN),
      p95: pts(Array(p95N).fill(0.05), 100 - p95N),
    },
  });
  it('4 of 100 error and latency samples are "partial", untested, and not "ok"', () => {
    const c = compareEndpoint(g(4, 4), 'GET /a', opts);
    expect(c.current.errorRatio).toEqual({ value: 0, points: 4, applicable: 100, availability: 'partial' });
    expect(c.current.p95).toEqual({ value: 50, points: 4, applicable: 100, availability: 'partial' });
    expect(c.untested).toEqual(expect.arrayContaining(['errorRatio', 'p95']));
    expect(c.status).toBe('insufficient');
  });
  it('a partial error spike is not reported as a full-window breach', () => {
    const grouped: Grouped = { 'GET /a': { req: pts(hundred(10)), err: pts([9, 9, 9, 9], 96), p95: pts(hundred(0.05)) } };
    const c = compareEndpoint(grouped, 'GET /a', opts);
    expect(c.current.errorRatio.availability).toBe('partial');
    expect(c.breaches).toEqual([]);
  });
  it('healthy full-window control: 100 of 100 samples are "ok"', () => {
    const c = compareEndpoint(g(100, 100), 'GET /a', opts);
    expect(c.current.errorRatio.availability).toBe('ok');
    expect(c.current.p95.availability).toBe('ok');
    expect(c.status).toBe('ok');
  });
  it('coverage boundary: 80 of 100 is ok, 79 of 100 is partial', () => {
    expect(compareEndpoint(g(80, 80), 'GET /a', opts).current.errorRatio.availability).toBe('ok');
    expect(compareEndpoint(g(79, 79), 'GET /a', opts).current.p95.availability).toBe('partial');
  });
  it('p95 coverage counts only timestamps with traffic', () => {
    const grouped: Grouped = {
      'GET /a': { req: pts([...Array(90).fill(0), ...Array(10).fill(1)]), err: pts(hundred(0)), p95: pts(Array(10).fill(0.05), 90) },
    };
    const c = compareEndpoint(grouped, 'GET /a', opts);
    expect(c.current.p95).toEqual({ value: 50, points: 10, applicable: 10, availability: 'ok' });
  });
});

// review carry-forward to stage 3: request coverage against the expected query steps.
describe('regression S3-coverage: request series vs expected steps', () => {
  const series = (n: number, start = 0) => ({
    req: pts(Array(n).fill(10), start),
    err: pts(Array(n).fill(0), start),
    p95: pts(Array(n).fill(0.02), start),
  });
  it('a request series covering 4 of 100 expected steps makes every metric partial', () => {
    const c = compareEndpoint({ 'GET /a': series(4, 96) }, 'GET /a', { ...opts, expectedPoints: 100 });
    expect(c.current.traffic).toEqual({ value: 10, points: 4, applicable: 100, availability: 'partial' });
    expect(c.current.errorRatio.availability).toBe('partial');
    expect(c.current.p95.availability).toBe('partial');
    expect(c.status).toBe('insufficient');
    expect(c.breaches).toEqual([]);
  });
  it('full coverage of the expected steps stays ok', () => {
    const c = compareEndpoint({ 'GET /a': series(100) }, 'GET /a', { ...opts, expectedPoints: 100 });
    expect(c.current.traffic.availability).toBe('ok');
    expect(c.status).toBe('ok');
  });
  it('a baseline covering too few expected steps is sparse', () => {
    const g: Grouped = {
      'GET /a': { ...series(100), req_prev: pts(Array(10).fill(10), 90), err_prev: pts(Array(10).fill(0), 90) },
    };
    expect(compareEndpoint(g, 'GET /a', { ...opts, expectedPoints: 100 }).baseline).toBe('sparse');
  });
  it('counts expected steps', () => {
    expect(expectedPoints(0, 360000, 15000)).toBe(25);
    expect(expectedPoints(0, 360000, null)).toBeUndefined();
  });
});

// review S3-F3: the query step comes from Grafana metadata; one inferred from gaps is untrusted.
describe('regression S3-F3: trusted query step', () => {
  const mk = (refId: string, times: number[], values: number[], interval?: number, executed?: string, route = '/a') =>
    toDataFrame({
      refId,
      meta: executed ? { executedQueryString: executed } : undefined,
      fields: [
        { name: 'Time', type: FieldType.time, values: times, config: interval ? { interval } : {} },
        { name: 'Value', type: FieldType.number, values, labels: { method: 'GET', route } },
      ],
    });
  const T5 = [0, 60000, 120000, 180000, 240000];
  const five = (interval?: number, executed?: string) => [
    mk('req', T5, [10, 10, 10, 10, 10], interval, executed),
    mk('err', T5, [0, 0, 0, 0, 0], interval, executed),
    mk('p95', T5, [0.02, 0.02, 0.02, 0.02, 0.02], interval, executed),
  ];

  it('stepInfo priority: config.interval, then executedQueryString, then the request, then inference', () => {
    expect(stepInfo(five(15000, 'Step: 1m'), 30000)).toEqual({ ms: 15000, source: 'frame' });
    expect(stepInfo(five(undefined, 'Expr: up\nStep: 1m'), 30000)).toEqual({ ms: 60000, source: 'executed' });
    expect(stepInfo(five(undefined, 'Step: 15s'), 30000)).toEqual({ ms: 15000, source: 'executed' });
    expect(stepInfo(five(), 15000)).toEqual({ ms: 15000, source: 'request' });
    expect(stepInfo(five())).toEqual({ ms: 60000, source: 'inferred' });
    expect(stepInfo([])).toEqual({ ms: null, source: 'unknown' });
  });

  it('review case: five samples 60 s apart with a known 15 s request step are 5/17 partial', () => {
    const info = stepInfo(five(), 15000);
    expect(info).toEqual({ ms: 15000, source: 'request' });
    const g = groupFrames(five());
    const c = compareEndpoint(g, 'GET /a', { ...opts, expectedPoints: expectedPoints(0, 240000, info.ms), stepTrusted: true });
    expect(c.current.traffic).toMatchObject({ points: 5, applicable: 17, availability: 'partial' });
    expect(c.current.errorRatio.availability).toBe('partial');
    expect(c.current.p95.availability).toBe('partial');
  });

  it('an inferred step is untrusted: every otherwise-ok metric becomes partial, in both windows', () => {
    const g = groupFrames(five());
    const info = stepInfo(five());
    const o = { ...opts, expectedPoints: expectedPoints(0, 240000, info.ms), stepTrusted: false };
    expect(compareEndpoint(g, 'GET /a', o).current.traffic.availability).toBe('partial');
    const withPrev = { 'GET /a': { ...g['GET /a'], req_prev: g['GET /a'].req, err_prev: g['GET /a'].err, p95_prev: g['GET /a'].p95 } };
    const c = compareEndpoint(withPrev, 'GET /a', o);
    expect([c.current.traffic, c.current.errorRatio, c.current.p95].map((m) => m.availability)).toEqual(['partial', 'partial', 'partial']);
    expect(c.previous!.traffic.availability).toBe('partial');
    expect(compareEndpoint(g, 'GET /a', { ...o, stepTrusted: undefined }).current.traffic.availability).toBe('ok');
  });

  it('merges duplicate timestamps: req and err are summed, p95 takes the maximum; coverage counts unique times', () => {
    const g = groupFrames([
      mk('req', [0, 15000], [1, 2]),
      mk('req', [15000, 30000], [3, 4]),
      mk('p95', [0, 15000], [0.1, 0.2]),
      mk('p95', [15000, 30000], [0.5, 0.3]),
    ]);
    expect(g['GET /a'].req).toEqual([{ t: 0, v: 1 }, { t: 15000, v: 5 }, { t: 30000, v: 4 }]);
    expect(g['GET /a'].p95).toEqual([{ t: 0, v: 0.1 }, { t: 15000, v: 0.5 }, { t: 30000, v: 0.3 }]);
  });

  it('a live-like frame with config.interval 15000 and 25 points over 6 minutes stays ok', () => {
    const times = Array.from({ length: 25 }, (_, i) => i * 15000);
    const fr = [mk('req', times, times.map(() => 5), 15000), mk('err', times, times.map(() => 0), 15000), mk('p95', times, times.map(() => 0.02), 15000)];
    const info = stepInfo(fr, 15000);
    expect(info.source).toBe('frame');
    const c = compareEndpoint(groupFrames(fr), 'GET /a', { ...opts, expectedPoints: expectedPoints(0, 360000, info.ms), stepTrusted: true });
    expect(c.current.traffic).toMatchObject({ points: 25, applicable: 25, availability: 'ok' });
    expect(c.status).toBe('ok');
  });
});

// review stage 2 finding 2: a short or idle baseline must not produce relative findings.
describe('regression F2: baseline coverage', () => {
  const ten = Array(10).fill(10);
  it('one-point baseline is "sparse": no traffic breach', () => {
    const c = compareEndpoint(build([10, 10, 10, 10], [0, 0, 0, 0], [0.02, 0.02, 0.02, 0.02], [0.1]), 'GET /a', opts);
    expect(c.baseline).toBe('sparse');
    expect(c.breaches).toEqual([]);
    expect(c.untested).toContain('traffic');
    expect(c.status).toBe('ok');
  });
  it('partial baseline below 50% of the current samples is "sparse"', () => {
    const c = compareEndpoint(build(ten, Array(10).fill(0), Array(10).fill(0.02), [1, 1, 1, 1]), 'GET /a', opts);
    expect(c.baseline).toBe('sparse');
    expect(c.breaches).toEqual([]);
  });
  it('baseline that is mostly zero traffic is "inactive" (live case: 4 of 25 samples active)', () => {
    const prev = [...Array(21).fill(0), 0.02, 0.67, 1.31, 1.48];
    const cur = Array(25).fill(1.8);
    const c = compareEndpoint(build(cur, Array(25).fill(0), Array(25).fill(0.02), prev), 'GET /a', opts);
    expect(c.baseline).toBe('inactive');
    expect(c.breaches).toEqual([]);
  });
  it('full, active baseline still detects a traffic surge', () => {
    const c = compareEndpoint(build(ten, Array(10).fill(0), Array(10).fill(0.02), Array(10).fill(2)), 'GET /a', opts);
    expect(c.baseline).toBe('ok');
    expect(c.breaches.map((b) => b.metric)).toEqual(['traffic']);
    expect(c.breaches[0].previous).toBe(2);
  });
  it('absolute error breach is kept with a sparse baseline, without quoting the baseline', () => {
    const c = compareEndpoint(build([10, 10, 10, 10], [5, 5, 5, 5], [0.02, 0.02, 0.02, 0.02], [10]), 'GET /a', opts);
    expect(c.baseline).toBe('sparse');
    expect(c.breaches).toEqual([{ metric: 'errorRatio', value: 0.5, threshold: 0.05, previous: null }]);
  });
});

describe('pickEndpoint', () => {
  const g: Grouped = {
    'GET /a': build([10, 10, 10, 10], [0, 0, 0, 0], [0.1, 0.1, 0.1, 0.1])['GET /a'],
    'POST /b': build([10, 10, 10, 10], [1, 1, 1, 1], [0.1, 0.9, 0.1, 0.1])['GET /a'],
    'PUT /c': build([10, 10, 10, 10], [1, 1, 1, 1], [0.9, 0.9, 0.1, 0.1])['GET /a'],
  };
  it('uses the option when present', () => {
    expect(pickEndpoint(g, { ...opts, endpoint: 'GET /a' })).toBe('GET /a');
  });
  it('picks the worst endpoint (tie: error ratio) when the option is blank or absent', () => {
    expect(pickEndpoint(g, opts)).toBe('POST /b');
    expect(pickEndpoint(g, { ...opts, endpoint: 'nope' })).toBe('POST /b');
  });
  it('falls back to the first when nothing breaches, null when empty', () => {
    expect(pickEndpoint({ 'GET /a': g['GET /a'], 'GET /z': g['GET /a'] }, opts)).toBe('GET /a');
    expect(pickEndpoint({}, opts)).toBeNull();
  });
});
