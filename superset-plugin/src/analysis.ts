/**
 * Incident detection for the Superset chart. Pure functions with no imports, so the same file
 * runs in the browser, in Jest and in `deno test` (superset-plugin/test/analysis_test.ts).
 *
 * Input: one row per time bucket and endpoint with a request count and an error count, as the
 * chart's query returns it. Output: per-endpoint summaries and incidents, which are runs of
 * adjacent buckets whose error ratio is above the threshold.
 */

export interface BucketRow {
  /** Start of the time bucket, ms since 1970. */
  time: number;
  endpoint: string;
  requests: number;
  errors: number;
}

export interface Bucket {
  time: number;
  requests: number;
  errors: number;
  /** errors / requests, or null when the bucket has no requests. */
  ratio: number | null;
  /** The bucket has requests, but fewer than `minRequests`: its ratio is not judged. */
  sparse: boolean;
  breach: boolean;
}

export interface Incident {
  endpoint: string;
  /** Start of the first breaching bucket. */
  start: number;
  /** End of the last breaching bucket (its start plus one step). */
  end: number;
  buckets: number;
  requests: number;
  errors: number;
  /** errors / requests over the incident. */
  ratio: number;
  /** Highest bucket ratio in the incident, and the start of that bucket. */
  peak: number;
  peakTime: number;
}

export type EndpointStatus = 'breach' | 'ok' | 'sparse' | 'idle';

export interface EndpointSummary {
  endpoint: string;
  status: EndpointStatus;
  requests: number;
  errors: number;
  ratio: number | null;
  buckets: Bucket[];
  incidents: Incident[];
}

export interface Analysis {
  /** Bucket length; for calendar grains an average, used only for drawing. */
  stepMs: number;
  /** Calendar grains (month, quarter, year): the bucket length in months, else undefined. */
  months?: number;
  /** Start of the first bucket and end of the last bucket in the data, or null without data. */
  from: number | null;
  to: number | null;
  endpoints: EndpointSummary[];
  incidents: Incident[];
}

export interface AnalysisOptions {
  /** Error ratio above which a bucket breaches, 0–1. */
  threshold: number;
  /** Buckets with fewer requests are not judged. */
  minRequests: number;
  /** Bucket length; when absent it is inferred from the data. */
  stepMs?: number;
  /** Calendar grains: the bucket length in months. A bucket then ends at the same day of a later month. */
  months?: number;
}

const DEFAULT_STEP_MS = 60_000;

/** ISO 8601 durations of Superset's time grains, e.g. PT1M, P1D or P1W. Months and years are not fixed. */
export function grainToMs(grain: string | undefined | null): number | undefined {
  if (!grain) {
    return undefined;
  }
  // Weeks, also Superset's week grains anchored to a start day, e.g. "1969-12-28T00:00:00Z/P1W".
  const w = /^(?:[^/]+\/)?P(\d+)W(?:\/[^/]+)?$/.exec(grain);
  if (w) {
    return Number(w[1]) > 0 ? Number(w[1]) * 7 * 86_400_000 : undefined;
  }
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(grain);
  if (!m || grain === 'P' || grain.endsWith('T')) {
    return undefined;
  }
  const [, d, h, min, s] = m.map((v) => (v === undefined ? 0 : Number(v)));
  const ms = (((d * 24 + h) * 60 + min) * 60 + s) * 1000;
  return ms > 0 ? ms : undefined;
}

/** Calendar grains: P1M, P3M, P1Y as a number of months, else undefined. */
export function grainToMonths(grain: string | undefined | null): number | undefined {
  const m = /^P(\d+)([MY])$/.exec(grain ?? '');
  if (!m || Number(m[1]) <= 0) {
    return undefined;
  }
  return Number(m[1]) * (m[2] === 'Y' ? 12 : 1);
}

/** The same moment `months` later in UTC, e.g. 1 January → 1 February. */
export function addMonthsUtc(t: number, months: number): number {
  const d = new Date(t);
  return Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth() + months,
    d.getUTCDate(),
    d.getUTCHours(),
    d.getUTCMinutes(),
    d.getUTCSeconds(),
    d.getUTCMilliseconds(),
  );
}

/** The smallest gap between distinct bucket times, or the default when there are fewer than two. */
export function inferStepMs(times: number[]): number {
  const sorted = [...new Set(times)].sort((a, b) => a - b);
  let step = Infinity;
  for (let i = 1; i < sorted.length; i++) {
    step = Math.min(step, sorted[i] - sorted[i - 1]);
  }
  return Number.isFinite(step) && step > 0 ? step : DEFAULT_STEP_MS;
}

function finite(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function analyze(rows: BucketRow[], options: AnalysisOptions): Analysis {
  const threshold = Math.min(Math.max(options.threshold, 0), 1);
  const minRequests = Math.max(1, Math.floor(options.minRequests));
  const valid = rows.filter((r) => Number.isFinite(r.time) && r.endpoint !== '');
  const months = options.months && options.months > 0 ? Math.floor(options.months) : undefined;
  const stepMs = months
    ? months * 30.44 * 86_400_000
    : options.stepMs && options.stepMs > 0
      ? options.stepMs
      : inferStepMs(valid.map((r) => r.time));
  const bucketEnd = (t: number) => (months ? addMonthsUtc(t, months) : t + stepMs);

  // Merge duplicate (time, endpoint) rows, e.g. when the query was grouped by another column too.
  const byEndpoint = new Map<string, Map<number, { requests: number; errors: number }>>();
  for (const r of valid) {
    const series = byEndpoint.get(r.endpoint) ?? new Map();
    byEndpoint.set(r.endpoint, series);
    const b = series.get(r.time) ?? { requests: 0, errors: 0 };
    b.requests += finite(r.requests);
    b.errors += finite(r.errors);
    series.set(r.time, b);
  }

  const endpoints: EndpointSummary[] = [];
  for (const [endpoint, series] of byEndpoint) {
    const buckets: Bucket[] = [...series.entries()]
      .sort(([a], [b]) => a - b)
      .map(([time, { requests, errors }]) => {
        // An error count above the request count is a query mistake; never report more than 100%.
        const e = Math.min(errors, requests);
        const ratio = requests > 0 ? e / requests : null;
        const sparse = requests > 0 && requests < minRequests;
        return { time, requests, errors: e, ratio, sparse, breach: !sparse && ratio !== null && ratio > threshold };
      });

    const incidents: Incident[] = [];
    let open: Incident | null = null;
    for (const b of buckets) {
      if (!b.breach) {
        open = null;
        continue;
      }
      if (open && b.time === open.end) {
        open.end = bucketEnd(b.time);
        open.buckets += 1;
        open.requests += b.requests;
        open.errors += b.errors;
        open.ratio = open.errors / open.requests;
        if (b.ratio! > open.peak) {
          open.peak = b.ratio!;
          open.peakTime = b.time;
        }
      } else {
        open = {
          endpoint,
          start: b.time,
          end: bucketEnd(b.time),
          buckets: 1,
          requests: b.requests,
          errors: b.errors,
          ratio: b.ratio!,
          peak: b.ratio!,
          peakTime: b.time,
        };
        incidents.push(open);
      }
    }

    const requests = buckets.reduce((s, b) => s + b.requests, 0);
    const errors = buckets.reduce((s, b) => s + b.errors, 0);
    const judged = buckets.some((b) => b.requests >= minRequests);
    const status: EndpointStatus =
      requests === 0 ? 'idle' : incidents.length ? 'breach' : judged ? 'ok' : 'sparse';
    endpoints.push({ endpoint, status, requests, errors, ratio: requests ? errors / requests : null, buckets, incidents });
  }

  const rank: Record<EndpointStatus, number> = { breach: 0, ok: 1, sparse: 2, idle: 3 };
  const worst = (e: EndpointSummary) => Math.max(0, ...e.incidents.map((i) => i.peak));
  endpoints.sort(
    (a, b) =>
      rank[a.status] - rank[b.status] ||
      worst(b) - worst(a) ||
      b.requests - a.requests ||
      a.endpoint.localeCompare(b.endpoint),
  );

  const times = valid.map((r) => r.time);
  const incidents = endpoints.flatMap((e) => e.incidents).sort((a, b) => a.start - b.start || b.peak - a.peak);
  return {
    stepMs,
    months,
    from: times.length ? Math.min(...times) : null,
    to: times.length ? bucketEnd(Math.max(...times)) : null,
    endpoints,
    incidents,
  };
}
