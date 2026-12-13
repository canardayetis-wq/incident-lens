// Can Arda Yetiş
// In-memory history of the requests the proxy served, and the queries over it (docs/DATASOURCE.md).
// It stores route templates, never real paths, ids, query strings, headers or bodies.

export interface RequestEvent {
  /** Position in this process's history, from 1. Lets a reconnecting client resume without a gap. */
  seq: number;
  /** When the response was ready, ms epoch. */
  time: number;
  method: string;
  route: string;
  status: number;
  durationMs: number;
  /** A controlled fault (docs/ARCHITECTURE.md) answered or delayed this request. */
  injected: boolean;
}

/** A request the API refuses, with the parameter at fault. Sent to the client as HTTP 400. */
export class BadRequest extends Error {
  constructor(readonly field: string, message: string) {
    super(message);
  }
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

export class EventStore {
  readonly epoch = crypto.randomUUID();
  readonly startedAt: number;
  #events: RequestEvent[] = [];
  #seq = 0;
  /** Time of the newest event that was dropped. Others of the same millisecond may be gone too. */
  #evictedAt?: number;
  #listeners = new Set<(e: RequestEvent) => void>();

  constructor(readonly capacity = 50_000, readonly now: () => number = Date.now) {
    this.startedAt = now();
  }

  record(e: Omit<RequestEvent, "seq" | "time">): RequestEvent {
    const event: RequestEvent = {
      ...e,
      // Clients choose the method, so an unknown one must not become a new label value.
      method: METHODS.includes(e.method) ? e.method : "OTHER",
      seq: ++this.#seq,
      // Never earlier than the previous event, so the history stays sorted if the clock steps back.
      time: Math.max(this.now(), this.#events.at(-1)?.time ?? 0),
    };
    this.#events.push(event);
    // Drop a tenth at a time, so a full store does not shift the whole array on every request.
    if (this.#events.length > this.capacity) {
      this.#evictedAt = this.#events.splice(0, Math.max(1, Math.floor(this.capacity / 10))).at(-1)!.time;
    }
    for (const listener of this.#listeners) listener(event);
    return event;
  }

  subscribe(listener: (e: RequestEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  get lastSeq() {
    return this.#seq;
  }

  get size() {
    return this.#events.length;
  }

  /** The history is complete from this time on. Before it, "no requests" is unknown, not zero. */
  get since(): number {
    return this.#evictedAt === undefined ? this.startedAt : this.#evictedAt + 1;
  }

  /** Events with from <= time < to, oldest first. */
  range(from: number, to: number): RequestEvent[] {
    return this.#events.slice(this.#lowerBound("time", from), this.#lowerBound("time", to));
  }

  /** Events after `seq`, oldest first. */
  after(seq: number): RequestEvent[] {
    return this.#events.slice(this.#lowerBound("seq", seq + 1));
  }

  endpoints(): Array<{ method: string; route: string; count: number }> {
    const counts = new Map<string, { method: string; route: string; count: number }>();
    for (const { method, route } of this.#events) {
      const key = `${method} ${route}`;
      const entry = counts.get(key) ?? { method, route, count: 0 };
      entry.count++;
      counts.set(key, entry);
    }
    return [...counts.values()].sort((a, b) =>
      a.route.localeCompare(b.route) || a.method.localeCompare(b.method)
    );
  }

  #lowerBound(key: "time" | "seq", value: number): number {
    let lo = 0;
    let hi = this.#events.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.#events[mid][key] < value) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
}

// ---------------------------------------------------------------- parameters

export interface Filter {
  methods?: string[];
  routes?: string[];
  /** "5xx" or an exact code such as "404". Absent: every status. */
  status?: string;
  minMs?: number;
}

const list = (v: string | null) => v?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];

export function intParam(
  params: URLSearchParams,
  field: string,
  { min, max, fallback }: { min: number; max: number; fallback?: number },
): number {
  const raw = params.get(field);
  if (raw === null || raw === "") {
    if (fallback !== undefined) return fallback;
    throw new BadRequest(field, `${field} is required`);
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new BadRequest(field, `${field} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

export function oneOf<T extends string>(
  params: URLSearchParams,
  field: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const raw = params.get(field) || fallback;
  if (!(allowed as readonly string[]).includes(raw)) {
    throw new BadRequest(field, `${field} must be one of: ${allowed.join(", ")}`);
  }
  return raw as T;
}

export function parseFilter(params: URLSearchParams): Filter {
  const filter: Filter = {};
  const methods = list(params.get("method")).map((m) => m.toUpperCase());
  for (const m of methods) {
    if (m !== "OTHER" && !METHODS.includes(m)) {
      throw new BadRequest("method", `method must be one of: ${METHODS.join(", ")}, OTHER`);
    }
  }
  if (methods.length) filter.methods = methods;

  const routes = list(params.get("route"));
  for (const r of routes) {
    if (r !== "other" && !r.startsWith("/")) {
      throw new BadRequest("route", 'route must be a route template such as /api/tasks, or "other"');
    }
  }
  if (routes.length) filter.routes = routes;

  const status = params.get("status");
  if (status && status !== "all") {
    if (!/^[1-5](xx|\d\d)$/.test(status)) {
      throw new BadRequest("status", "status must be all, a class such as 5xx, or a code such as 404");
    }
    filter.status = status;
  }
  const minMs = intParam(params, "minMs", { min: 0, max: 600_000, fallback: 0 });
  if (minMs > 0) filter.minMs = minMs;
  return filter;
}

export function matches(e: RequestEvent, f: Filter): boolean {
  if (f.methods && !f.methods.includes(e.method)) return false;
  if (f.routes && !f.routes.includes(e.route)) return false;
  if (f.status) {
    const code = String(e.status);
    if (f.status.endsWith("xx") ? code[0] !== f.status[0] : code !== f.status) return false;
  }
  return f.minMs === undefined || e.durationMs >= f.minMs;
}

export function parseRange(params: URLSearchParams): { from: number; to: number } {
  const bounds = { min: 0, max: 8_640_000_000_000_000 };
  const from = intParam(params, "from", bounds);
  const to = intParam(params, "to", bounds);
  if (from >= to) throw new BadRequest("from", "from must be before to");
  return { from, to };
}

// ---------------------------------------------------------------- time series

export const METRICS = ["count", "rate", "errors", "errorRatio", "avgMs", "p50Ms", "p95Ms", "maxMs"] as const;
export type Metric = typeof METRICS[number];
export const GROUPS = ["none", "endpoint", "method", "route", "status"] as const;
export type GroupBy = typeof GROUPS[number];
export const MAX_POINTS = 5_000;

export interface SeriesQuery {
  from: number;
  to: number;
  step: number;
  metric: Metric;
  groupBy: GroupBy;
  filter: Filter;
}

export function parseSeries(params: URLSearchParams): SeriesQuery {
  const { from, to } = parseRange(params);
  const step = intParam(params, "step", { min: 1_000, max: 86_400_000, fallback: 15_000 });
  if ((to - from) / step > MAX_POINTS) {
    throw new BadRequest("step", `step is too small: at most ${MAX_POINTS} points per series`);
  }
  const metric = oneOf(params, "metric", METRICS, "rate");
  const groupBy = oneOf(params, "groupBy", GROUPS, "endpoint");
  const filter = parseFilter(params);
  // The ratio needs every status in its denominator, otherwise it is always 0 or 1.
  if (metric === "errorRatio" && (filter.status || groupBy === "status")) {
    throw new BadRequest("metric", "errorRatio needs every status: remove the status filter or grouping");
  }
  return { from, to, step, metric, groupBy, filter };
}

/** Nearest-rank percentile of the measured durations, so the result is always a real measurement. */
export function percentile(sorted: number[], q: number): number {
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
}

function measure(metric: Metric, events: RequestEvent[], stepMs: number): number | null {
  const n = events.length;
  switch (metric) {
    case "count":
      return n;
    case "rate":
      return n / (stepMs / 1000);
    case "errors":
      return events.filter((e) => e.status >= 500).length;
  }
  // A ratio or a duration is undefined without requests.
  if (n === 0) return null;
  if (metric === "errorRatio") return events.filter((e) => e.status >= 500).length / n;
  const durations = events.map((e) => e.durationMs).sort((a, b) => a - b);
  switch (metric) {
    case "avgMs":
      return durations.reduce((a, b) => a + b, 0) / n;
    case "p50Ms":
      return percentile(durations, 0.5);
    case "p95Ms":
      return percentile(durations, 0.95);
    case "maxMs":
      return durations[n - 1];
  }
}

function labelsOf(e: RequestEvent, groupBy: GroupBy): Record<string, string> {
  switch (groupBy) {
    case "none":
      return {};
    case "endpoint":
      return { method: e.method, route: e.route };
    case "method":
      return { method: e.method };
    case "route":
      return { route: e.route };
    case "status":
      return { status: String(e.status) };
  }
}

export interface Series {
  labels: Record<string, string>;
  /** One value per entry of `times`. */
  values: Array<number | null>;
}

/**
 * Steps that lie completely inside [from, to) and are already over, stamped with their start time.
 * A step that began before the history did has the value null, because its requests are unknown.
 */
export function querySeries(store: EventStore, q: SeriesQuery): { times: number[]; series: Series[] } {
  const { step } = q;
  const start = Math.ceil(q.from / step) * step;
  const end = Math.min(q.to, store.now());
  const times: number[] = [];
  for (let t = start; t + step <= end; t += step) times.push(t);

  const groups = new Map<string, { labels: Record<string, string>; buckets: RequestEvent[][] }>();
  const groupFor = (labels: Record<string, string>) => {
    const key = JSON.stringify(labels);
    let g = groups.get(key);
    if (!g) groups.set(key, g = { labels, buckets: times.map(() => []) });
    return g;
  };
  if (q.groupBy === "none") groupFor({});
  if (times.length) {
    for (const e of store.range(start, start + times.length * step)) {
      if (matches(e, q.filter)) {
        groupFor(labelsOf(e, q.groupBy)).buckets[Math.floor((e.time - start) / step)].push(e);
      }
    }
  }
  const since = store.since;
  const series = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, g]) => ({
    labels: g.labels,
    values: g.buckets.map((events, i) => times[i] < since ? null : measure(q.metric, events, step)),
  }));
  return { times, series };
}

// ---------------------------------------------------------------- request table

export const MAX_ROWS = 5_000;

export interface RowsQuery {
  from: number;
  to: number;
  limit: number;
  order: "newest" | "slowest";
  filter: Filter;
}

export function parseRows(params: URLSearchParams): RowsQuery {
  return {
    ...parseRange(params),
    limit: intParam(params, "limit", { min: 1, max: MAX_ROWS, fallback: 200 }),
    order: oneOf(params, "order", ["newest", "slowest"] as const, "newest"),
    filter: parseFilter(params),
  };
}

export function queryRows(store: EventStore, q: RowsQuery): { matched: number; rows: RequestEvent[] } {
  const found = store.range(q.from, q.to).filter((e) => matches(e, q.filter)).reverse();
  if (q.order === "slowest") found.sort((a, b) => b.durationMs - a.durationMs);
  return { matched: found.length, rows: found.slice(0, q.limit) };
}
