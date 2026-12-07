import { AnalysisOptions, Comparison, DEFAULT_MIN_METRIC_COVERAGE, Grouped, MetricSummary, Point, StepSource, compareEndpoint } from '../analysis';
import { renderDoc } from './render';
import { Arm, EVIDENCE_METRICS, EvidenceDoc, EvidenceItem, EvidenceMetric, Gap, Thresholds } from './types';

type Draft = Omit<EvidenceItem, 'id'>;

const UNIT: Record<EvidenceMetric, EvidenceItem['unit']> = { traffic: 'req/s', errorRatio: 'ratio', p95: 'ms' };
const STAT: Record<EvidenceMetric, EvidenceItem['stat']> = { traffic: 'mean', errorRatio: 'ratio', p95: 'max' };
const WINDOW_ORDER = { current: 0, previous: 1, detail: 2 };

export interface SelectInput {
  arm: Arm;
  grouped: Grouped;
  options: AnalysisOptions;
  from: number;
  to: number;
  stepMs: number;
  /** Where stepMs came from. Omitted means trusted (direct callers). */
  stepSource?: StepSource;
}

export function thresholdsOf(o: AnalysisOptions): Thresholds {
  return { errorRatio: o.errorRatioThreshold, p95Ms: o.p95ThresholdMs, trafficChange: o.trafficChangeThreshold };
}

/** Per-timestamp series of one metric, in display units (ratio, ms, req/s). Gaps stay gaps. */
export function metricSeries(g: Grouped[string] | undefined, metric: EvidenceMetric, previous = false): Point[] {
  const s = (k: string) => g?.[previous ? `${k}_prev` : k] ?? [];
  if (metric === 'traffic') {
    return s('req');
  }
  if (metric === 'p95') {
    return s('p95').map((p) => ({ t: p.t, v: p.v * 1000 }));
  }
  const req = new Map(s('req').map((p) => [p.t, p.v]));
  return s('err').flatMap((p) => {
    const q = req.get(p.t);
    return q !== undefined && q > 0 ? [{ t: p.t, v: p.v / q }] : [];
  });
}

interface WhyContext {
  trusted: boolean;
  source?: StepSource;
  coverage: number;
}

const covered = (m: MetricSummary, coverage: number) => m.applicable === 0 || m.points >= coverage * m.applicable;

function why(m: MetricSummary, traffic: MetricSummary, ctx: WhyContext): string {
  // Partial only because the step is untrusted: the samples themselves look complete.
  if (!ctx.trusted && m.availability === 'partial' && covered(m, ctx.coverage) && covered(traffic, ctx.coverage)) {
    return `coverage unverified (query step ${ctx.source === 'unknown' ? 'unknown' : 'inferred'})`;
  }
  if (m !== traffic && m.availability === 'partial' && traffic.availability === 'partial') {
    return `partial (request series covers ${traffic.points} of ${traffic.applicable} query steps)`;
  }
  if (m.availability === 'missing' || m.availability === 'idle') {
    return `${m.availability} (${m.points} samples)`;
  }
  return `${m.availability} (${m.points} of ${m.applicable} samples)`;
}

function windowItems(
  cmp: Comparison,
  metrics: EvidenceMetric[],
  w: { from: number; to: number },
  t: Thresholds,
  withBaseline: boolean,
  drafts: Draft[],
  gaps: Gap[],
  ctx: WhyContext
) {
  const range = w.to - w.from;
  for (const m of metrics) {
    const cur = cmp.current[m];
    if (cur.availability === 'ok' && cur.value !== null) {
      const d: Draft = {
        endpoint: cmp.endpoint,
        metric: m,
        window: 'current',
        from: w.from,
        to: w.to,
        stat: STAT[m],
        value: cur.value,
        unit: UNIT[m],
        points: cur.points,
        applicable: cur.applicable,
      };
      // Traffic is judged against the baseline, so its threshold only applies with an ok baseline.
      const threshold = m === 'errorRatio' ? t.errorRatio : m === 'p95' ? t.p95Ms : cmp.baseline === 'ok' ? t.trafficChange : undefined;
      if (threshold !== undefined) {
        d.threshold = threshold;
        d.breach = cmp.breaches.some((b) => b.metric === m);
      }
      drafts.push(d);
    } else {
      gaps.push({ endpoint: cmp.endpoint, metric: m, window: 'current', reason: why(cur, cmp.current.traffic, ctx) });
    }
    if (!withBaseline || cmp.baseline !== 'ok' || !cmp.previous) {
      continue;
    }
    const prev = cmp.previous[m];
    if (prev.availability === 'ok' && prev.value !== null) {
      drafts.push({
        endpoint: cmp.endpoint,
        metric: m,
        window: 'previous',
        from: w.from - range,
        to: w.from,
        stat: STAT[m],
        value: prev.value,
        unit: UNIT[m],
        points: prev.points,
        applicable: prev.applicable,
      });
    } else {
      gaps.push({ endpoint: cmp.endpoint, metric: m, window: 'previous', reason: why(prev, cmp.previous.traffic, ctx) });
    }
  }
  if (withBaseline && cmp.baseline !== 'ok') {
    gaps.push({ endpoint: cmp.endpoint, metric: 'baseline', window: 'previous', reason: cmp.baseline });
  }
}

/** The longest run of consecutive samples (no gap over 1.5 steps) for which `hit` holds. */
export function longestRun(pts: Point[], stepMs: number, hit: (v: number) => boolean): Point[] {
  let best: Point[] = [];
  let run: Point[] = [];
  for (const p of pts) {
    const joins = run.length > 0 && p.t - run[run.length - 1].t <= 1.5 * stepMs;
    if (hit(p.v)) {
      run = joins ? [...run, p] : [p];
      if (run.length > best.length) {
        best = run;
      }
    } else {
      run = [];
    }
  }
  return best;
}

function detailItem(g: Grouped[string] | undefined, cmp: Comparison, m: EvidenceMetric, t: Thresholds, stepMs: number): Draft | null {
  const breach = cmp.breaches.find((b) => b.metric === m);
  if (!breach) {
    return null;
  }
  const series = metricSeries(g, m);
  const hit =
    m === 'traffic'
      ? (v: number) => breach.previous !== null && breach.previous > 0 && Math.abs(v / breach.previous - 1) >= t.trafficChange
      : (v: number) => v >= breach.threshold;
  const run = longestRun(series, stepMs, hit);
  if (run.length === 0) {
    return null;
  }
  const from = run[0].t;
  const to = run[run.length - 1].t;
  let value: number;
  if (m === 'errorRatio') {
    // Σerr / Σreq over the run, not the mean of ratios.
    const ts = new Set(run.map((p) => p.t));
    const req = (g?.req ?? []).filter((p) => ts.has(p.t)).reduce((s, p) => s + p.v, 0);
    const err = (g?.err ?? []).filter((p) => ts.has(p.t)).reduce((s, p) => s + p.v, 0);
    value = err / req;
  } else if (m === 'p95') {
    value = Math.max(...run.map((p) => p.v));
  } else {
    value = run.reduce((s, p) => s + p.v, 0) / run.length;
  }
  return {
    endpoint: cmp.endpoint,
    metric: m,
    window: 'detail',
    from,
    to,
    stat: STAT[m],
    value,
    unit: UNIT[m],
    points: run.length,
    applicable: Math.floor((to - from) / stepMs) + 1,
    threshold: breach.threshold,
    breach: true,
  };
}

const RAW_SERIES: Array<{ ref: string; metric: EvidenceMetric; unit: EvidenceItem['unit']; k: number }> = [
  { ref: 'req', metric: 'traffic', unit: 'req/s', k: 1 },
  { ref: 'err', metric: 'errorRatio', unit: 'err/s', k: 1 },
  { ref: 'p95', metric: 'p95', unit: 'ms', k: 1000 },
];

function rawItems(input: SelectInput, endpoints: string[], drafts: Draft[]) {
  const range = input.to - input.from;
  for (const e of endpoints) {
    for (const s of RAW_SERIES) {
      for (const previous of [false, true]) {
        const pts = input.grouped[e]?.[previous ? `${s.ref}_prev` : s.ref];
        if (!pts || pts.length === 0) {
          continue;
        }
        // Previous-window samples are returned at current timestamps (offset $__range): shift them back.
        const shift = previous ? range : 0;
        const samples = pts.map((p): [number, number] => [p.t - shift, p.v * s.k]);
        drafts.push({
          endpoint: e,
          metric: s.metric,
          window: previous ? 'previous' : 'current',
          from: input.from - shift,
          to: input.to - shift,
          stat: 'sample',
          value: samples.reduce((a, x) => a + x[1], 0) / samples.length,
          unit: s.unit,
          points: samples.length,
          applicable: Math.max(input.options.expectedPoints ?? 0, samples.length),
          series: previous ? `${s.ref}_prev` : s.ref,
          samples,
        });
      }
    }
  }
}

export function sortAndNumber(drafts: Draft[], firstId = 1): EvidenceItem[] {
  const mi = (m: EvidenceMetric) => EVIDENCE_METRICS.indexOf(m);
  return [...drafts]
    .sort(
      (a, b) =>
        a.endpoint.localeCompare(b.endpoint) ||
        mi(a.metric) - mi(b.metric) ||
        WINDOW_ORDER[a.window] - WINDOW_ORDER[b.window] ||
        a.from - b.from ||
        (a.series ?? '').localeCompare(b.series ?? '')
    )
    .map((d, i) => ({ id: `E${firstId + i}`, ...d }));
}

/** Build the evidence document for one arm. Every arm covers the same window and endpoints. */
export function buildEvidence(input: SelectInput): EvidenceDoc {
  const endpoints = Object.keys(input.grouped).sort();
  const t = thresholdsOf(input.options);
  const w = { from: input.from, to: input.to };
  const drafts: Draft[] = [];
  const gaps: Gap[] = [];
  const ctx: WhyContext = {
    trusted: input.options.stepTrusted !== false,
    source: input.stepSource,
    coverage: input.options.minMetricCoverage ?? DEFAULT_MIN_METRIC_COVERAGE,
  };

  if (input.arm === 'raw') {
    rawItems(input, endpoints, drafts);
  } else {
    for (const e of endpoints) {
      const cmp = compareEndpoint(input.grouped, e, input.options);
      if (input.arm === 'summary') {
        windowItems(cmp, EVIDENCE_METRICS, w, t, true, drafts, gaps, ctx);
      } else if (cmp.status === 'breach') {
        windowItems(cmp, EVIDENCE_METRICS, w, t, true, drafts, gaps, ctx);
        for (const b of cmp.breaches) {
          const d = detailItem(input.grouped[e], cmp, b.metric, t, input.stepMs);
          if (d) {
            drafts.push(d);
          }
        }
      } else {
        // Controls: is anything else failing or slow?
        windowItems(cmp, ['errorRatio', 'p95'], w, t, false, drafts, gaps, ctx);
      }
    }
  }

  const items = sortAndNumber(drafts);
  const doc: EvidenceDoc = { arm: input.arm, from: input.from, to: input.to, stepMs: input.stepMs, ...(input.stepSource ? { stepSource: input.stepSource } : {}), thresholds: t, endpoints, items, gaps, text: '' };
  doc.text = renderDoc(doc);
  return doc;
}
