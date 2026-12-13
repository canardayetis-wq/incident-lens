# Changelog

Bump `version` in `package.json` (`npm version <x.y.z> --no-git-tag-version`) whenever a changed bundle is released. Grafana loads the panel as `module.js?_cache=<version>`, so an unchanged version lets browsers keep the old bundle.

## 1.4.0 (13 December 2026)

Adds a data source plugin, WebSocket live data and a second panel plugin. Incident Lens itself is unchanged. Contract: `docs/DATASOURCE.md`.
- New data source `canardayetis-tasksevents-datasource`: time series and request tables over REST, a live stream over WebSocket, filters, dashboard variables, per-query errors and a two-part "Save & test".
- New panel `canardayetis-liverequests-panel`: requests, errors and p95 of the last minutes as they happen, with pause, filters and "Zoom to errors" for Incident Lens.
- New dashboard `live-requests`. The home dashboard shows the live panel first, then Incident Lens.
- Demo stack, outside the plugin: the proxy exports its error series at 0 from the first request on a route. Before, the request rate was too low at the start of an incident, and the error ratio could pass 100% on a fresh stack. The evaluation snapshots are unchanged.
- `webpack.config.ts` extends the scaffold's configuration to copy the logos of the nested plugins.

## 1.3.3 (13 December 2026)

Makes the 1.3 features visible as soon as Grafana opens. Prompts, model settings, evidence and validation are unchanged, so the browser evaluation still applies.
- New home dashboard `incident-lens-home`: the same panel twice, in its wide and compact layouts, with the browser model as the starting provider. The original single-panel dashboard `incident-lens` is unchanged and linked from it.
- The stack makes its own sample incident for the first hour (`sample-traffic` service, outside the plugin), so a fresh start no longer shows "No data".
- Several panels on one page share the loaded model. Their calls now run one after another; before, a second call could reset the first one's chat. A panel also shows the model as ready when another panel loaded it.

## 1.3.2 (9 December 2026)

Fixes from a code and evidence review of 1.3.1. Inference, prompts, settings and validation are unchanged; the browser evaluation's evidence and results still apply.
- Browser model: evidence that would not fit the context window is refused before the model loads or runs. The size is estimated at 0.8 tokens per character of system prompt plus user message, above the measured 0.37–0.77. The limit is 14,848 tokens: 16,384 context minus 1,536 for the answer. The message names the estimate and suggests selected or summary evidence or a shorter range. Follow-up turns are checked as well. The 6-minute raw evidence (about 13,500 estimated, 12,966 measured) still runs.
- The "Insufficient data: N of M required points" notice appears only when traffic has too few points. Untested error ratio or p95 keep their own "Not tested" notice.
- Unexpected errors are shown as "Investigation failed: <reason>" instead of always "ai-proxy unreachable".
- The ai-proxy client rejects a 200 response without an answer or usage as a failed call. It used to reach the validator and crash.

## 1.3.1 (9 December 2026)

- Browser model: prefill 256 prompt tokens per GPU step instead of the model library's compiled 1,024 (`prefill_chunk_size`, applied to the loaded pipeline and recorded with every run). With 1,024, raw-evidence prompts (about 13k tokens) crashed the window server and then the whole 16 GB test Mac; shorter GPU jobs avoid this. Same setting for every evidence method.

## 1.3.0 (9 December 2026)

Local build used for the layout check; not evaluated.


- **Browser model provider.** A third AI provider runs `Qwen2.5-3B-Instruct-q4f16_1-MLC` in the browser tab on WebGPU through WebLLM (`@mlc-ai/web-llm` 0.2.89, `src/evidence/browser.ts`). It uses the panel's evidence selection, validation, follow-up rule and Show on chart unchanged. The evidence, prompt and answer stay in the browser; nothing is sent to the ai-proxy, and no key exists. Only the model files are downloaded (Hugging Face and the WebLLM model library), then cached by the browser.
  - Fixed settings for every call: temperature 0, top_p 1, seed 233, max 1,536 output tokens, a 16,384-token context window, JSON output constrained by the same answer schema as the Claude runs. The system prompt, schema and user-message format are a copy of the ai-proxy's (`src/evidence/instructions.ts`); a bench test checks they are identical.
  - Token counts are the runtime's own (`usage`), not estimates; an answer without usage fails instead of being estimated. Prefill and decode speeds are shown per call.
  - WebGPU and `shader-f16` are checked before loading. The panel shows the reason when the browser or GPU cannot run the model, a progress bar while loading, the load time (separate from inference), and load or inference errors with a retry.
  - The runtime is a separate on-demand chunk (`webllm.js`, about 6 MB), so the panel bundle stays at about 72 KB.
- The panel now has its own provider (Mock, Browser model, Server) and evidence-method (selected, summary, raw) selectors; the panel options set their defaults. Each run publishes its record (`incidentlens:investigation` event) and can be downloaded as JSON.
- **Compact layout from the panel's own size.** Below 640 px panel width the panel shows an incident status line, a compact one-line endpoint summary, one chart with a metric switcher (Requests/s, Error ratio, p95) drawn at the panel's pixel size and height, and an endpoint list instead of the table. Show on chart switches the chart to the finding's metric. Wider panels keep the cards, three charts and table.
- The system prompt is now part of the bundle (needed to run the model in the browser). It holds no secret; the bundle still has no key.

## 1.2.6 (6 December 2026)

- Evidence text labels aggregated error ratios: `whole-window error ratio` (current and previous items) and `interval error ratio` (detail items) instead of `ratio`. `statLabel` is exported. Items, stats and validation are unchanged; the summary and selected evidence hashes change, the raw arm's does not.
- The ai-proxy system prompt, shared by every arm, explains the labels, reserves "peak"/"maximum" for measured maxima, and asks for the follow-up when only whole-window evidence exists and samples could place the onset.

## 1.2.5 (6 December 2026)

- Review S4-F1: numbers keep their sign and unit when matched. `72.3%` and `0.723` quote a ratio of 0.723; `-72.3%`, `0.723%` and a plain `72.3` do not. An explicit + or − needs a signed change. Unsupported numbers are reported with their sign and unit.
- Review S4-F2: each number is checked against the time range the claim writes next to it, not only the finding's range or a whole-window test. A sentence with two ranges binds each number to the range joined to it ("during", "over", "from" …) or the nearest one; an unresolved tie is rejected.
- Review S4-F3: a peak claim with a written range uses only samples, single-sample items and aligned err/req pairs inside that range, bounds inclusive; a max aggregate still matches the range within one step.
- Exact bounds for every value with a written range, not only peaks: "was 100% during 22:38:30–22:38:45" needs a sample or aligned pair inside that range. Aggregates keep their one-step tolerance; the finding's own range is unchanged.

## 1.2.4 (6 December 2026)

- First live pilot: a finding on a raw arm's `err` series may cite the same endpoint's raw `req` series as the ratio's denominator; ratios are checked per aligned timestamp (err/req) or as Σerr/Σreq over the window. The card labels such items `request rate, the ratio's denominator`.
- Numbers are checked per clause: a window value is quotable in a clause attributed to the whole window, a short-interval value needs interval evidence (S3-F4 kept), and `peak`/`max`/`highest` wording needs peak evidence (a maximum sample or max aggregate).
- Review recheck: times written in a clause decide its range over any wording, and "on average" no longer attributes a value to the whole window. The value a peak word refers to must be a measured maximum, never a threshold or baseline.

## 1.2.3 (6 December 2026)

- Finding cards label each cited item: support first, then `baseline, for comparison`, then `context: describes a longer range, not this interval`.
- A result is flagged as covering an earlier window once the panel's range moves by more than one query step.
- The endpoint picker uses `Combobox` instead of the deprecated `Select`.

## 1.2.2 (6 December 2026)

- Review S3-F4: an aggregate supports only a claim whose range includes the aggregate's whole range; a shorter claim needs timestamped samples or a detail item for that interval, and an aggregate's value cannot be quoted for part of its range.
- `prepareAnalysis` and `evidenceFor` (`src/evidence/prepare.ts`) hold the panel's frame → evidence steps, so the stage 4 runner (`bench/`) builds identical evidence. No behaviour change; the running Grafana image still has 1.2.1.

## 1.2.1 (5 December 2026)

- Review S3-F1: a finding may cite only items of its own endpoint and metric, its range must lie in one connected stretch of its current/detail citations, and an unsupported number rejects it.
- Review S3-F2: a failed follow-up keeps the validated first answer; every call's known usage is counted, unknown usage is shown as unresolved, and incomplete runs are marked.
- Review S3-F3: the query step comes from frame, executed-query or request metadata; an inferred or unknown step never yields full-window evidence. Coverage counts unique timestamps.

## 1.2.0 (5 December 2026)

- Stage 3 AI investigation (docs/EVIDENCE.md): evidence items with IDs for the `raw`, `summary` and `selected` arms, gaps listed without IDs, validation of every finding against the evidence that was sent, at most one follow-up, token totals summed over all calls.
- Investigate button, findings with the cited Grafana values, "Show on chart" highlight and zoom, MOCK label for the mock provider. Options: `aiProxyUrl`, `aiMode`, `aiArm`.
- Traffic coverage is checked against the expected query steps (review carry-forward): a request series covering under 80% of the steps makes all metrics of that window partial.

## 1.1.0 (5 December 2026)

- Stage 2 investigation workflow: endpoint selection, comparison with the preceding interval, thresholds, charts, drag-to-zoom.
- Metric availability (`ok`, `sparse`, `partial`, `idle`, `missing`) and baseline states (`ok`, `none`, `sparse`, `inactive`). Only full-window, observed metrics are threshold-tested (review F1, F2, F5).
- Chart times use the dashboard time zone, and chart titles show the observed peak and the scale separately (review F3).

## 1.0.0

Stage 1 baseline: panel with the student name and a series table.
