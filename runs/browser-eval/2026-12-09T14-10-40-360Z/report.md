Run: `runs/browser-eval/2026-12-09T14-10-40-360Z`
Model `Qwen2.5-3B-Instruct-q4f16_1-MLC` · settings {"temperature":0,"top_p":1,"seed":233,"max_tokens":1536,"context_window_size":16384,"prefill_chunk_size":256} · apple metal-3 · Google Chrome 158.0.8127.108 (headless) · Grafana 13.2.4 · plugin 1.3.1 · panel layout wide

| Method | Quality pass | Verdict correct | Endpoint+metric found | Timed match (±30 s) | Calls | Follow-ups | Input | Output | **Total tokens** | Inference s (sum) | Rejected findings | Unsupported numbers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| raw query series | 0 of 4 | 1 of 4 | 0 of 4 | 0 of 4 | 4 | 0 | 51,704 | 981 | **52,685** | 642.3 | 5 | 0 |
| fixed summary | 0 of 4 | 3 of 4 | 2 of 4 | 0 of 4 | 4 | 0 | 11,326 | 1,143 | **12,469** | 145.0 | 1 | 0 |
| selected evidence | 0 of 4 | 3 of 4 | 2 of 4 | 0 of 4 | 4 | 0 | 7,420 | 961 | **8,381** | 90.7 | 2 | 0 |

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

Findings:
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
