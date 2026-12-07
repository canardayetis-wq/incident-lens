# Incident Lens

MIS 233 Final Project · Can Arda Yetiş

Incident Lens is a Grafana panel plugin (`canardayetis-incidentlens-panel`, version 1.2.6) for investigating incidents in a small Tasks API. It works in four steps:

1. Compare the selected time window with the preceding one, per endpoint, and flag threshold breaches.
2. Select the relevant Grafana evidence with stable IDs.
3. Ask a model for findings that must cite that evidence; the panel checks every finding.
4. Show each accepted finding on its chart, along with the total token usage.

The research question is whether incident-specific evidence needs fewer model tokens than raw data, without losing detection accuracy.

**Result (measured separately, see [Benchmark results](#benchmark-results)):** selected evidence used **17,469** tokens against raw data's **50,395**, **65.3% fewer**. Both passed **3 of 4** controlled scenarios. All three methods failed db-slowdown on a validator rule, and that failure is kept in the results.

## Repository contents

| Item | Path |
|---|---|
| Plugin source, `plugin.json`, build scripts | `plugin/` (`src/plugin.json`, `package.json` scripts, `.config/` webpack and Jest setup) |
| Local stack (Grafana, Prometheus, Tasks API, proxies) | `stack/`, `demo-api/`, `proxy/`, `ai-proxy/` |
| Incident scripts | `scripts/` |
| Benchmark runner, scorer, expected results | `bench/`, `eval/`, `fixtures/` |
| Measured benchmark results | [docs/RESULTS.md](docs/RESULTS.md); run records in `runs/bench/` |
| Design and contracts | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/EVIDENCE.md](docs/EVIDENCE.md), [docs/EVALUATION.md](docs/EVALUATION.md) |

The demo video and screenshots are part of the course submission and are not in this repository. Account fields were removed from the benchmark records (`subscriptionType` is `null`); token usage, timings and hashes are unchanged.

## Setup and run

Requirements:
- Docker with Compose; that is all you need to run the panel.
- Deno 2.x, to generate an incident and run the Deno tests.
- Node 24 with npm, only to build or test the plugin outside Docker.

### 1. Start the stack

```bash
cd stack
docker compose up -d --build
```

The first build installs the plugin's npm packages and builds the panel inside the Grafana image (`stack/grafana/Dockerfile`), so no prebuilt `plugin/dist` is needed. It takes a few minutes.

Open http://localhost:3000. Grafana runs with anonymous admin access on localhost only. The home dashboard is "Incident Lens · Tasks API", and the panel header shows **Incident Lens · Can Arda Yetiş**.

| Service | Address | Role |
|---|---|---|
| Grafana 13.2.4 | http://localhost:3000 | dashboard with the panel |
| Proxy | http://localhost:8080 | Tasks API traffic goes through it |
| Proxy admin | http://localhost:9091 | `/metrics` for Prometheus, `/__chaos` for controlled faults |
| Prometheus 3.5.0 | http://localhost:9090 | scrapes the proxy every 15 s |
| ai-proxy | http://localhost:8787 | `/investigate` for the panel's AI findings, `/health` |

The Tasks API is a snapshot of the author's Assignment 5 (`demo-api/`, see `demo-api/SOURCE.md`). It exports no metrics, so a small proxy in front of it counts requests, errors and latency per route (`proxy/`).

### 2. Generate an incident

A fresh stack has no traffic. From the project root:

```bash
deno run -A scripts/demo-post-failure.ts 180 120 60
```

This runs for 6 minutes:
- 180 s of steady traffic;
- `POST /api/tasks` returns HTTP 500 for 120 s;
- 60 s of recovery.

**The failure is injected by the proxy, not raised inside the Tasks API.** The fault is cleared in a `finally` block and also expires on its own, so an interrupted run cannot leave it on. The script writes `runs/<run-id>.json` with the onset and resolution times.

The benchmark scenarios use `deno run -A scripts/scenario.ts <error-spike|traffic-surge|db-slowdown|normal>`. Each takes 12 minutes, because it has a 540 s baseline. The database slowdown is simulated by a 900 ms proxy delay on the read routes.

### 3. Investigate

1. Set an **absolute** time range that lies inside the run's traffic. Take the fault times from the run record `runs/<run-id>.json`: `window` is the traffic period, and `expected.onset` / `expected.resolved` are the fault. For the command above, use 2 minutes before the onset to 1 minute after the resolution.
   - On a fresh stack, a range that starts before the traffic shows "partial" metrics and "insufficient evidence" instead of a breach. The panel does not judge a window it cannot fully see.
   - "No baseline" on the cards only means the stack was idle before the run; the breach is still flagged.
2. The panel picks the worst endpoint, or choose `POST /api/tasks`.
3. Click **Investigate (mock)**. The result is labelled "MOCK provider · estimated tokens" and lists the accepted finding with its cited evidence.
4. Click **Show on chart** to highlight the finding's interval, or **Zoom** to set the dashboard to it.

To stop the stack: `cd stack && docker compose down`.

## Panel features

- The header always shows the student name (`plugin/src/student.ts`).
- An endpoint picker and an "All endpoints" table. Clicking a row selects that endpoint.
- Cards for requests/s, error ratio and p95 latency. Each compares the window with the preceding window of equal length (PromQL `offset $__range`) and is marked when it breaches a threshold.
- Three charts: the current window as solid lines, the preceding one dashed, and threshold lines on error ratio and p95. Dragging across a chart zooms the dashboard time range.
- Thresholds, the default endpoint, the evidence method and the AI mode are panel options (Edit → Incident Lens options).
- No data, too few points, sparse traffic and a missing baseline are reported explicitly instead of as false breaches.
- **AI investigation:**
  - The panel builds an evidence document from its Grafana data frames in the browser (`plugin/src/evidence/`) and sends it to the local ai-proxy, which adds the fixed instructions and output schema.
  - Every number, endpoint, metric and time range in the answer is checked against the evidence that was sent (`validate.ts`). A finding that fails is shown as rejected with its reason.
  - The model may ask for one scoped follow-up with per-sample data.
  - Token totals cover all calls; MOCK totals are labelled as estimates.

## AI provider

The default is **MOCK**: a deterministic answer built from the breach lines in the evidence, with estimated token counts. It needs no credential and calls no model. The demo and screenshots use MOCK mode.

**Live** mode uses Claude Opus 5.5 through the official SDK in the ai-proxy, so the credential never reaches the browser:
1. Export `ANTHROPIC_API_KEY` in your own shell before `docker compose up -d ai-proxy`.
2. Set the panel option *AI mode* to `live`.

Without a credential, live calls answer 503. Calls are logged to `runs/ai-calls.jsonl` (usage, latency and evidence hash; never the key or the evidence text).

## Benchmark results

**Measured with a Claude subscription in the terminal, separately from the Grafana demo.** `bench/` runs the panel's own evidence selection, validation and follow-up code against `claude-opus-5-5` (effort medium) through `claude -p`, on Grafana snapshots of four controlled incidents. Every run uses the same prompt and schema. `eval/score.ts` scores each run against the expected results pinned in `fixtures/scenarios.json`.

| Method | Quality pass | Calls | Cache write | Cache read | Output | **Total tokens** |
|---|---|---|---|---|---|---|
| raw query series | **3 of 4** | 4 | 41,817 | 5,127 | 3,443 | **50,395** |
| fixed summary | 2 of 4 | 7 | 26,041 | 11,963 | 6,091 | **44,109** |
| selected evidence | **3 of 4** | 4 | 7,481 | 6,836 | 3,144 | **17,469** |

Totals include cache writes and reads. Uncached input was 8, 14 and 8 tokens.

| Scenario | raw | summary | selected |
|---|---|---|---|
| error-spike (HTTP 500 on `POST /api/tasks`) | 12,421 · pass | 12,793 · fail | 4,442 · pass |
| traffic-surge (6× `GET /api/tasks`) | 12,897 · pass | 13,213 · pass | 4,256 · pass |
| db-slowdown (900 ms delay on read routes) | 12,427 · **fail** | 13,457 · **fail** | 4,853 · **fail** |
| normal (nothing injected) | 12,650 · pass | 4,646 · pass | 3,918 · pass |

**The db-slowdown failure is a validator result, not a detection miss.** All three methods detected both slow routes (`GET /api/tasks` and `GET /api/tasks/{id}`, p95 about 975 ms), and every accepted finding had the exact onset. The validator then rejected findings that cited **correct previous-window values**, such as "the previous window's max was 21 ms", for two reasons:
- a "max" in a sentence must be a maximum inside the finding's own range;
- a raw previous-window series offers only its mean as a baseline value.

The rules were fixed before the runs and the failure is reported as recorded. Summary's error-spike failure has a different cause: one number in a list was read against the wrong time.

There was one run per scenario and method, with simulated faults; the results support no claim beyond these snapshots. Details, run paths and limits are in [docs/RESULTS.md](docs/RESULTS.md).

To rescore a run (no model call):

```bash
deno run --config bench/deno.json --allow-read eval/score.ts runs/bench/traffic-surge-2026-12-05T22-40-50-363Z/2026-12-06T16-35-40-972Z
```

To re-validate a run's saved answers with the current validator (no model call):

```bash
cd bench && deno task bench replay --run runs/bench/error-spike-2026-12-05T22-28-51-591Z/2026-12-06T16-21-54-856Z
```

`deno task bench run --snapshot <path> --live` makes new subscription-backed calls. It needs `claude` signed in through claude.ai, and it refuses when an API key is set.

## Rubric checklist

Each claim links to its evidence and to the steps a grader can follow to check it.

| Rubric item | Claim | Evidence | How to verify |
|---|---|---|---|
| Plugin builds, loads, shows the name (90%) | Builds with the create-plugin toolchain and loads in Grafana 13.2.4; the header shows "Can Arda Yetiş" | `plugin/`, `plugin/src/student.ts` | `cd plugin && npm ci && npm run build`, or `cd stack && docker compose up -d --build`. Then `docker compose logs grafana \| grep "Plugin registered"` and open http://localhost:3000. |
| README and 1–2 minute demo (10%) | This README; a 95 s captioned demo | The video is submitted with the course submission, not stored here | Play the video. The Grafana part is labelled MOCK; the token table is labelled as the separate measured benchmark. |
| Panel operations (bonus 1–15) | Endpoint picker and table selection, window-vs-baseline cards, three comparison charts with thresholds, drag-to-zoom, Show on chart highlight, Zoom to finding, panel options, explicit no-data, sparse and baseline states | `plugin/src/components/`, `plugin/src/analysis/` | Generate an incident (Setup step 2), then click a table row, drag across a chart, click Investigate, Show on chart and Zoom. |
| AI using Grafana data (bonus 1–10) | The panel turns its Grafana frames into cited evidence in the browser, validates every finding against it, and links accepted findings to the chart. The model call goes through the local ai-proxy, so the credential stays out of the browser. | `plugin/src/evidence/` (`select.ts`, `validate.ts`, `followUp.ts`, `investigate.ts`), `ai-proxy/`, [EVIDENCE.md](docs/EVIDENCE.md) | Click Investigate (mock). Check that the finding's cited IDs and values match the evidence. `npx jest src/evidence` runs 126 validation tests. |
| Qualitative bonus (originality, research value) | A measured token-budget experiment: three evidence methods, one model, four controlled incidents with pinned expected results and an automatic scorer, failures included | [RESULTS.md](docs/RESULTS.md), [EVALUATION.md](docs/EVALUATION.md), `bench/`, `eval/`, `fixtures/`, `runs/bench/` | Rescore any run with `eval/score.ts` (command above). The totals match the tables. |
| Tests (bonus 1) | 191 Jest tests for the plugin; Deno tests for the proxy and scripts (11), ai-proxy (8), benchmark runner (28) and scorer (2) | `plugin/src/**/*.test.ts*`, `proxy/proxy_test.ts`, `scripts/*_test.ts`, `ai-proxy/handler_test.ts`, `bench/runner_test.ts`, `eval/score_test.ts` | Run the commands under [Develop and test](#develop-and-test). |
| Data source usage and operations | Prometheus queries per route: request rate, 5xx rate and p95 from histogram buckets, plus the preceding window via `offset $__range`. The metrics come from a custom exporter in the proxy. | `stack/grafana/dashboards/incident-lens.json`, `proxy/metrics.ts`, [ARCHITECTURE.md](docs/ARCHITECTURE.md) | Open the panel's queries (Edit), or http://localhost:9091/metrics. |
| Code quality and documentation | TypeScript with typecheck and ESLint clean; contracts and decisions documented; changelog per release | `docs/`, [CHANGELOG](plugin/CHANGELOG.md) | `cd plugin && npm run typecheck && npm run lint` |
| Public GitHub repository (bonus 1) | This repository | https://github.com/canardayetis-wq/incident-lens | Open the link without signing in. |
| YouTube demo (bonus 1) | Not claimed | – | – |
| Not claimed | Custom data source, WebSocket live data, extra panels, Superset | – | – |

## Develop and test

```bash
cd plugin && npm ci && npm run typecheck && npm run lint && npm run test:ci && npm run build
```

```bash
deno test proxy/ scripts/
```

```bash
cd ai-proxy && deno check main.ts && deno test --allow-env
```

```bash
cd bench && deno task test
```

```bash
deno test --config bench/deno.json -A eval/score_test.ts
```

`test:ci` uses `--forceExit`, because Jest otherwise hangs on a React scheduler handle under Node 24.

To release a changed panel:
1. Bump the version: `cd plugin && npm version <x.y.z> --no-git-tag-version`, and add a line to `plugin/CHANGELOG.md`.
2. Rebuild: `cd stack && docker compose up -d --build grafana`.

Grafana loads `module.js?_cache=<version>`, so without a bump, browsers keep the old bundle.

## Limitations

- The incidents are simulated by a proxy in front of the Tasks API, and the slowdown is a proxy delay, not a real database.
- The demo uses MOCK mode. Live mode in the panel was not exercised with a credential. The measured results come from the terminal benchmark, which uses the same evidence and validation code.
- The validator is deliberately strict. It rejected correct previous-window values in db-slowdown and an ambiguous number list in one summary answer.
- Grafana runs with anonymous admin access for local use only.
