# Architecture and data contract

## Components

| Path | Role |
|------|------|
| `stack/` | Docker Compose for Grafana, Prometheus, Tasks API, metrics proxy. Grafana image with the built plugin. Provisioning. |
| `demo-api/` | Snapshot of the Assignment 5 Tasks API (`src/`, `drizzle/`, `deno.json`, `deno.lock`, `Dockerfile`), so the project starts on its own. |
| `proxy/` | Deno reverse proxy in front of the Tasks API. Records Prometheus metrics and injects controlled faults. `sample-traffic.ts` gives a fresh stack an hour of traffic with a repeating incident; the benchmark does not use it. |
| `proxy/events*.ts` | Read-only history of every request, over REST and WebSocket (1.4.0). Contract: [DATASOURCE.md](DATASOURCE.md). |
| `plugin/src/datasource/`, `plugin/src/live-panel/` | Data source plugin "Tasks API Events" and the second panel plugin "Live Requests" (1.4.0), built with the main plugin. |
| `plugin/` | Grafana panel plugin `canardayetis-incidentlens-panel` ("Incident Lens"). Since 1.3.0 it can also run a small model in the browser on WebGPU (`src/evidence/browser.ts`, WebLLM as an on-demand chunk); that path uses no server. |
| `ai-proxy/` | Deno service, the only component holding a model credential. Fixed system prompt and output schema, mock and live modes, call log `runs/ai-calls.jsonl`. Contract: [EVIDENCE.md](EVIDENCE.md). |
| `superset-plugin/` | Superset chart plugin "Incident Lens" (1.5): error-ratio incidents per endpoint from a SQL dataset, cross-filter, compact layout. Tested with Jest inside a Superset checkout and with Deno (`test/analysis_test.ts`). |
| `superset/` | Optional Compose profile `superset`: Superset 6.1.0 image with the plugin built into its frontend (`Dockerfile`, `install-plugin.mjs`), the loader that copies the request history into SQLite, and provisioning of the dataset, charts and dashboard. See [superset/README.md](../superset/README.md). |
| `scripts/browser-eval/` | Browser-model evaluation (`run.cjs`), layout check (`layout.cjs`) and 1.3.2 fixes check (`fixes-check.cjs`): Playwright drives the real Grafana panel in Chrome, results in `runs/browser-eval/`. |
| `bench/` | Stage 4 benchmark runner: Grafana snapshot, three arms through the panel's evidence code, one isolated `claude -p` call per model request, results in `runs/bench/`. Imports `plugin/src/evidence/` with a small `@grafana/data` shim. Tested with a stub CLI. |
| `scripts/` | Repeatable demo scenarios that write run records to `runs/`. |
| `fixtures/`, `eval/` | Scenario definitions and evaluation scorer. |

Its real route is `POST /api/tasks`. Notes that say `POST /tasks` mean this route.

Versions: Grafana 13.2.4 (matches the plugin's `@grafana/*` 13.2.4 SDK and `grafanaDependency >=13.2.0`), Prometheus 3.5.0, Deno 2.6.3, Node 24, `@grafana/create-plugin` 10.1.0. Grafana runs with anonymous Admin access on localhost only, so no password is needed for local checks.

## Ports (host)

Grafana `3000` · proxy (API traffic) `8080` · proxy admin (`/metrics`, `/__chaos`) `9091` · Prometheus `9090` · ai-proxy `8787` (CORS only for `http://localhost:3000`) · Superset `8088` (profile `superset` only). The Tasks API and the events API (`proxy:9092`) are reachable only inside Compose; Grafana's data source proxy serves the events API to the browser.

## Metrics (from the proxy)

- `tasks_http_requests_total{method, route, status}` — counter. Since 1.4.0 the series for 500, 502 and 503 are exported at 0 from the first request on a route. Before, a new error series lost its first increase in `rate()`, so `req` was too low at the start of an incident and the error ratio could pass 100%.
- `tasks_http_errors_total{method, route}` — 5xx counter. It is exported at 0 from the first request on a route, so the first failure after a baseline scrape shows in `rate()`.
- `tasks_http_request_duration_seconds_bucket{method, route, le}` — histogram (plus `_sum`, `_count`).
- `route` is the normalised template: `/api/tasks`, `/api/tasks/{id}`, `/api/tasks/{id}/attachment`, `/auth/register`, `/auth/login`, `/health`, other paths become `other`.

Detection timing: 15 s scrape plus a 1 m `rate` window. A failure can appear up to about 30 s after its true onset, and the rate stays raised for up to 1 m after it ends. Onset scoring must allow for this.

## Panel queries

Prometheus datasource uid `prometheus`. The `_prev` queries cover the interval of equal length just before the selected one. `offset $__range` shifts them so their timestamps fall in the current window, which lets the panel overlay them directly.

| refId | Meaning | PromQL |
|-------|---------|--------|
| `req` | requests/s | `sum by (method, route) (rate(tasks_http_requests_total[1m]))` |
| `err` | 5xx/s | `sum by (method, route) (rate(tasks_http_errors_total[1m]))` |
| `p95` | p95 latency, s | `histogram_quantile(0.95, sum by (le, method, route) (rate(tasks_http_request_duration_seconds_bucket[1m])))` |
| `req_prev`, `err_prev`, `p95_prev` | same, preceding interval | the same expression with `offset $__range` inside each `rate(...)` selector |

The endpoint key is `"<method> <route>"`, e.g. `POST /api/tasks`.

## Panel (stage 2)

- Pure analysis in `plugin/src/analysis/` (no React): group frames by endpoint and metric, compute per-window summaries, compare with the preceding window, flag threshold breaches. Stage 3 evidence selection reuses these functions.
- Per-window summary per endpoint: mean requests/s, error ratio = Σerr / Σreq over timestamps where both series have a sample, and max p95 in ms. Each metric has an availability: `ok`, `sparse` (< `minPoints` samples), `partial` (samples at < 80% of the timestamps where the metric applies: all request samples for error ratio, request samples with traffic > 0 for p95), `idle` (no requests, so the ratio or latency is undefined) or `missing` (no samples). `MetricSummary` carries `points` and `applicable`, so evidence can state its coverage. Only `ok` values are threshold-tested or usable as AI evidence. Missing or idle values are never shown or used as 0. An observed 0 (traffic, or errors with traffic) is valid.
- Baseline (preceding window) states: `ok`, `none`, `sparse` (< `minPoints` request samples or < 50% of the current window's samples), or `inactive` (< 50% of baseline samples have traffic > 0). Relative comparisons (the traffic breach, "before" values) need `ok`. Absolute error-ratio and p95 breaches on the current window are kept whatever the baseline.
- Endpoint status: `breach`, `ok` (every metric tested, none failed), `idle` (no requests), or `insufficient` (too few samples, or error ratio / p95 untested). `Comparison.untested` lists the metrics that could not be tested.
- Options (panel editor): `endpoint` (default `POST /api/tasks`, blank = auto pick the worst endpoint), `errorRatioThreshold` (default 0.05), `p95ThresholdMs` (default 500), `trafficChangeThreshold` (default 1.0 = +100% vs preceding mean), `minPoints` (default 4).
- States: no series → "No data for the selected time range". Selected endpoint has fewer than `minPoints` points → "Insufficient data". Untested metrics are listed. Baseline not `ok` → the card names the reason, never a 0% change.
- Chart times use the dashboard time zone (`PanelProps.timeZone`). Chart titles show the observed peak of the current window and the scale separately.
- Release: bump `plugin/package.json` `version` for every changed bundle, because Grafana loads `module.js?_cache=<version>`.
- Chart: three stacked small charts (requests/s, error ratio %, p95 ms) for the selected endpoint. Current window is a solid line, preceding window is dashed, and the threshold is a horizontal line. Dragging across a chart zooms the dashboard time range through `onChangeTimeRange`. Stage 3 adds a highlight `{metric, from, to}` for AI findings.

## Controlled faults

`PUT http://localhost:9091/__chaos` with `{"rules":[{"method":"POST","route":"/api/tasks","status":500,"probability":1,"delayMs":0,"ttlSec":150}]}`. `DELETE` clears all rules. A rule with `status` answers with that status without calling the API. A rule with only `delayMs` delays the real call (database-slowdown scenario). `ttlSec` makes the proxy drop the rule by itself, so an interrupted run cannot leave an outage active. Faulted responses are counted like real ones.

`deno run -A scripts/demo-post-failure.ts [baselineSec] [faultSec] [recoverySec]` runs baseline traffic, enables the `POST /api/tasks` fault, then clears it in a `finally` block. It writes `runs/<run-id>.json` with the onset and end timestamps, which become the expected answer for the evaluation.

## Student identity

Configured once in `plugin/src/student.ts` and always visible in the panel header, including the no-data state.
