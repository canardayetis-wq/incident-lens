import { DataFrame } from '@grafana/data';
import { LiveMeta, RequestEvent } from '../datasource/types';

/** Pure functions between the data frames and the panel. No React, no clock. */

export type LiveEvent = Omit<RequestEvent, 'seq' | 'injected'>;

const FIELDS = ['time', 'method', 'route', 'status', 'durationMs'] as const;

export interface LiveData {
  events: LiveEvent[];
  meta: LiveMeta;
  refId?: string;
  /** Live queries that are not shown. Two of them can hold the same request, so they are never added up. */
  ignored: number;
}

/** The first live query of the panel. Null without one: stored rows do not say how complete they are. */
export function readLive(series: DataFrame[]): LiveData | null {
  const usable = series.filter(
    (f) => f.meta?.custom?.live && FIELDS.every((name) => f.fields.some((field) => field.name === name))
  );
  const frame = usable[0];
  if (!frame) {
    return null;
  }
  const [time, method, route, status, durationMs] = FIELDS.map(
    (name) => frame.fields.find((f) => f.name === name)!.values
  );
  return {
    events: Array.from({ length: frame.length }, (_, i) => ({
      time: time[i],
      method: method[i],
      route: route[i],
      status: status[i],
      durationMs: durationMs[i],
    })),
    meta: frame.meta!.custom!.live,
    refId: frame.refId,
    ignored: usable.length - 1,
  };
}

export const endpointOf = (e: Pick<LiveEvent, 'method' | 'route'>) => `${e.method} ${e.route}`;
export const isError = (e: Pick<LiveEvent, 'status'>) => e.status >= 500;

export interface Bar {
  from: number;
  ok: number;
  errors: number;
}

export interface EndpointRow {
  endpoint: string;
  requests: number;
  errors: number;
  p95Ms: number;
}

export interface WindowSummary {
  requests: number;
  errors: number;
  /** Null without requests: 0 of 0 is not 0%. */
  errorRatio: number | null;
  p95Ms: number | null;
  /** Null until a second is covered: one request in the first 50 ms is not 20 requests/s. */
  perSecond: number | null;
  /** How much of the window the events cover. Less than the window right after a start or a gap. */
  coveredSec: number;
  firstError?: number;
  bars: Bar[];
  endpoints: EndpointRow[];
}

const BARS = 60;

function p95(events: LiveEvent[]): number | null {
  if (events.length === 0) {
    return null;
  }
  const sorted = events.map((e) => e.durationMs).sort((a, b) => a - b);
  return sorted[Math.ceil(0.95 * sorted.length) - 1];
}

/**
 * The window (now - windowSec, now]. Events before `since` are incomplete, so nothing is computed
 * from them, and the request rate is averaged over the covered part only.
 */
export function summarize(events: LiveEvent[], now: number, windowSec: number, since = 0): WindowSummary {
  const start = now - windowSec * 1000;
  const inWindow = events.filter((e) => e.time > start && e.time >= since && e.time <= now);
  const errors = inWindow.filter(isError);
  // Bars start at whole multiples of their length, so a request stays in its bar while the window moves.
  // The window therefore cuts into the first and the last of BARS + 1 bars.
  const barMs = (windowSec * 1000) / BARS;
  const firstBar = Math.floor(start / barMs) * barMs;
  const bars: Bar[] = Array.from({ length: BARS + 1 }, (_, i) => ({ from: firstBar + i * barMs, ok: 0, errors: 0 }));
  for (const e of inWindow) {
    const bar = bars[Math.floor((e.time - firstBar) / barMs)];
    isError(e) ? bar.errors++ : bar.ok++;
  }

  const byEndpoint = new Map<string, LiveEvent[]>();
  for (const e of inWindow) {
    const key = endpointOf(e);
    const list = byEndpoint.get(key);
    list ? list.push(e) : byEndpoint.set(key, [e]);
  }
  const endpoints = [...byEndpoint].map(([endpoint, list]) => ({
    endpoint,
    requests: list.length,
    errors: list.filter(isError).length,
    p95Ms: p95(list)!,
  }));
  endpoints.sort((a, b) => b.errors - a.errors || b.requests - a.requests || a.endpoint.localeCompare(b.endpoint));

  const coveredSec = Math.max(0, (now - Math.max(start, since)) / 1000);
  return {
    requests: inWindow.length,
    errors: errors.length,
    errorRatio: inWindow.length ? errors.length / inWindow.length : null,
    p95Ms: p95(inWindow),
    perSecond: coveredSec >= 1 ? inWindow.length / coveredSec : null,
    coveredSec,
    firstError: errors[0]?.time,
    bars,
    endpoints,
  };
}

/**
 * A time range that shows an error burst in Incident Lens: some normal traffic before it, and at
 * least 3 minutes, because Prometheus has one sample every 15 s.
 */
export function burstRange(firstError: number, now: number): { from: number; to: number } {
  return { from: Math.min(firstError - 60_000, now - 180_000), to: now };
}
