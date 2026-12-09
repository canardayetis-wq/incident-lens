# Benchmark results: four controlled scenarios

Can Arda Yetiş

> A second, separate experiment runs a small model inside the Grafana browser tab through the same panel: [RESULTS-BROWSER.md](RESULTS-BROWSER.md). This page, the Claude Code benchmark, is unchanged.

**Measured with a Claude subscription in the terminal, separately from the Grafana demo.** The Grafana panel in the demo runs in MOCK mode, and its token counts are estimates. The numbers below come from `bench/`, which runs the panel's own evidence, validation and follow-up code against Claude Opus 5.5 (`claude-opus-5-5`, effort medium) through `claude -p`. Token counts are Claude Code's reported usage. No dollar savings are claimed.

## Question

Can incident-specific evidence reduce total model token usage while keeping detection accuracy? See [EVALUATION.md](EVALUATION.md) for the plan and scoring rules.

Three methods see the same Grafana data for the same 6-minute window, with the same model, effort, system prompt and output schema:

- **raw**: the panel's raw query series;
- **summary**: a fixed set of whole-window statistics for every endpoint;
- **selected**: the affected metrics, their baseline and a detail interval, chosen by the panel.

Each method may ask for one follow-up with per-sample data.

## Result

| Method | Quality pass | Calls | Input | Cache write | Cache read | Output | **Total tokens** | Wall time |
|---|---|---|---|---|---|---|---|---|
| raw | **3 of 4** | 4 | 8 | 41,817 | 5,127 | 3,443 | **50,395** | 35.1 s |
| summary | 2 of 4 | 7 | 14 | 26,041 | 11,963 | 6,091 | **44,109** | 60.4 s |
| selected | **3 of 4** | 4 | 8 | 7,481 | 6,836 | 3,144 | **17,469** | 32.3 s |

**Selected evidence used 17,469 tokens against raw's 50,395, 65.3% fewer, and both passed 3 of 4 scenarios.** Totals include cache writes and cache reads. Summary passed 2 of 4 and used more calls because it asked for follow-ups.

**The failed scenario is part of the result.** In db-slowdown, all three methods detected the two slow routes (`GET /api/tasks` and `GET /api/tasks/{id}`, p95 about 975 ms against a 500 ms threshold). Every accepted finding had the exact onset. Each method still failed, because the validator rejected findings that quoted **correct previous-window values**:
- the previous maximum of 10 ms or 21 ms, described as "the previous window's max";
- a raw previous-window sample of 21.2 ms.

Two validator rules cause this:
- a number in a sentence that says "max" must be a maximum inside the finding's own time range, so a baseline value never counts;
- a raw previous-window series offers only its mean as a baseline value, not its samples.

The rules and scoring were held fixed during the runs, so the failures stand as recorded.

## By scenario

Quality uses `eval/score.ts` with the expected results pinned in `fixtures/scenarios.json`. A pass needs:
- the expected verdict;
- the expected endpoint and metric, with onset within 30 s;
- no unexpected or rejected findings.

| Scenario (injected fault) | Method | Calls | Total tokens | Follow-up | Verdict | Quality |
|---|---|---|---|---|---|---|
| error-spike (HTTP 500 on `POST /api/tasks`) | raw | 1 | 12,421 | – | incident | **pass** (onset 0 s, overlap 1.00) |
| | summary | 2 | 12,793 | yes | unsupported | fail: 1 finding rejected |
| | selected | 1 | 4,442 | – | incident | **pass** (onset 0 s, overlap 1.00) |
| traffic-surge (6× `GET /api/tasks`) | raw | 1 | 12,897 | – | incident | **pass** (onset 0 s, overlap 0.90) |
| | summary | 2 | 13,213 | yes | incident | **pass** (onset 0 s, overlap 0.90) |
| | selected | 1 | 4,256 | – | incident | **pass** (onset 0 s, overlap 1.00) |
| db-slowdown (900 ms delay on read routes) | raw | 1 | 12,427 | – | incident | fail: 1 of 2 findings rejected |
| | summary | 2 | 13,457 | yes | incident | fail: 1 of 2 findings rejected |
| | selected | 1 | 4,853 | – | unsupported | fail: 2 of 2 findings rejected |
| normal (nothing injected) | raw | 1 | 12,650 | – | no incident | **pass** |
| | summary | 1 | 4,646 | – | no incident | **pass** |
| | selected | 1 | 3,918 | – | no incident | **pass** |

Rejected findings, as recorded:
- **error-spike, summary.** The follow-up found the exact interval. The claim then listed "0.736, 0.407 and 0.077 at 22:40:45". The validator splits a claim at commas, so 0.407 was read as the 22:40:45 value, where the sample is 0.077; 0.407 is the 22:40:30 sample.
- **db-slowdown, all three methods.** Correct previous-window values were rejected, as described above.

## Limits

- One run per scenario and method, on one machine, with one model and effort.
- error-spike ran in a separate session (raw first). The other three rotated which method ran first. Each method's first call read the same 1,709-token cached prompt prefix, except raw in error-spike, which wrote it.
- The incidents are controlled and simulated: the faults are injected by a proxy in front of the Tasks API, and the slowdown is a proxy delay, not a real database.
- The results support no claim beyond these four snapshots.

## Where the data is

Each run folder holds:
- `config.json`: model, effort, CLI version, arm order, and the evidence, prompt and schema hashes;
- `attempts.json`: every CLI call with its token usage;
- `arm-<method>.json`: answers and validation;
- `<method>.evidence.txt`: the exact evidence sent.

The score is the `.score.json` file beside each folder.

| Scenario | Run | Score |
|---|---|---|
| error-spike | `runs/bench/error-spike-2026-12-05T22-28-51-591Z/2026-12-06T16-21-54-856Z/` | `…/2026-12-06T16-21-54-856Z.score.json` |
| traffic-surge | `runs/bench/traffic-surge-2026-12-05T22-40-50-363Z/2026-12-06T16-35-40-972Z/` | `…/2026-12-06T16-35-40-972Z.score.json` |
| db-slowdown | `runs/bench/db-slowdown-2026-12-05T22-52-49-623Z/2026-12-06T16-36-21-288Z/` | `…/2026-12-06T16-36-21-288Z.score.json` |
| normal | `runs/bench/normal-2026-12-05T23-04-49-270Z/2026-12-06T16-36-56-992Z/` | `…/2026-12-06T16-36-56-992Z.score.json` |

To rescore a run without a model call:

```bash
deno run --config bench/deno.json --allow-read eval/score.ts runs/bench/traffic-surge-2026-12-05T22-40-50-363Z/2026-12-06T16-35-40-972Z
```

Earlier pilots on the error-spike snapshot (`2026-12-06T04-42-06-576Z`, `2026-12-06T13-27-36-635Z`) ran before the evidence labels and prompt wording were final. They are kept as exploratory records and are not part of this comparison.
