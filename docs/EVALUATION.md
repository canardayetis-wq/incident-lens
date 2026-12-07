# Evaluation plan

## Question

Can incident-specific evidence reduce total model token usage while preserving detection accuracy?

## Comparison

Use the same model, time window, base instructions, and output schema for all three methods.

1. Raw data received by the panel for the selected window.
2. A fixed summary with the same metrics in every scenario.
3. Selected evidence covering the affected metrics and baseline window, with one scoped follow-up if needed.

Start with a controlled `POST /tasks` failure. Add a traffic surge and database slowdown. Record the expected endpoint, onset window, and verifiable findings before running each case.

Measure input and output tokens across all calls. Record endpoint and time-window accuracy, unsupported claims, and total latency. Have the model return evidence IDs. The panel displays Grafana measurements and opens the relevant time range.

The research target is at least 50% fewer total tokens at the same detection accuracy. Measurements are pending. Report results by scenario in the README.

## Execution mode

Run the personal benchmark with the project owner's existing Claude Code subscription through `claude -p`. No additional API credits or local model installation are planned. Keep the Grafana demo in MOCK mode and label its estimates. The terminal benchmark consumes the same Grafana-derived evidence, and its real model results are reported separately from the integrated demo.

Before the runs, verify CLI sign-in to the subscription and confirm that API billing overrides are absent. Use isolated single-run sessions with tools and project context disabled. Fix the model, effort, system instructions, output schema, and recorded incident inputs across all three arms. Apply the same follow-up decision and count every attempted call. Capture the CLI's reported input, output, and cache usage fields. Clearly label incomplete usage and distinct model fallbacks. Report these as Claude Code measurements and leave dollar savings unclaimed.

## Scoring recorded scenarios

[Expected results](../fixtures/scenarios.json) are fixed for the next live runs. They are keyed by the incident ID and snapshot SHA-256. Expected endpoint and metric come from the controlled injection. The reference interval comes from the recorded Grafana measurements. The observed onset can lag the injected onset because the queries use a 15-second step and a one-minute rate window. The normal control expects `no_incident` and zero findings. The first pilot preceded these fixtures and remains exploratory.

From the project root, score one completed benchmark directory:

```sh
deno run --config bench/deno.json --allow-read eval/score.ts runs/bench/<incident>/<run-timestamp>
```

- Use the original final validated result. An arm with a missing detailed record, incomplete investigation, unresolved usage, or unverified model is excluded from quality scoring. Run the same validator version across comparable arms.
- Credit accepted findings only. Match each expected endpoint and metric, then require nonzero interval overlap and onset error within 30 seconds (two query steps) for time credit. Report signed onset error and the ratio of interval intersection to union. Duplicate detections cannot earn extra credit.
- A quality pass requires the expected grounded verdict, time credit for every expected finding, zero accepted findings on unexpected endpoint and metric pairs, and zero rejected findings. Report those components separately along with unsupported numbers.
- Report uncached input, cache writes, cache reads, output, total tokens, call count, and wall time. Compare tokens alongside quality and report both by scenario.
