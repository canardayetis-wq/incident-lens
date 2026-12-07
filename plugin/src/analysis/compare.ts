import { summarizeWindow } from './summarize';
import {
  AnalysisOptions,
  BaselineState,
  Breach,
  BreachMetric,
  Comparison,
  DEFAULT_MIN_BASELINE_ACTIVE,
  DEFAULT_MIN_BASELINE_COVERAGE,
  Grouped,
  WindowSummary,
} from './types';

/** Is the preceding window comparable with the current one? */
export function baselineState(
  current: WindowSummary,
  previous: WindowSummary | null,
  options: AnalysisOptions
): BaselineState {
  if (!previous || previous.traffic.points === 0) {
    return 'none';
  }
  const coverage = options.minBaselineCoverage ?? DEFAULT_MIN_BASELINE_COVERAGE;
  const active = options.minBaselineActive ?? DEFAULT_MIN_BASELINE_ACTIVE;
  const n = previous.traffic.points;
  if (n < options.minPoints || n < coverage * current.traffic.points || previous.traffic.availability === 'partial') {
    return 'sparse';
  }
  if (previous.activePoints < active * n) {
    return 'inactive';
  }
  return 'ok';
}

export function compareEndpoint(grouped: Grouped, endpoint: string, options: AnalysisOptions): Comparison {
  const g = grouped[endpoint] ?? {};
  const current = summarizeWindow(g.req, g.err, g.p95, options);
  const hasPrev = (g.req_prev?.length ?? 0) > 0;
  const previous = hasPrev ? summarizeWindow(g.req_prev, g.err_prev, g.p95_prev, options) : null;
  const baseline = baselineState(current, previous, options);
  // A baseline value is quoted only when the baseline is usable and that metric was observed.
  const prevValue = (m: 'traffic' | 'errorRatio' | 'p95') =>
    baseline === 'ok' && previous && previous[m].availability === 'ok' ? previous[m].value : null;

  if (current.traffic.points < options.minPoints) {
    return {
      endpoint,
      current,
      previous,
      baseline,
      status: 'insufficient',
      breaches: [],
      untested: ['errorRatio', 'p95', 'traffic'],
    };
  }

  const breaches: Breach[] = [];
  const untested: BreachMetric[] = [];

  // Absolute thresholds: tested on the current window alone, whatever the baseline.
  if (current.errorRatio.availability === 'ok' && current.errorRatio.value !== null) {
    if (current.errorRatio.value >= options.errorRatioThreshold) {
      breaches.push({
        metric: 'errorRatio',
        value: current.errorRatio.value,
        threshold: options.errorRatioThreshold,
        previous: prevValue('errorRatio'),
      });
    }
  } else {
    untested.push('errorRatio');
  }

  if (current.p95.availability === 'ok' && current.p95.value !== null) {
    if (current.p95.value >= options.p95ThresholdMs) {
      breaches.push({
        metric: 'p95',
        value: current.p95.value,
        threshold: options.p95ThresholdMs,
        previous: prevValue('p95'),
      });
    }
  } else {
    untested.push('p95');
  }

  // Relative traffic change: only against a comparable, active baseline.
  const prevTraffic = prevValue('traffic');
  if (prevTraffic !== null && prevTraffic > 0 && current.traffic.value !== null) {
    if (Math.abs(current.traffic.value / prevTraffic - 1) >= options.trafficChangeThreshold) {
      breaches.push({
        metric: 'traffic',
        value: current.traffic.value,
        threshold: options.trafficChangeThreshold,
        previous: prevTraffic,
      });
    }
  } else {
    untested.push('traffic');
  }

  let status: Comparison['status'];
  if (breaches.length) {
    status = 'breach';
  } else if (current.errorRatio.availability === 'idle' && current.activePoints === 0) {
    status = 'idle';
  } else if (untested.includes('errorRatio') || untested.includes('p95')) {
    status = 'insufficient';
  } else {
    status = 'ok';
  }
  return { endpoint, current, previous, baseline, status, breaches, untested };
}

export function pickEndpoint(grouped: Grouped, options: AnalysisOptions): string | null {
  const keys = Object.keys(grouped).sort();
  if (keys.length === 0) {
    return null;
  }
  if (options.endpoint && grouped[options.endpoint]) {
    return options.endpoint;
  }
  const ratio = (c: Comparison) => c.current.errorRatio.value ?? -1;
  let best = keys[0];
  let bestCmp = compareEndpoint(grouped, best, options);
  for (const k of keys.slice(1)) {
    const c = compareEndpoint(grouped, k, options);
    if (
      c.breaches.length > bestCmp.breaches.length ||
      (c.breaches.length === bestCmp.breaches.length && ratio(c) > ratio(bestCmp))
    ) {
      best = k;
      bestCmp = c;
    }
  }
  return best;
}
