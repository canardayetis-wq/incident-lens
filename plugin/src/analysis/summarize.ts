import { DEFAULT_MIN_METRIC_COVERAGE, MetricSummary, Point, WindowSummary } from './types';

export interface SummaryRules {
  minPoints: number;
  minMetricCoverage?: number;
  expectedPoints?: number;
  /** false: no metric may be `ok`, because the expected sample count is not verified. */
  stepTrusted?: boolean;
}

function metric(
  value: number | null,
  points: number,
  applicable: number,
  rules: SummaryRules,
  idle = false
): MetricSummary {
  if (points === 0) {
    return { value: null, points, applicable, availability: idle ? 'idle' : 'missing' };
  }
  if (points < rules.minPoints) {
    return { value, points, applicable, availability: 'sparse' };
  }
  const coverage = rules.minMetricCoverage ?? DEFAULT_MIN_METRIC_COVERAGE;
  if (applicable > 0 && points < coverage * applicable) {
    return { value, points, applicable, availability: 'partial' };
  }
  return { value, points, applicable, availability: 'ok' };
}

/**
 * Summarise one window without inventing values: a missing series stays missing, a ratio
 * or latency over a window with no requests is undefined ("idle"), never 0, and a metric
 * observed at only a small share of the applicable timestamps is "partial", not full-window.
 * `rules` may be a bare minPoints number (older callers).
 */
export function summarizeWindow(
  req: Point[] = [],
  err: Point[] = [],
  p95: Point[] = [],
  rules: SummaryRules | number = 1
): WindowSummary {
  const r: SummaryRules = typeof rules === 'number' ? { minPoints: rules } : rules;
  const sumReq = req.reduce((s, p) => s + p.v, 0);
  const activePoints = req.filter((p) => p.v > 0).length;
  // Traffic applies at every expected query step (review carry-forward from F5).
  const expected = Math.max(r.expectedPoints ?? 0, req.length);
  const traffic = metric(req.length ? sumReq / req.length : null, req.length, expected, r);

  // Error ratio only over timestamps where both series were observed.
  const reqByT = new Map(req.map((p) => [p.t, p.v]));
  let alignedReq = 0;
  let alignedErr = 0;
  let aligned = 0;
  for (const p of err) {
    const q = reqByT.get(p.t);
    if (q !== undefined) {
      aligned++;
      alignedReq += q;
      alignedErr += p.v;
    }
  }
  let errorRatio: MetricSummary;
  if (aligned === 0) {
    errorRatio = { value: null, points: 0, applicable: req.length, availability: 'missing' };
  } else if (alignedReq <= 0) {
    errorRatio = { value: null, points: aligned, applicable: req.length, availability: 'idle' };
  } else {
    errorRatio = metric(alignedErr / alignedReq, aligned, req.length, r);
  }

  // histogram_quantile has no value without requests, so p95 applies only where traffic > 0.
  // No p95 samples in an idle window means "idle"; with traffic it means "missing".
  const p95Summary = metric(
    p95.length ? Math.max(...p95.map((p) => p.v)) * 1000 : null,
    p95.length,
    activePoints,
    r,
    req.length > 0 && sumReq <= 0
  );

  // A window whose request series covers too few query steps cannot back full-window
  // claims for any metric, so error ratio and p95 are at most partial too.
  if (traffic.availability === 'partial') {
    for (const m of [errorRatio, p95Summary]) {
      if (m.availability === 'ok') {
        m.availability = 'partial';
      }
    }
  }
  // An untrusted (inferred or unknown) step cannot verify coverage: nothing counts as full-window.
  if (r.stepTrusted === false) {
    for (const m of [traffic, errorRatio, p95Summary]) {
      if (m.availability === 'ok') {
        m.availability = 'partial';
      }
    }
  }
  return { traffic, errorRatio, p95: p95Summary, activePoints };
}
