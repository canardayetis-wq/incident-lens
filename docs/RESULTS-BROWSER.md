# Browser model evaluation: four controlled scenarios

Can Arda Yetiş

**A separate experiment from the Claude Code benchmark in [RESULTS.md](RESULTS.md).** Here the model runs inside the Grafana browser tab. Every investigation went through the real panel: Chrome opened the dashboard on the scenario's window, chose "Browser model" and an evidence method, and clicked Investigate. The panel built the evidence from its Grafana frames, ran the model on WebGPU, and validated the answer. `scripts/browser-eval/run.cjs` only clicked and saved what the panel published. The model, tokenizer and scale differ from the Claude runs, so the two experiments are not compared number for number.

## Setup

- Model: `Qwen2.5-3B-Instruct-q4f16_1-MLC` through WebLLM 0.2.89 on WebGPU (Apple M4, 16 GB, `apple metal-3`), Chrome 158 headless, Grafana 13.2.4, plugin 1.3.1, wide panel layout (1014 px).
- The same for every method and call: temperature 0, top_p 1, seed 233, max 1,536 output tokens, a 16,384-token context window, a prefill step of 256 tokens, the ai-proxy's system prompt and user-message format, and the answer schema as an output grammar. Each call starts a fresh chat.
- Evidence: in all 12 runs the text the panel built in the browser hashes to the evidence the Claude Code benchmark built from the pinned snapshot. The data is therefore identical, and the scorer's fixtures apply unchanged.
- Scoring: `eval/score.ts` and `fixtures/scenarios.json`, unchanged (30 s onset tolerance). Validation: the panel's `validate.ts`, unchanged.
- Order: raw ran last in each scenario (see "Safety"); summary and selected alternated first.
- Tokens are the runtime's own counts (Qwen tokenizer). There are no cache columns, since each call starts a fresh chat. Inference time is the panel's wall time per investigation, including any follow-up. No method asked for a follow-up.
- Model loading is separate: 2.0–2.1 s per page from the browser cache in this run; the first download took 65.7 s (in the probe run) and 103.1 s (the first smoke test).

## Result

| Method | Quality pass | Verdict correct | Endpoint+metric found | Timed match (±30 s) | Calls | Follow-ups | Input | Output | **Total tokens** | Inference s (sum) | Rejected findings | Unsupported numbers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| raw query series | 0 of 4 | 1 of 4 | 0 of 4 | 0 of 4 | 4 | 0 | 51,704 | 981 | **52,685** | 642.3 | 5 | 0 |
| fixed summary | 0 of 4 | 3 of 4 | 2 of 4 | 0 of 4 | 4 | 0 | 11,326 | 1,143 | **12,469** | 145.0 | 1 | 0 |
| selected evidence | 0 of 4 | 3 of 4 | 2 of 4 | 0 of 4 | 4 | 0 | 7,420 | 961 | **8,381** | 90.7 | 2 | 0 |

**Selected evidence used 8,381 tokens against raw's 52,685, 84.1% fewer, and 90.7 s of inference against 642.3 s, 85.9% less.** Summary used 12,469 tokens and 145.0 s.

**No method passed any scenario.** A 3B model is too weak for this task:
- **Detection:** selected and summary named the right endpoint and metric in error-spike and traffic-surge. Raw never did: it answered "insufficient evidence" in error-spike and "no incident" in db-slowdown.
- **Timing:** every accepted finding covers the whole 6-minute window, never the incident interval, so no finding earns time credit.
- **False alarms:** all three methods called the normal scenario an incident.

**The validator accepted findings whose comparison is false.** Examples: "the whole-window error ratio is 0.000, which exceeds the threshold of 0.050" (db-slowdown summary; normal selected), and "the max p95 latency is 15 ms, which exceeds the threshold of 500 ms" (db-slowdown selected). Every number in these claims is in the cited evidence, which is all the validator checks. It does not check that a stated breach is a breach. The scorer still fails these answers (wrong endpoint or metric, unexpected findings, or a wrong verdict), so the quality numbers are correct. The panel, however, labels such a finding "accepted". The validator and scorer were left unchanged for this run; adding a direction check is a follow-up.

The rejected findings cited items of another endpoint or metric (the citation rule), for example "cites E12 (POST /api/tasks errorRatio), not GET /api/tasks/{id} errorRatio".

## By scenario

| Scenario | Method (order) | Calls | Input | Output | Total | Inference s | Prefill tok/s | Decode tok/s | Follow-up | Verdict | Acc / rej | Quality | Min free memory |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| error-spike | summary (1) | 1 | 2,841 | 163 | 3,004 | 24.7 | 290 | 11 | none | incident | 1 / 0 | fail | 28% |
| error-spike | selected (2) | 1 | 1,855 | 151 | 2,006 | 15.7 | 342 | 15 | none | incident | 1 / 0 | fail | 29% |
| error-spike | raw (3) | 1 | 12,966 | 27 | 12,993 | 91.7 | 156 | 3 | none | insufficient_evidence | 0 / 0 | fail | 27% |
| traffic-surge | selected (1) | 1 | 1,852 | 266 | 2,118 | 25.0 | 298 | 14 | none | incident | 1 / 1 | fail | 28% |
| traffic-surge | summary (2) | 1 | 2,827 | 309 | 3,136 | 38.7 | 276 | 11 | none | incident | 2 / 0 | fail | 29% |
| traffic-surge | raw (3) | 1 | 12,919 | 292 | 13,211 | 174.9 | 161 | 3 | none | incident | 1 / 1 | fail | 27% |
| db-slowdown | summary (1) | 1 | 2,828 | 276 | 3,104 | 35.2 | 292 | 11 | none | incident | 1 / 1 | fail | 32% |
| db-slowdown | selected (2) | 1 | 2,243 | 281 | 2,524 | 29.4 | 335 | 12 | none | incident | 1 / 1 | fail | 23% |
| db-slowdown | raw (3) | 1 | 12,890 | 366 | 13,256 | 196.3 | 167 | 3 | none | no_incident | 0 / 3 | fail | 35% |
| normal | selected (1) | 1 | 1,470 | 263 | 1,733 | 20.7 | 314 | 16 | none | incident | 2 / 0 | fail | 38% |
| normal | summary (2) | 1 | 2,830 | 395 | 3,225 | 46.3 | 306 | 11 | none | incident | 3 / 0 | fail | 39% |
| normal | raw (3) | 1 | 12,929 | 296 | 13,225 | 179.4 | 155 | 3 | none | incident | 1 / 1 | fail | 38% |

| Scenario | Model load s | From cache | Evidence equals the pinned snapshot | Show on chart |
|---|---|---|---|---|
| error-spike | 2.1 | yes | yes | summary: highlight-Error ratio; selected: highlight-Error ratio; raw: no accepted finding |
| traffic-surge | 2.1 | yes | yes | selected: highlight-Requests/s; summary: highlight-Requests/s; raw: highlight-Error ratio |
| db-slowdown | 2.0 | yes | yes | summary: highlight-Error ratio; selected: highlight-p95 latency; raw: no accepted finding |
| normal | 2.0 | yes | yes | selected: highlight-Error ratio; summary: highlight-Requests/s; raw: highlight-Error ratio |

Show on chart: after every investigation with an accepted finding, the runner clicked Show on chart and recorded the highlighted chart (the table above). The `panel-<method>.png` screenshots are part of the course submission and are not stored in this repository. The highlight shows the range of whatever finding was accepted, including the wrong ones. For example, traffic-surge raw highlighted the error-ratio chart for a false error-ratio finding.

## Findings as recorded

- error-spike · summary · **accepted** · POST /api/tasks errorRatio 22:35:00–22:41:00 · "The POST /api/tasks endpoint has breached the threshold with a whole-window error ratio of 0.319 over the current window, exceeding the threshold of 0.05."
- error-spike · selected · **accepted** · POST /api/tasks errorRatio 22:35:00–22:41:00 · "The whole-window error ratio over the current window is 0.319, exceeding the threshold of 0.050."
- error-spike · raw · no findings (verdict insufficient_evidence)
- traffic-surge · selected · **accepted** · GET /api/tasks traffic 22:47:00–22:53:00 · "The traffic mean is 5.21 req/s, which breaches the threshold of ±100% compared to the previous window."
- traffic-surge · selected · **rejected** · GET /api/tasks/{id} errorRatio 22:47:00–22:53:00 · "The whole-window error ratio is 0.000, which breaches the threshold of 0.05." · cites E12 (POST /api/tasks errorRatio), not GET /api/tasks/{id} errorRatio
- traffic-surge · summary · **accepted** · GET /api/tasks traffic 22:47:00–22:53:00 · "The traffic mean is 5.21 req/s, up from 2 req/s in the previous window (n=25/25). The traffic threshold change ±100% vs previous indicates a breach."
- traffic-surge · summary · **accepted** · GET /api/tasks/{id} traffic 22:47:00–22:53:00 · "The traffic mean is 1 req/s, up from 1 req/s in the previous window (n=25/25). The traffic threshold change ±100% vs previous indicates a breach."
- traffic-surge · raw · **accepted** · GET /api/tasks errorRatio 22:47:00–22:53:00 · "The interval error ratio is 0.00 err/s over the current window, which is a breach of the threshold of 0.05."
- traffic-surge · raw · **rejected** · POST /auth/login p95 22:47:00–22:53:00 · "The p95 latency is 9.8 ms over the current window, which is higher than the previous p95 latency of 97.5 ms." · cites E30 (POST /auth/register traffic), not POST /auth/login p95
- db-slowdown · summary · **accepted** · GET /api/tasks errorRatio 22:59:00–23:05:00 · "The whole-window error ratio is 0.000, which exceeds the threshold of 0.050."
- db-slowdown · summary · **rejected** · POST /auth/login errorRatio 22:59:00–23:05:00 · "The whole-window error ratio is 0.000, which exceeds the threshold of 0.050." · cites E25 (POST /auth/login traffic), E26 (POST /auth/register traffic), not POST /auth/login errorRatio
- db-slowdown · selected · **rejected** · GET /api/tasks errorRatio 22:59:00–23:05:00 · "The whole-window error ratio is 0.000 over the current window, which exceeds the threshold of 0.050." · cites E8 (GET /api/tasks/{id} traffic), E17 (POST /api/tasks errorRatio), not GET /api/tasks errorRatio
- db-slowdown · selected · **accepted** · POST /api/tasks p95 22:59:00–23:05:00 · "The max p95 latency is 15 ms, which exceeds the threshold of 500 ms."
- db-slowdown · raw · **rejected** · GET /api/tasks traffic 22:59:00–23:05:00 · "The traffic rate is steady at 1 req/s over the current window." · cites E7 (GET /api/tasks/{id} traffic), E17 (GET /health p95), not GET /api/tasks traffic
- db-slowdown · raw · **rejected** · GET /api/tasks/{id} traffic 22:59:00–23:05:00 · "The traffic rate is steady at 1 req/s over the current window." · cites E13 (GET /health traffic), E23 (POST /api/tasks p95), not GET /api/tasks/{id} traffic
- db-slowdown · raw · **rejected** · GET /health errorRatio 22:59:00–23:05:00 · "No errors have occurred over the current window." · cites E26 (POST /auth/login traffic), not GET /health errorRatio
- normal · selected · **accepted** · GET /api/tasks errorRatio 23:11:00–23:17:00 · "The whole-window error ratio is 0.000 over the current window, which breaches the threshold of 0.050."
- normal · selected · **accepted** · GET /api/tasks/{id} p95 23:11:00–23:17:00 · "The max p95 latency is 23 ms, which breaches the threshold of 500 ms."
- normal · summary · **accepted** · GET /api/tasks traffic 23:11:00–23:17:00 · "The traffic mean is 2.01 req/s, up from the previous window's 2 req/s, indicating a threshold breach."
- normal · summary · **accepted** · GET /api/tasks/{id} traffic 23:11:00–23:17:00 · "The traffic mean is 1 req/s, up from the previous window's 1 req/s, indicating a threshold breach."
- normal · summary · **accepted** · POST /api/tasks errorRatio 23:11:00–23:17:00 · "The whole-window error ratio is 0.000, up from the previous window's 0.000, indicating a threshold breach."
- normal · raw · **accepted** · GET /api/tasks errorRatio 23:11:00–23:17:00 · "The error ratio for the GET /api/tasks endpoint has been consistently zero over the current window, indicating a potential issue."
- normal · raw · **rejected** · POST /auth/login p95 23:11:00–23:17:00 · "The p95 latency for the POST /auth/login endpoint has increased significantly from 97.5 ms to 19.4 ms over the current window, suggesting an increase in latency due to a bottleneck or resource contention." · cites E30 (POST /auth/register traffic), not POST /auth/login p95

## Network

- Requests to the ai-proxy (`:8787`): 0 in the probe and in the full run. The ai-proxy, Tasks API and traffic proxy were stopped during the evaluation; Grafana and Prometheus were the only containers.
- During the 12 investigations there were 178 requests, all to Grafana (`/api/ds/query` and `/api/annotations` from the dashboard's 10 s auto-refresh) and none to any other host. Model files were fetched only at the first load (huggingface.co and its CDN, in the probe run), and came from the browser cache afterwards.
- Source: `network.json` in each run folder.

## Safety

The first two attempts crashed the 16 GB test Mac during raw investigations, which have about 13,000 prompt tokens: first the window server (a logout), then a full restart. Summary and selected never crashed. The cause was not confirmed. The model library prefills 1,024 tokens per GPU step, and long GPU steps plus memory pressure are the likely cause. Plugin 1.3.1 therefore prefills 256 tokens per step, for every method. The runner:
- refuses to run without that setting;
- runs raw last in each scenario;
- closes Chrome if macOS reports less than 20% free memory.

With these changes, the probe (error-spike, 3 methods) and the full run (12 investigations) finished without a crash. The lowest free memory was 23% (db-slowdown, selected). Raw produced the same answer and token counts with the 256-token step as in the stopped first attempt with 1,024 tokens (error-spike: 12,966 input, 27 output, "insufficient evidence").

## Release 1.3.2

These runs used plugin 1.3.1. Release 1.3.2 changes no inference setting, prompt or validation rule. It adds a size check that refuses evidence above 14,848 estimated prompt tokens before the model runs; the largest evidence here, raw, is about 13,500 estimated tokens, so every run would still go ahead. Rerun on 1.3.2, the error-spike selected investigation gave the same answer and token counts (1,855 input, 151 output) and an accepted finding (`docs/screenshots/fixes-1.3.2-check.json`).

## Limits

- One run per scenario and method, one model, one machine. Temperature 0 makes reruns repeat: the probe and the full run gave identical token counts for error-spike.
- A 3B model; the results say nothing about larger browser models.
- Qwen and Claude tokenizers differ, so token counts are comparable across methods here, not with [RESULTS.md](RESULTS.md).
- The incidents are simulated by a proxy, as in the Claude Code benchmark.

## Where the data is

- Full run: `runs/browser-eval/2026-12-09T14-10-40-360Z/`. One folder per scenario holds `config.json` (model, settings, adapter, browser, plugin, arm order, evidence hashes, memory, Show on chart), `summary.json` (the rows the scorer reads), `arm-<method>.json` (the full investigation: evidence document, calls, answers, validation, totals) and `<method>.evidence.txt`. Beside them are the scores (`<incident>.score.json`), `network.json`, `overview.json` and `report.md`.
- Safety probe: `runs/browser-eval/2026-12-09T14-06-57-736Z-probe/` (error-spike only).

Reproduce, with the stack running (`cd stack && docker compose up -d`) and Chrome with WebGPU:

```bash
node scripts/browser-eval/run.cjs
```

```bash
node scripts/browser-eval/report.cjs runs/browser-eval/<run> --html docs/demo/browser-results.html
```

To rescore a saved scenario (no model call):

```bash
deno run --config bench/deno.json --allow-read eval/score.ts runs/browser-eval/2026-12-09T14-10-40-360Z/error-spike-2026-12-05T22-28-51-591Z
```
