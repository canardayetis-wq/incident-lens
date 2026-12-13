// Can Arda Yetiş
// Minimal Prometheus text-format metrics for the proxy (see docs/ARCHITECTURE.md).

export const BUCKETS = [
  0.005,
  0.01,
  0.025,
  0.05,
  0.1,
  0.25,
  0.5,
  1,
  2.5,
  5,
  10,
];

const ROUTES: Array<[RegExp, string]> = [
  [/^\/api\/tasks\/?$/, "/api/tasks"],
  [/^\/api\/tasks\/[^/]+\/attachment\/?$/, "/api/tasks/{id}/attachment"],
  [/^\/api\/tasks\/[^/]+\/?$/, "/api/tasks/{id}"],
  [/^\/auth\/register\/?$/, "/auth/register"],
  [/^\/auth\/login\/?$/, "/auth/login"],
  [/^\/health\/?$/, "/health"],
];

/** Map a request path to a bounded route label so ids never become label values. */
export function routeOf(path: string): string {
  for (const [re, route] of ROUTES) if (re.test(path)) return route;
  return "other";
}

/** Error statuses the proxy or a fault can answer. Their request series start at 0, see observe(). */
const ERROR_STATUSES = ["500", "502", "503"];

type Hist = { buckets: number[]; sum: number; count: number };

export class Metrics {
  #requests = new Map<string, number>();
  #durations = new Map<string, Hist>();
  #errors = new Map<string, number>();

  observe(method: string, route: string, status: number, seconds: number) {
    // Error series start at 0 with the first request on a route. A series that first appears
    // with a value loses its first increase in rate(), so req would be too low during an
    // incident and the error ratio could pass 100%.
    for (const s of ERROR_STATUSES) {
      const k = JSON.stringify([method, route, s]);
      if (!this.#requests.has(k)) this.#requests.set(k, 0);
    }
    const rk = JSON.stringify([method, route, String(status)]);
    this.#requests.set(rk, (this.#requests.get(rk) ?? 0) + 1);
    const dk = JSON.stringify([method, route]);
    // The 5xx counter starts at 0 for the same reason.
    this.#errors.set(dk, (this.#errors.get(dk) ?? 0) + (status >= 500 ? 1 : 0));
    let h = this.#durations.get(dk);
    if (!h) {
      h = { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
      this.#durations.set(dk, h);
    }
    BUCKETS.forEach((le, i) => {
      if (seconds <= le) h!.buckets[i]++;
    });
    h.sum += seconds;
    h.count++;
  }

  render(): string {
    const out: string[] = [
      "# HELP tasks_http_requests_total HTTP requests through the proxy.",
      "# TYPE tasks_http_requests_total counter",
    ];
    for (const [k, v] of this.#requests) {
      const [method, route, status] = JSON.parse(k);
      out.push(
        `tasks_http_requests_total{method="${method}",route="${route}",status="${status}"} ${v}`,
      );
    }
    out.push(
      "# HELP tasks_http_errors_total 5xx responses, zero from the first request on a route.",
      "# TYPE tasks_http_errors_total counter",
    );
    for (const [k, v] of this.#errors) {
      const [method, route] = JSON.parse(k);
      out.push(
        `tasks_http_errors_total{method="${method}",route="${route}"} ${v}`,
      );
    }
    out.push(
      "# HELP tasks_http_request_duration_seconds Request duration seen by the proxy.",
      "# TYPE tasks_http_request_duration_seconds histogram",
    );
    for (const [k, h] of this.#durations) {
      const [method, route] = JSON.parse(k);
      const l = `method="${method}",route="${route}"`;
      BUCKETS.forEach((le, i) => {
        out.push(
          `tasks_http_request_duration_seconds_bucket{${l},le="${le}"} ${
            h.buckets[i]
          }`,
        );
      });
      out.push(
        `tasks_http_request_duration_seconds_bucket{${l},le="+Inf"} ${h.count}`,
      );
      out.push(`tasks_http_request_duration_seconds_sum{${l}} ${h.sum}`);
      out.push(`tasks_http_request_duration_seconds_count{${l}} ${h.count}`);
    }
    return out.join("\n") + "\n";
  }
}
