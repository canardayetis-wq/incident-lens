export interface Point {
  t: number;
  v: number;
}

export type RefId = 'req' | 'err' | 'p95' | 'req_prev' | 'err_prev' | 'p95_prev';

/** endpoint key ("<method> <route>") -> refId -> points sorted by time. */
export type Grouped = Record<string, Partial<Record<string, Point[]>>>;

/**
 * Whether a metric value may be used for threshold tests and AI evidence.
 * - ok: enough samples; `value` is an observation (an observed 0 is a real 0).
 * - sparse: fewer than minPoints samples; `value` is shown but not tested.
 * - partial: enough samples, but they cover less than minMetricCoverage of the timestamps
 *   where the metric applies, so the value does not describe the whole window. Shown, not
 *   tested, never full-window evidence.
 * - idle: no requests in the window, so a ratio or latency is undefined (`value` null).
 * - missing: the series has no samples (`value` null). Never read as 0 or healthy.
 */
export type Availability = 'ok' | 'sparse' | 'partial' | 'idle' | 'missing';

export interface MetricSummary {
  value: number | null;
  /** Samples the value is based on (for error ratio: timestamps with both req and err). */
  points: number;
  /**
   * Timestamps where the metric applies: all request samples for traffic and error ratio,
   * request samples with traffic > 0 for p95 (no latency exists without requests).
   */
  applicable: number;
  availability: Availability;
}

export interface WindowSummary {
  /** Mean requests/s. An observed 0 is valid traffic data. */
  traffic: MetricSummary;
  /** Σerr / Σreq over timestamps where both series have a sample. */
  errorRatio: MetricSummary;
  /** Maximum p95 latency in ms. */
  p95: MetricSummary;
  /** Request-rate samples with a value above 0. */
  activePoints: number;
}

/** Where the query step came from. Only frame, executed and request are trusted. */
export type StepSource = 'frame' | 'executed' | 'request' | 'inferred' | 'unknown';
export interface StepInfo {
  ms: number | null;
  source: StepSource;
}
export const isTrustedStep = (s: StepSource) => s === 'frame' || s === 'executed' || s === 'request';

export interface AnalysisOptions {
  endpoint?: string;
  errorRatioThreshold: number;
  p95ThresholdMs: number;
  trafficChangeThreshold: number;
  minPoints: number;
  /** Baseline needs at least this share of the current window's request samples. Default 0.5. */
  minBaselineCoverage?: number;
  /** Baseline needs at least this share of its request samples above 0. Default 0.5. */
  minBaselineActive?: number;
  /** Error ratio and p95 need samples at this share of their applicable timestamps. Default 0.8. */
  minMetricCoverage?: number;
  /**
   * Query steps expected in a window: floor((to - from) / stepMs) + 1. When set, request
   * traffic needs samples at minMetricCoverage of them, otherwise the whole window is partial.
   */
  expectedPoints?: number;
  /** false: the query step is inferred or unknown, so coverage cannot be verified and no metric is full-window. Undefined means trusted. */
  stepTrusted?: boolean;
}

export const DEFAULT_MIN_BASELINE_COVERAGE = 0.5;
export const DEFAULT_MIN_BASELINE_ACTIVE = 0.5;
export const DEFAULT_MIN_METRIC_COVERAGE = 0.8;

export type BreachMetric = 'errorRatio' | 'p95' | 'traffic';

export interface Breach {
  metric: BreachMetric;
  value: number;
  threshold: number;
  /** Baseline value, only when the baseline is usable for this metric; otherwise null. */
  previous: number | null;
}

/**
 * - ok: usable for comparison.
 * - none: no preceding samples.
 * - sparse: fewer than minPoints samples, or below minBaselineCoverage of the current window.
 * - inactive: most baseline samples have zero traffic (e.g. the stack was idle or restarting).
 */
export type BaselineState = 'ok' | 'none' | 'sparse' | 'inactive';

export interface Comparison {
  endpoint: string;
  current: WindowSummary;
  previous: WindowSummary | null;
  baseline: BaselineState;
  /**
   * - breach: at least one threshold test failed on usable data (absolute findings are kept
   *   even when the baseline or another metric is unavailable).
   * - ok: every metric was usable and no test failed.
   * - idle: enough samples but no requests, so error ratio and latency are undefined.
   * - insufficient: too few request samples, or error ratio / p95 could not be tested.
   */
  status: 'ok' | 'breach' | 'idle' | 'insufficient';
  breaches: Breach[];
  /** Metrics that could not be threshold-tested in the current window. */
  untested: BreachMetric[];
}
