# Changelog

Bump `version` in `package.json` (`npm version <x.y.z> --no-git-tag-version`) whenever a changed bundle is released. Grafana loads the panel as `module.js?_cache=<version>`, so an unchanged version lets browsers keep the old bundle.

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
