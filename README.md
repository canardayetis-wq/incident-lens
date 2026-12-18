# Incident Lens

MIS 233 Final Project · Can Arda Yetiş

## New in this version (1.5, 18 December): Superset

| New | What you see | Where to check it |
|---|---|---|
| **Superset chart plugin** | "Incident Lens" for Superset 6.1.0, built into Superset's frontend. It finds intervals where an endpoint's error ratio is above a threshold and lists them with request and error counts and a timeline per endpoint. It shows the author's name. Clicking an endpoint cross-filters the dashboard. | http://localhost:8088/superset/dashboard/incident-lens/ (login `admin` / `admin`), [superset-plugin/README.md](superset-plugin/README.md) |
| **Same traffic as Grafana** | A loader copies the proxy's request history into a table that Superset queries | [superset/README.md](superset/README.md) |

![Incident Lens chart in Superset](docs/images/superset-dashboard.png)

**Demo (50 s):** [docs/demo/incident-lens-superset-demo.mp4](docs/demo/incident-lens-superset-demo.mp4) shows the dashboard, the cross-filter, the chart editor and a threshold change in real time.

**Run it:** the main stack first (below), then `cd stack && docker compose --profile superset up -d --build`. The first Superset build takes about 15–25 minutes, because it builds Superset's frontend with the plugin. The Grafana plugins (1.4.0) are unchanged.

## Version 1.4.0 (13 December)

| New | What you see | Where to check it |
|---|---|---|
| **Data source plugin** | "Tasks API Events" queries the proxy's history of requests to the Tasks API over REST, as time series or as a table, with filters, variables and clear errors | [dashboard](http://localhost:3000/d/live-requests), [settings with Save & test](http://localhost:3000/connections/datasources/edit/tasks-events) |
| **WebSocket live data** | Requests appear as they happen. After a lost connection the panel continues after the last request it saw, as long as the proxy still holds the history; otherwise it says what is missing | first panel of the home dashboard |
| **Second panel plugin** | "Live Requests". **Zoom to errors** hands an error burst to Incident Lens | first panel of the home dashboard |

![Live Requests panel and the data source's REST queries](docs/images/live-requests-dashboard.png)

Added after the feedback (1.3):

| Feedback | Change | Where to check it |
|---|---|---|
| Run the AI in the browser, inside Grafana | Qwen2.5-3B runs in the Grafana tab on WebGPU, without a server model or an API key | Incident Lens: **Load model**, then **Investigate (browser)** |
| Show it live and evaluate it | A recorded live run, and 12 measured investigations through the real panel | demo clip, [docs/RESULTS-BROWSER.md](docs/RESULTS-BROWSER.md) |
| Adapt the panel to its own size | Below 640 px of panel width it switches to a compact layout | the two Incident Lens panels of the home dashboard |

![Home dashboard: live panel, and Incident Lens in its wide and compact layouts](docs/images/home-dashboard.png)

![AI in the browser: the model loads, investigates, and the panel switches layout when resized](docs/images/browser-ai-demo.gif)

**Demo:** [docs/demo/incident-lens-demo-1.4.0.mp4](docs/demo/incident-lens-demo-1.4.0.mp4) shows live data, AI in the browser and the data source in real time on an Apple M4, with the model already in the browser cache. All releases: [plugin/CHANGELOG.md](plugin/CHANGELOG.md). The saved result of the 13-step live check is [live-check.json](docs/screenshots/live-check.json).

**Run it:** `cd stack && docker compose up -d --build`, then open http://localhost:3000. The first build takes a few minutes. After that the live panel shows requests at once. Incident Lens shows the sample incident after about 6 minutes, because it needs that much data. Every bonus claim has its check steps in the [rubric checklist](#rubric-checklist).

## Overview

Incident Lens is a Grafana panel plugin (`canardayetis-incidentlens-panel`, version 1.4.0) for investigating incidents in a small Tasks API. It works in four steps:

1. Compare the selected time window with the preceding one, per endpoint, and flag threshold breaches.
2. Select the relevant Grafana evidence with stable IDs.
3. Ask a model for findings that must cite that evidence. The panel checks every number, endpoint, metric and time range in a finding against the cited evidence.
4. Show each accepted finding on its chart, along with the total token usage.

The research question is whether incident-specific evidence needs fewer model tokens than raw data, without losing detection accuracy.

**Results, two separate experiments:**
- **Claude Code benchmark** ([Benchmark results](#benchmark-results)): selected evidence used **17,469** tokens against raw data's **50,395**, **65.3% fewer**. Both passed **3 of 4** controlled scenarios. All three methods failed db-slowdown on a validator rule, and that failure is kept in the results.
- **Browser model in Grafana** ([Browser model evaluation](#browser-model-evaluation)): selected evidence used **8,381** tokens against raw's **52,685** (**84.1% fewer**) and **86% less inference time**. The 3B model failed quality in **all four scenarios with every method**.
- **How to read the two:** the browser experiment measures what evidence selection does to a small local model's prompt size and latency; the Claude benchmark is the quality evidence. A 3B model in a browser tab is too weak for this task, and the report says so rather than hiding it.

**Browser model requirements:**
- Chrome or Edge with WebGPU and a GPU with `shader-f16` (Apple Silicon works).
- About 2 GB for the first model download.
- Without these, the panel says why, and Mock mode still shows the whole flow.

## Repository contents

| Item | Path |
|---|---|
| Plugin source, `plugin.json`, build scripts | `plugin/` (`src/plugin.json`, `package.json` scripts, `.config/` webpack and Jest setup) |
| Browser model evaluation (separate experiment) | [docs/RESULTS-BROWSER.md](docs/RESULTS-BROWSER.md); run records in `runs/browser-eval/` |
| Browser evaluation, layout and fixes checks | `scripts/browser-eval/` |
| **Demo clip, Superset** (chart plugin, cross-filter, chart editor) | [docs/demo/incident-lens-superset-demo.mp4](docs/demo/incident-lens-superset-demo.mp4) |
| **Demo clip, 1.4.0** (live data, browser AI, data source) | [docs/demo/incident-lens-demo-1.4.0.mp4](docs/demo/incident-lens-demo-1.4.0.mp4) |
| Demo clip, 1.3.3 (browser AI in both layouts, resize) | [docs/demo/incident-lens-demo-1.3.3.mp4](docs/demo/incident-lens-demo-1.3.3.mp4) |
| Data source, WebSocket stream and second panel | [docs/DATASOURCE.md](docs/DATASOURCE.md); live check in `scripts/live-check/`, [last result](docs/screenshots/live-check.json) |
| **Superset chart plugin** and its setup | `superset-plugin/` (plugin, tests, [README](superset-plugin/README.md)), `superset/` (image, loader, provisioning, [README](superset/README.md)); [dashboard](docs/images/superset-dashboard.png), [cross-filter](docs/images/superset-cross-filter.png), [compact](docs/images/superset-compact.png), [chart editor](docs/images/superset-explore.png), [rule controls](docs/images/superset-explore-rule.png), [check result](docs/screenshots/superset-check.json) |
| Local stack (Grafana, Prometheus, Tasks API, proxies) | `stack/`, `demo-api/`, `proxy/`, `ai-proxy/` |
| Incident scripts | `scripts/` |
| Benchmark runner, scorer, expected results | `bench/`, `eval/`, `fixtures/` |
| Measured benchmark results | [docs/RESULTS.md](docs/RESULTS.md); run records in `runs/bench/` |
| Design and contracts | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/EVIDENCE.md](docs/EVIDENCE.md), [docs/EVALUATION.md](docs/EVALUATION.md) |

The demo clip and its screenshots are in `docs/demo/` and `docs/images/`. Account fields were removed from the benchmark records (`subscriptionType` is `null`); token usage, timings and hashes are unchanged.

## Setup and run

Requirements:
- Docker with Compose; that is all you need to run the panel.
- Deno 2.x, only to generate your own incidents and run the Deno tests.
- Node 24 with npm, only to build or test the plugin outside Docker.

### 1. Start the stack

```bash
cd stack
docker compose up -d --build
```

The first build installs the plugin's npm packages and builds the panel inside the Grafana image (`stack/grafana/Dockerfile`), so no prebuilt `plugin/dist` is needed. It takes a few minutes.

Open http://localhost:3000. Grafana runs with anonymous admin access on localhost only. The home dashboard is "Incident Lens · live data, browser AI and adaptive layout". It shows the live panel first, then Incident Lens at two widths, wide and narrow, with the browser model selected. The link **Single full-width panel** opens the original dashboard, "Incident Lens · Tasks API". The link **Live Requests** opens the dashboard of the new data source. The panel header shows **Incident Lens · Can Arda Yetiş**.

| Service | Address | Role |
|---|---|---|
| Grafana 13.2.4 | http://localhost:3000 | dashboard with the panel |
| Proxy | http://localhost:8080 | Tasks API traffic goes through it |
| Events API | inside Compose only | request history (REST) and live stream (WebSocket) for the data source |
| Proxy admin | http://localhost:9091 | `/metrics` for Prometheus, `/__chaos` for controlled faults |
| Prometheus 3.5.0 | http://localhost:9090 | scrapes the proxy every 15 s |
| ai-proxy | http://localhost:8787 | `/investigate` for the panel's AI findings, `/health` |

The Tasks API is a snapshot of the author's Assignment 5 (`demo-api/`, see `demo-api/SOURCE.md`). It exports no metrics, so a small proxy in front of it counts requests, errors and latency per route (`proxy/`).

### 2. Wait for the sample incident, or generate your own

For its first hour the stack makes its own sample traffic (the `sample-traffic` service). `POST /api/tasks` returns HTTP 500 for one minute in every five. About 6 minutes after the first start, the home dashboard (last 5 minutes) shows the breach, and you can go straight to step 3.2. To run the sample again: `docker compose restart sample-traffic`.

For a single controlled incident with recorded fault times, stop the sample first (`cd stack && docker compose stop sample-traffic`). Then, from the project root:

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

1. For your own incident, set an **absolute** time range that lies inside the run's traffic. Take the fault times from the run record `runs/<run-id>.json`: `window` is the traffic period, and `expected.onset` / `expected.resolved` are the fault. For the command above, use 2 minutes before the onset to 1 minute after the resolution.
   - On a fresh stack, a range that starts before the traffic shows "partial" metrics and a "Not tested" notice instead of a breach. The panel does not judge a window it cannot fully see.
   - "No baseline" on the cards only means the stack was idle before the run; the breach is still flagged.
2. The dashboard opens on `POST /api/tasks` (the panel's default-endpoint option). Pick another endpoint in the selector or in the endpoint table, which marks every breach.
3. For a quick run without a model, choose **Mock** and click **Investigate (mock)**. The result is labelled "MOCK provider · estimated tokens" and lists the accepted finding with its cited evidence.
4. Click **Show on chart** to highlight the finding's interval, or **Zoom** to set the dashboard to it.
5. **Browser model (live inference in the tab):** use a recent Chrome or Edge on a machine with a WebGPU GPU that supports `shader-f16` (Apple Silicon works).
   - **Browser model** is already selected on the home dashboard. Click **Load model**; both panels share the loaded model. The first load downloads about 2 GB from Hugging Face; later loads come from the browser cache in about 2 s.
   - Pick an evidence method (**selected**, **summary** or **raw**) and click **Investigate (browser)**. The result shows the model, the runtime token counts and the prefill and decode speeds; **Download result (JSON)** saves the record.
   - An unsupported browser or GPU, a failed load and an inference error are shown in the panel; Mock stays available.
   - Raw evidence over the 6-minute window is about 13,000 prompt tokens, about 3 minutes on an M4. On a 16 GB machine, close other heavy apps first (see [Limitations](#limitations)).
   - Evidence that would not fit the model's context (more than 14,848 prompt tokens, estimated before the model runs) is refused with a message. This applies, for example, to raw evidence over an hour. Choose selected or summary evidence, or a shorter range.
6. **Compact layout:** the narrow panel on the home dashboard already shows it. To see a panel switch, open http://localhost:3000/d/incident-lens-home (Grafana's home page itself has no Edit button), press **Edit** and drag its corner past 640 px. Discard the change afterwards.

### 4. Live data and the data source

1. Open http://localhost:3000/d/live-requests while the sample traffic runs. The top panel is LIVE and shows each request as it happens. The charts and tables below it use REST queries of the same data source.
2. When errors appear, click **Zoom to errors** in the live panel. On the home dashboard, this also moves Incident Lens to the burst.
3. To see the WebSocket, open the browser's developer tools, then Network → WS → `stream`.
4. To see the recovery, run `docker compose pause proxy` in `stack/`. Within about 15 s the panel says RECONNECTING. After `docker compose unpause proxy` it continues where it stopped.
5. To query it yourself, open **Explore** and choose "Tasks API Events". The settings page has **Save & test**.

### 5. Superset (optional)

1. With the main stack running, in `stack/`: `docker compose --profile superset up -d --build`. The first build takes about 15–25 minutes, and Docker needs about 8 GB of memory for it. It builds Superset 6.1.0's frontend with the plugin (`superset/Dockerfile`).
2. Open http://localhost:8088/superset/dashboard/incident-lens/ and sign in as `admin` / `admin` (local development defaults).
3. The Incident Lens chart lists the sample incidents of the last 30 minutes. Click an endpoint to filter the bar chart and the table of failed requests; click it again to clear the filter.
4. To see the controls, open the chart's menu → **Edit chart**. The query controls are on the **Data** tab. **Error ratio threshold** and **Minimum requests per bucket** are on the **Customize** tab and redraw without a new query.

Details: [superset/README.md](superset/README.md) and [superset-plugin/README.md](superset-plugin/README.md).

To stop the stack: `cd stack && docker compose --profile superset down` (or `docker compose down` without Superset).

## Panel features

- The header always shows the student name (`plugin/src/student.ts`).
- An endpoint picker and an "All endpoints" table. Clicking a row selects that endpoint.
- Cards for requests/s, error ratio and p95 latency. Each compares the window with the preceding window of equal length (PromQL `offset $__range`) and is marked when it breaches a threshold.
- Three charts: the current window as solid lines, the preceding one dashed, and threshold lines on error ratio and p95. Dragging across a chart zooms the dashboard time range.
- Thresholds, the default endpoint, the default evidence method and the default AI provider are panel options (Edit → Incident Lens options). The panel also has its own provider (Mock, Browser model, Server) and evidence-method (selected, summary, raw) switches.
- **Layout from the panel's own size**, not the browser window's: at 640 px or wider, cards, three charts and the endpoint table. Narrower, it shows:
  - an incident status line;
  - a one-line endpoint summary with breach markers;
  - the investigation controls and findings;
  - one chart, drawn at the panel's pixel size and height, with a metric switcher (Requests/s, Error ratio, p95);
  - an endpoint list instead of the table.
  Show on chart switches the single chart to the finding's metric.
- No data, too few points, sparse traffic and a missing baseline are reported explicitly instead of as false breaches.
- **AI investigation:**
  - The panel builds an evidence document from its Grafana data frames in the browser (`plugin/src/evidence/`). It sends the document to the provider: the model in the browser tab, or the local ai-proxy, which adds the same fixed instructions and output schema.
  - Every number, endpoint, metric and time range in the answer is checked against the evidence that was sent (`validate.ts`). A finding that fails is shown as rejected with its reason.
  - The model may ask for one scoped follow-up with per-sample data.
  - Token totals cover all calls; MOCK totals are labelled as estimates.

**Live Requests** (second panel plugin): live numbers, bars, an endpoint table and the latest requests from the WebSocket; pause, filters and Zoom to errors. Details: [DATASOURCE.md](docs/DATASOURCE.md#live-requests-panel).

## AI provider

The default is **MOCK**: a deterministic answer built from the breach lines in the evidence, with estimated token counts. It needs no credential and calls no model.

**Browser model** (1.3) runs `Qwen2.5-3B-Instruct-q4f16_1-MLC` in the browser tab on WebGPU through WebLLM (`plugin/src/evidence/browser.ts`):
- Same instructions, schema, validation, follow-up rule and Show on chart as the other providers.
- Fixed settings: temperature 0, seed 233, max 1,536 output tokens, a 16,384-token context, 256-token prefill steps.
- Token counts are the runtime's own. Model loading is reported separately from inference.
- The runtime is a separate on-demand chunk (about 6 MB); the panel bundle stays at about 72 KB. The bundle contains the system prompt and no credential.
- Contract: [EVIDENCE.md](docs/EVIDENCE.md#browser-provider-130).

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

## Browser model evaluation

**A separate experiment through the Grafana browser path**, not a comparison with the Claude numbers (different model and tokenizer). `scripts/browser-eval/run.cjs` drives the real panel in Chrome: four scenarios × three methods, same model, settings, validator and scorer. Details, findings and limits: [docs/RESULTS-BROWSER.md](docs/RESULTS-BROWSER.md).

| Method | Quality pass | Endpoint+metric found | Calls | **Total tokens** (runtime) | Inference time | Rejected findings |
|---|---|---|---|---|---|---|
| raw query series | 0 of 4 | 0 of 4 | 4 | **52,685** | 642.3 s | 5 |
| fixed summary | 0 of 4 | 2 of 4 | 4 | **12,469** | 145.0 s | 1 |
| selected evidence | 0 of 4 | 2 of 4 | 4 | **8,381** | 90.7 s | 2 |

- Model load: 2.0–2.1 s from the browser cache per page, not part of inference. The first download took 65.7 s and 103.1 s in two earlier runs.
- Requests to the ai-proxy during the run: 0. During investigations, only Grafana's own dashboard queries.
- In every run the evidence the panel built in the browser is byte-identical to the benchmark's evidence for the pinned snapshot.
- **The 3B model is too weak for this task:**
  - every accepted finding spans the whole window, so no finding has the incident's timing;
  - all three methods called the normal scenario an incident;
  - raw never named the right endpoint and metric.
- **The validator accepted false comparisons** such as "0.000 exceeds the threshold of 0.050", because it checks that numbers are grounded in the evidence, not that a stated breach is real. The scorer still fails these answers. Adding a direction check is a follow-up; the validator was left unchanged for this experiment.

## Rubric checklist

Each claim links to its evidence and to the steps a grader can follow to check it.

| Rubric item | Claim | Evidence | How to verify |
|---|---|---|---|
| Plugin builds, loads, shows the name (90%) | Builds with the create-plugin toolchain and loads in Grafana 13.2.4; the header shows "Can Arda Yetiş" | `plugin/`, `plugin/src/student.ts` | `cd plugin && npm ci && npm run build`, or `cd stack && docker compose up -d --build`. Then, in `stack/`, `docker compose logs grafana \| grep "Plugin registered"` and open http://localhost:3000. |
| README and 1–2 minute demo (10%) | This README; a captioned real-time demo of the live data, the in-browser AI and the data source (1.4.0); an earlier one of both layouts and the resize (1.3.3) | [1.4.0 demo](docs/demo/incident-lens-demo-1.4.0.mp4); [1.3.3 demo](docs/demo/incident-lens-demo-1.3.3.mp4) | Play the 1.4.0 clip. The 1.3.3 clip also shows the panel being resized to its compact layout. |
| Panel operations (bonus 1–15) | Endpoint picker and table selection, window-vs-baseline cards, three comparison charts with thresholds, drag-to-zoom, Show on chart highlight, Zoom to finding, panel options, explicit no-data, sparse and baseline states; a compact layout from the panel's own size with a single chart and metric switcher (1.3) | `plugin/src/components/`, `plugin/src/analysis/` | Generate an incident (Setup step 2), then click a table row, drag across a chart, click Investigate, Show on chart and Zoom. |
| AI using Grafana data (bonus 1–10) | The panel turns its Grafana frames into cited evidence and checks every number, endpoint, metric and time range in a finding against it. It does not check whether a stated breach is real. Accepted findings are linked to the chart. Since 1.3 a real model runs in the Grafana browser tab (WebGPU); it was evaluated through that path on four scenarios × three methods. The server provider keeps its credential in the ai-proxy. | `plugin/src/evidence/` (`browser.ts`, `select.ts`, `validate.ts`, `followUp.ts`, `investigate.ts`), `ai-proxy/`, [EVIDENCE.md](docs/EVIDENCE.md), [RESULTS-BROWSER.md](docs/RESULTS-BROWSER.md) | Setup step 3.5: choose Browser model, Load model, Investigate (browser), Show on chart. `cd plugin && npx jest src/evidence` runs the validation and browser-provider tests. |
| Qualitative bonus (originality, research value) | Two measured token-budget experiments with three evidence methods and four controlled incidents, pinned expected results and an automatic scorer, failures included: Claude Code in the terminal, and a browser model through the Grafana panel | [RESULTS.md](docs/RESULTS.md), [RESULTS-BROWSER.md](docs/RESULTS-BROWSER.md), [EVALUATION.md](docs/EVALUATION.md), `bench/`, `eval/`, `fixtures/`, `runs/bench/`, `runs/browser-eval/` | Rescore any run with `eval/score.ts` (commands above and in RESULTS-BROWSER.md). The totals match the tables. |
| Tests (bonus 1) | 276 Jest tests for the three Grafana plugins, including the browser provider, its size limit and its shared queue, browser mode in the panel and both layouts, the data source, the WebSocket client and the live panel; Deno tests for the proxy and scripts (26, with a real WebSocket server), ai-proxy (8), benchmark runner (29, including the check that the browser copy of the prompt and schema is identical) and scorer (2). For the Superset chart: 15 Jest tests run inside a Superset 6.1.0 checkout after a type check against its sources, 12 Deno tests of its analysis, and 11 Python tests of the loader | `plugin/src/**/*.test.ts*`, `proxy/*_test.ts`, `scripts/*_test.ts`, `ai-proxy/handler_test.ts`, `bench/runner_test.ts`, `eval/score_test.ts`, `superset-plugin/test/`, `superset/test_loader.py` | Run the commands under [Develop and test](#develop-and-test). |
| Data source usage and operations | Prometheus queries per route: request rate, 5xx rate and p95 from histogram buckets, plus the preceding window via `offset $__range`. The metrics come from a custom exporter in the proxy. | `stack/grafana/dashboards/incident-lens.json`, `proxy/metrics.ts`, [ARCHITECTURE.md](docs/ARCHITECTURE.md) | Open the panel's queries (Edit), or http://localhost:9091/metrics. |
| Custom data source (bonus 5) and its operations | "Tasks API Events" builds and loads in Grafana. It queries a real REST API with many parameters (range, step, metric, grouping, method, route, status, duration, limit, order), returns time series and tables, supports dashboard variables, and explains every failure | `plugin/src/datasource/`, `proxy/events.ts`, `proxy/events_api.ts`, [DATASOURCE.md](docs/DATASOURCE.md), [settings](docs/images/datasource-config.png) | Setup step 4: open the Live Requests dashboard, edit a chart to see the query editor, then run Save & test on the data source's settings page. |
| WebSocket live data (bonus 5) | The live panel receives each request over a WebSocket through Grafana, notices a dead connection, reconnects and resumes after the last request. If requests were lost all the same, the panel says which part of its window is missing | `plugin/src/datasource/stream.ts`, `proxy/events_api.ts`, [live check](docs/screenshots/live-check.json) | Setup steps 4.1, 4.3 and 4.4, or `node scripts/live-check/check.cjs`. |
| Second panel plugin (bonus 1) | "Live Requests", a separate plugin with its own id, options and tests | `plugin/src/live-panel/`, [dashboard](docs/images/live-requests-dashboard.png) | It is the first panel of the home dashboard. In Edit, the visualization list shows both panels. |
| Code quality and documentation | TypeScript with typecheck and ESLint clean; contracts and decisions documented; changelog per release | `docs/`, [CHANGELOG](plugin/CHANGELOG.md) | `cd plugin && npm run typecheck && npm run lint` |
| Public GitHub repository (bonus 1) | This repository | https://github.com/canardayetis-wq/incident-lens | Open the link without signing in. |
| YouTube demo (bonus 1) | Not claimed | – | – |
| Superset (bonus 5) | A chart plugin for Superset 6.1.0, registered and built into Superset's frontend the documented way. It shows the author's name, reads a real dataset (the Tasks API requests), has its own controls (time column and grain, endpoint, request and error metrics, threshold, minimum requests), finds incident intervals, cross-filters the dashboard and has a compact layout | `superset-plugin/`, `superset/` (Dockerfile, `install-plugin.mjs`, loader, provisioning), [dashboard](docs/images/superset-dashboard.png), [cross-filter](docs/images/superset-cross-filter.png), [chart editor](docs/images/superset-explore.png), [check](docs/screenshots/superset-check.json), [demo](docs/demo/incident-lens-superset-demo.mp4) | `cd stack && docker compose --profile superset up -d --build`, open http://localhost:8088/superset/dashboard/incident-lens/ as `admin` / `admin`, click an endpoint. Or `node scripts/superset-check/check.cjs`. |

## Develop and test

```bash
cd plugin && npm ci && npm run typecheck && npm run lint && npm run test:ci && npm run build
```

```bash
deno test --allow-net=127.0.0.1 proxy/ scripts/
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

Browser model evaluation and layout check (Chrome with WebGPU, stack running; makes no request to the ai-proxy):

```bash
node scripts/browser-eval/run.cjs
```

```bash
node scripts/browser-eval/layout.cjs
```

Check of the data source, the WebSocket stream and the live panel. It needs the running stack with sample traffic, Google Chrome, Node and `npm ci` in `plugin/`; it writes `docs/screenshots/live-*` and `datasource-config.png`:

```bash
node scripts/live-check/check.cjs
```

Check of the 1.3.2 fixes (size limit, inference, notice); writes `docs/screenshots/fixes-1.3.2-*`:

```bash
node scripts/browser-eval/fixes-check.cjs
```

Superset plugin and loader (the Jest tests run inside a Superset 6.1.0 frontend checkout, in Docker):

```bash
deno test superset-plugin/test/analysis_test.ts
```

```bash
python3 -m unittest superset/test_loader.py
```

```bash
cd stack && docker build --target plugin-test --build-context plugin=../superset-plugin ../superset
```

Check of the Superset dashboard. It needs the stack with the `superset` profile and the sample traffic running, plus Google Chrome, Node and `npm ci` in `plugin/`. For 40 s it makes `GET /api/tasks` fail half the time, then restores the fault rules. It writes `docs/screenshots/superset-*`:

```bash
node scripts/superset-check/check.cjs
```

`test:ci` uses `--forceExit`, because Jest otherwise hangs on a React scheduler handle under Node 24.

To release a changed panel:
1. Bump the version: `cd plugin && npm version <x.y.z> --no-git-tag-version`, and add a line to `plugin/CHANGELOG.md`.
2. Rebuild: `cd stack && docker compose up -d --build grafana`.

Grafana loads `module.js?_cache=<version>`, so without a bump, browsers keep the old bundle.

## Limitations

- The incidents are simulated by a proxy in front of the Tasks API, and the slowdown is a proxy delay, not a real database.
- The browser model is a 3B model; it failed quality in every scenario. The browser evaluation shows the token and latency effect of evidence selection in the real Grafana path, not that a small model solves the task.
- The validator checks that numbers, endpoints, metrics and times are grounded in the evidence. It does not check that a stated breach is real, so a small model's false comparison can be labelled accepted (the scorer still fails it).
- On the 16 GB test Mac, the first two raw-evidence runs in the browser crashed the window server and then the machine. Release 1.3.1 prefills 256 tokens per GPU step; after that, all runs completed. Release 1.3.2 also refuses evidence that would not fit the context window, before the model runs. Prompts near the limit on small machines remain a risk.
- The server (Claude) provider in the panel was not exercised with a credential. The Claude results come from the terminal benchmark, which uses the same evidence and validation code.
- The validator is deliberately strict. It rejected correct previous-window values in db-slowdown and an ambiguous number list in one summary answer.
- The request history of the data source is in memory. It starts with the proxy and is lost when the proxy stops.
- Grafana runs with anonymous admin access for local use only. Anyone who can open it on this machine can also change its data sources.
- Superset uses SQLite for its metadata and for the request table, and a development login. It suits one local user, not a shared server.
