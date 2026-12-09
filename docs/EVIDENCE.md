# Stage 3 — evidence and AI contract

Shared by `plugin/src/evidence/` (browser), `ai-proxy/` (provider) and the stage 4 evaluation. Change it here first.

## Decisions

1. **The browser selects the evidence, the proxy owns the instructions.** The panel builds an evidence document from Grafana data and assigns IDs. The proxy adds the fixed system prompt and output schema, so every arm gets identical base instructions, schema, model and effort. The browser never holds a credential and cannot send its own prompt.
2. **Only measured values can be cited.** An evidence item is created only from a metric with `availability: ok`. A relative item (baseline) needs `baseline: ok`. Everything else is listed as a non-citable gap, so the model can say evidence is insufficient but cannot cite it.
3. **Full-window claims need full-window coverage, measured against a trusted step** (revised for review S3-F3). Traffic is `ok` only when its unique sample timestamps in `[from, to]` cover ≥ 80% of the expected query steps, `floor((to − from) / stepMs) + 1`. Error ratio and p95 keep the F5 rule (≥ 80% of the unique applicable request timestamps). The step comes from, in this order:
   1. `frame` — the time field's `config.interval` (live Prometheus frames set it, e.g. 15000);
   2. `executed` — `Step: <n>s|m` in the frame's `meta.executedQueryString`;
   3. `request` — `data.request.intervalMs`. The executed step can only be equal or larger, so expected counts from it err on the conservative side.
   A step *inferred* from sample spacing, or none at all, is **untrusted**: no window counts as full-window, so every otherwise-`ok` metric becomes `partial` and the gap says `coverage unverified (query step inferred|unknown)`. Example: five samples 60 s apart over 4 min with a 15 s request step are 5/17, `partial`; with no metadata at all they are unverified, never 5/5.
   Points that share a timestamp within one endpoint and series are merged before counting (`req`, `err`: sum; `p95`: max).
4. **Numbers shown to the user come from Grafana, never from model text.** A finding is displayed with the values of the evidence it cites. Every number in the claim must be supported by citations of the same endpoint, metric and time (see Validation). An unsupported number rejects the finding (revised for review S3-F1; it was a warning).
5. **At most one follow-up call**, and only for a metric and range the panel already holds but did not send. The follow-up adds per-sample detail items. It is not a new Prometheus query.
6. **Token totals use the usage the provider reports**, summed over every call (first and follow-up): `input_tokens + cache_creation_input_tokens + cache_read_input_tokens` as input and `output_tokens` as output. Thinking tokens are part of `output_tokens`. Mock calls report `estimated: true`, derived from characters / 4, and are labelled MOCK everywhere.

## Evidence item

```ts
interface EvidenceItem {
  id: string;            // "E1", "E2", … assigned in a stable order (endpoint, metric, window)
  endpoint: string;      // "POST /api/tasks"
  metric: 'traffic' | 'errorRatio' | 'p95';
  window: 'current' | 'previous' | 'detail';
  from: number; to: number;   // ms epoch, the range the value describes
  stat: 'mean' | 'ratio' | 'max' | 'sample';
  value: number;         // from Grafana: req/s, ratio 0–1, or ms (raw series: the mean of the samples)
  unit: 'req/s' | 'err/s' | 'ratio' | 'ms';  // err/s only for the raw `err` series
  points: number; applicable: number;  // coverage that backs the value
  threshold?: number; breach?: boolean;
  series?: string; samples?: Array<[number, number]>;  // raw arm only: refId and [ms, value]
}
```

Rendered to the model as one line per item, for example:
`E3 | POST /api/tasks | errorRatio | current 2026-12-05T11:49:00Z..11:55:00Z | whole-window error ratio 0.340 | n=24/24 | threshold 0.05 BREACH`.
**Statistic labels** (after pilot 2, 6 Dec): an aggregated error ratio (Σerr/Σreq, stat `ratio`) is rendered as `whole-window error ratio` for a current or previous item and `interval error ratio` for a detail item, so it cannot be read as a maximum. `mean`, `max` and `sample` keep their names. Only the text changes: the items, their stats and the validator are unchanged. The fixed system prompt explains the labels, allows "peak"/"maximum" only for a measured maximum (a `max` value or the largest cited sample in the stated range), asks for "over the current window" next to a quoted whole-window value and for the time range next to an interval ratio, and asks for the one follow-up when the evidence for an affected endpoint and metric covers only the whole window and samples could establish the onset.
Gaps are rendered without an ID: `gap | GET /x | p95 | current | missing (0 samples)`. When the request series covers too few query steps, the other metrics of that window say so: `partial (request series covers 4 of 25 query steps)`. A raw item lists its samples: `E9 | POST /api/tasks | errorRatio | current … | series err err/s | n=25/25 | 11:49:00=0 11:49:15=0 …`.

The document starts with the window and step, the thresholds and the endpoint list, and never names the arm.

Implementation: `plugin/src/evidence/` (`buildEvidence`, `renderDoc`, `validateAnswer`, `decideFollowUp`, `investigate`, `sumTokens`), tested in `evidence.test.ts`.

## Arms (same model, instructions, schema and window)

| Arm | Content |
|-----|---------|
| `raw` | Every series the panel received (all six refIds, every endpoint) as timestamped samples. One ID per series, so findings cite a series. |
| `summary` | A fixed summary: for every endpoint, the current and previous traffic, error ratio and p95 items, whatever the incident. |
| `selected` | For each breaching endpoint: its usable current items, baseline items when the baseline is `ok`, and one `detail` item per breached metric covering the contiguous range above the threshold (onset → end). For the other endpoints: current error ratio and p95 as controls. Plus gaps. |

## Model output (structured, enforced by the proxy's schema)

```json
{
  "verdict": "incident | no_incident | insufficient_evidence",
  "findings": [
    { "endpoint": "POST /api/tasks", "metric": "errorRatio",
      "from": "2026-12-05T11:51:15Z", "to": "2026-12-05T11:53:15Z",
      "claim": "…", "evidence_ids": ["E3", "E7"] }
  ],
  "follow_up": null
}
```

`follow_up` is either `null` or `{endpoint, metric, from, to, reason}`.

## Validation (browser, before anything is shown)

Revised for review S3-F1: each claim is bound to citations that match its endpoint, metric and time. Revised for review S3-F4: an aggregate describes only its own range as a whole. Revised after the first live pilot (6 Dec): numbers are checked per clause (whole-window attribution, peak wording), and a raw error series may be divided by its own request series.

Terms, for a finding with endpoint *E*, metric *M* and range *[a, b]*, with one step of tolerance at each edge:
- an item **covers** the finding when the finding's range includes the item's whole range: *a ≤ from + step* and *b ≥ to − step*. A single sample (`from = to`) covers any range that contains it;
- **support items**: cited `current` or `detail` items of *E* and *M* that either cover the finding, or carry timestamped samples (raw arm) with at least one sample in *[a − step, b + step]*. A whole-window aggregate therefore supports only a claim about (nearly) the whole window. A narrower claim needs an aggregate computed for that range (a `detail` item) or timestamped samples inside it. Cited aggregates that do not cover the finding are not support, and their numbers cannot be quoted;
- **baseline items**: cited `previous` items of *E* and *M*. They only serve comparisons, never the time range;
- **denominator items** (raw arm, error-ratio findings only): cited raw `traffic` series (`req`, `req_prev`) of *E*, when the same window's raw error series (`err`, `err_prev`) of *E* is cited too. The raw arm gives errors in err/s, so a ratio needs the request rate. Their samples and the ratios they form are quotable (below), but they never count as support and never set the time range;
- **window items**: cited `current` items of *E* and *M* that span the whole investigated window (aggregates, or raw series through their mean). Their values may be quoted only in a clause attributed to the whole window (below).

A finding is **rejected** (shown greyed with the reason, counted as unsupported, excluded from evaluation scores) if:
- it has no `evidence_ids`, or an ID was not sent in this investigation;
- the endpoint or metric is unknown;
- **any** cited item has another endpoint or metric (`cites E5 (GET /health p95), not POST /api/tasks errorRatio`), apart from denominator items. A request series of another endpoint, a request series cited without the matching error series, or a request series for a traffic or p95 finding is still rejected;
- `from`/`to` do not parse or `from > to`;
- it has no support item (reason: `no cited evidence describes this interval`, when the only current citations are aggregates over a longer range);
- the range is not inside **one** connected stretch of its support ranges. Ranges are joined only when they overlap or the gap between them is at most 1.5 steps; the outer edges have one step of tolerance. Disjoint windows are never bridged by a bounding interval;
- its claim contains a number that is not supported (below).

Supported numbers are checked **per clause**. A claim is split at `,` `;` `:`, at sentence ends, and before `while`, `whereas` and `but`. Times, evidence IDs, `p95`, HTTP status codes and `5xx` are not numbers. Tolerance: 2% of the value, or rounding to the decimals written.
- **Signs and units** (review S4-F1): a number is matched in the form it is written. A number followed by `%`, `pp`, `percent` or `percentage point(s)` matches only percentage values (a ratio ×100, a percent change, a percentage-point difference); a plain number matches only plain values (a ratio as 0.723, req/s, ms, counts, durations). So `0.723` and `72.3%` both quote a ratio of 0.723, while `0.723%` and a plain `72.3` do not. A minus (`-` or `−`, not between two words or numbers) makes the value negative, and the value must be a signed decrease; an explicit `+` or `−` never matches a change's unsigned size, which may be quoted only without a sign ("fell by 25%"). Unsupported numbers are reported as written, with their sign and unit.
- **Written ranges** (review S4-F2): each number is checked against the range the clause gives it. Written times form ranges ("A to B", "A–B", "between A and B", "A until B"); any other time is an instant. With one distinct range, every number of the clause belongs to it. With several, a number belongs to the range joined to it by a preposition ("72.3% during …", "over", "from", "within" …), else to the nearest range; a tie between distinct ranges is unresolved and the number is rejected. For a written range, an aggregate counts only when its own range is that range (±1 step); samples, single-sample items and, with denominators, the aligned ratios and Σerr/Σreq count only inside its written bounds, inclusive, with no step of tolerance (review S4-F3; 1.2.5); plus the changes of those values against the baseline and the range's duration. A written range equal to the window (±1 step) therefore quotes the window items. Clauses without times keep the rules below.
- **Always quotable:** the thresholds of support items and the document's threshold for *M* (also as percentages); the values of the baseline items (and, with denominators, the previous window's Σerr/Σreq); `n` counts of covering items; the finding's duration in seconds and minutes.
- **Interval clauses** (a clause without times that does not name the window): the values of the support items that cover the finding (a ratio also as a percentage); for a raw item, its samples within *[a − step, b + step]*, and its mean only when it covers the finding; with denominators, the request samples in that range, the per-timestamp ratios err(t)/req(t) at timestamps present in both series, and Σerr/Σreq over those timestamps; the changes between each covering support item and each baseline item (ratio, percent change, absolute and percentage-point difference).
- **Whole-window clauses**: a clause without times that names the whole window ("over / across / for / during / in / throughout the [whole / entire / full / current / overall] window / range / period", "window average / mean / ratio / value", "overall"). A clause with written times follows the written-range rule above, whatever its words. "On average" says how a value was computed, not over which range, so it never names the window (Review recheck, 6 Dec). Its numbers must come from window items (and, with denominators, Σerr/Σreq over the whole window) or the always-quotable values, together with changes against the baseline. A value of a shorter interval attributed to the whole window is unsupported, and so is a whole-window value in a clause about a shorter interval.
- **Peak clauses** ("peak", "peaked", "peaking", "max", "maximum", "highest", "top", "spiked to"): the magnitude must be peak evidence. That is a `max` item (p95), the largest sample of a raw support item in the range, the largest of the cited single-sample items in the range, or, with denominators, the largest per-timestamp ratio in the range. A mean or a ratio over an interval (for example a `detail` ratio) is not a peak. The peak value is the first number after the clause's first peak word, else the last number before it; it must be peak evidence, never a threshold, baseline value, count or duration ("peaked at the 5% threshold" is rejected). Other numbers in a peak clause may still be always-quotable values, for example a threshold given for comparison. A peak clause that is also a whole-window clause takes the window's peak (the `max` window item, or the largest sample in the window). **A peak for a written range** (review S4-F3): samples, single-sample items and aligned err/req pairs count only inside the written bounds, inclusive, with no step of tolerance ("peaked at 100% during 22:38:30–22:38:45" is rejected when 100% first occurs at 22:39:00). A `max` aggregate still counts when its own range is the written range within ±1 step. Non-peak values use the same exact bounds (1.2.5): "was 100% during 22:38:30–22:38:45" is rejected too. A clause without times is still checked against the finding's range with one step of tolerance. Onset scoring in `eval/` keeps its own 30 s tolerance; validation does not change it.

A verdict `incident` with no accepted finding is shown as **unsupported verdict**. A verdict `insufficient_evidence` is shown as such, together with the gaps. Accepted findings show the cited Grafana values and a "show on chart" action, which selects the endpoint, highlights the range on that metric's chart and can zoom to it.

## Follow-up rule

The panel accepts the model's `follow_up` only if no follow-up has been made yet in this investigation, the endpoint and metric exist in the panel data, the range lies within the current window, and the samples there are not already in the evidence. Then it sends one second call with the original evidence, the first answer, and the new detail items. Their IDs continue the sequence. Otherwise it records "follow-up refused: <reason>". The final answer is the second answer, and tokens are summed over both calls.

## Failed calls and incomplete runs (revised for review S3-F2)

- Every call is recorded: phase (`first` or `follow_up`), success or error, and its usage. The proxy's error bodies carry `usage` (provider-reported, or `null` when unknown) and `providerCalled` (`false` when no provider request was made, e.g. no credential or a refused request).
- **Totals** sum all known usage, successful or not. A call with `usage: null` that may have reached the provider (`providerCalled` not `false`, or a network error) counts in `unresolvedCalls`, and the UI says "N call(s) with unknown usage".
- **First call fails**: no answer; the investigation has status `failed` and still shows the error and any usage.
- **Follow-up fails**: the validated first answer stays the final answer; status `follow_up_failed`, follow-up line `failed: <reason>`.
- A run is **complete** only with status `complete` and `unresolvedCalls = 0`. Stage 4 scores complete runs only and reports incomplete ones separately with their known usage.

## Provider proxy (`ai-proxy/`)

- Deno, official `@anthropic-ai/sdk`, `client.messages.parse` with the Zod output schema. Model `claude-opus-5-5`, `output_config.effort` fixed by the `AI_EFFORT` env (default `medium`), adaptive thinking (default), non-streaming, `max_tokens` 16000. Server-side refusal fallback is on (`fallbacks: "default"`). A response where the fallback ran is flagged `fallbackRan: true`, and the evaluation excludes it from the same-model comparison.
- Credentials come only from the host environment (`ANTHROPIC_API_KEY`, or an `ant auth login` profile) and are passed to the container by Compose. Nothing is stored in the vault, the bundle or `.env` files in the project.
- Listens on `127.0.0.1:8787`. CORS is limited to `http://localhost:3000`, requests are limited to 256 KB, and only the fields `{mode, arm, evidence, previousAnswer?, followUpEvidence?}` are accepted.
- `mode: "mock"` returns a deterministic answer built from the BREACH lines, labelled `provider: "mock"` with estimated tokens. On a first call with a `detail` breach it asks one follow-up for that range, so the follow-up path can be shown without a credential. `mode: "live"` without a credential answers 503. A refusal or an answer that does not parse answers 502 and is logged with its usage.
- The SDK call is `client.beta.messages.parse` with `betaZodOutputFormat(AnswerSchema)`, beta `server-side-fallback-2026-07-01` (SDK 1.17.0, pinned in `ai-proxy/deno.json`). A follow-up call sends one user message: the original evidence, the first answer as JSON and the follow-up items.
- Every call is appended to `runs/ai-calls.jsonl`: time, arm, mode, model, effort, usage, latency, fallback flag and an evidence SHA-256. Never the key, and not the evidence text.

## Browser provider (1.3.0)

- The panel's third provider runs `Qwen2.5-3B-Instruct-q4f16_1-MLC` (q4 weights, f16 activations, about 2.5 GB of GPU memory) on WebGPU in the Grafana browser tab through WebLLM 0.2.89 (`plugin/src/evidence/browser.ts`). It implements the same `ProxyCall` as the ai-proxy, so `investigate`, validation, the follow-up rule, `sumTokens` and Show on chart are shared.
- Same instructions as the Claude runs: `plugin/src/evidence/instructions.ts` is a copy of the ai-proxy's `SYSTEM_PROMPT` and `userMessage`, and of the benchmark's answer schema; `bench/runner_test.ts` checks byte equality. The schema constrains the output grammar (`response_format: json_object` with the schema).
- Fixed settings for every arm and call: temperature 0, top_p 1, seed 233, max_tokens 1,536, context window 16,384 tokens. Each call starts a fresh chat (`resetChat`), so no KV cache is shared between calls or arms.
- Nothing leaves the browser: evidence, prompt and answer stay in the tab. The only network traffic is the one-time model download (huggingface.co and its CDN for weights, raw.githubusercontent.com for the WebGPU model library), cached by the browser afterwards. There is no credential.
- Usage is the runtime's own `prompt_tokens` and `completion_tokens` (Qwen tokenizer), so it is not comparable token-for-token with Claude's counts. There is no cache-read or cache-write split. An answer without usage, invalid JSON, a truncated answer (`finish_reason: length`) or a runtime error is a failed call with whatever usage is known; the run is then incomplete, as for the ai-proxy.
- Model loading is measured separately (`loadMs`, `fromCache`) and is never part of an investigation's latency.
- Prefill step (1.3.1): the compiled model library prefills 1,024 tokens per GPU step. After loading, the panel lowers the pipeline's step to 256 (`applyPrefillChunk`; it never raises it) and records `prefillChunk: {compiled, applied}` with each browser result. Two raw-evidence runs (about 13,000 prompt tokens) at 1,024 crashed a 16 GB Mac; at 256 every run completed, and raw's answer and token counts were the same. The step changes speed and memory per step, not the prompt or the output.
- Unsupported: no `navigator.gpu`, no adapter, or no `shader-f16` feature. The panel states which and keeps Mock and Server available.
- Size limit (1.3.2): a prompt may use at most 14,848 tokens, the 16,384-token context window minus the 1,536 reserved for the answer.
  - The panel estimates the size before the model loads or runs, at 0.8 tokens per character of system prompt plus user message. That is above the measured 0.37–0.77.
  - A larger request is refused with the estimate and a suggestion. In the panel, nothing is called. In `browserCall`, for example a follow-up turn, it becomes a failed call with `providerCalled: false` and no usage.
  - The 6-minute raw evidence (about 13,500 estimated, 12,966 measured) still runs.

