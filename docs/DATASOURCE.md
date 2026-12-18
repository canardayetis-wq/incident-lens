# Live data: events API, data source and Live Requests panel

Release 1.4.0 adds a data source plugin, a WebSocket stream and a second panel plugin. They show single requests as they happen. Prometheus, which Incident Lens uses, only has 15-second samples of counters.

```
Tasks API ← proxy:8080 ← traffic
              │ records every request in memory
              └ proxy:9092, read-only: REST history and WebSocket stream
                  ↑ Grafana's data source proxy (same origin, no CORS, no extra host port)
                  ↑ "Tasks API Events" data source in the browser
                      ├ any Grafana panel, Explore, dashboard variables (REST)
                      └ "Live Requests" panel (WebSocket)
```

| Part | Plugin id | Code |
|---|---|---|
| Events API | – | `proxy/events.ts`, `proxy/events_api.ts` |
| Data source "Tasks API Events" | `canardayetis-tasksevents-datasource` | `plugin/src/datasource/` |
| Panel "Live Requests" | `canardayetis-liverequests-panel` | `plugin/src/live-panel/` |

All three plugins are built by one `npm run build` in `plugin/`. The scaffold supports nested plugins: each folder with its own `plugin.json` and `module.ts` becomes a plugin in `dist/`.

## What is stored

- One event per request: sequence number, time, method, route template, status, duration and whether a controlled fault touched it.
- **Never stored:** real paths, task ids, query strings, headers, tokens or bodies.
- In memory only, up to 50,000 requests. The history starts when the proxy starts and is lost when it stops. At the sample traffic's 3 requests/s it holds at least about 4 hours.

## REST API

Base path `/api/v1`, `GET` only. Times are milliseconds since 1970. From the host it is reachable through Grafana:

```bash
curl "http://localhost:3000/api/datasources/proxy/uid/tasks-events/api/v1/health"
```

| Path | Returns |
|---|---|
| `/health` | `ok`, number of stored events, start of the history |
| `/endpoints` | each method and route with its request count |
| `/series` | `times` and one `values` array per series |
| `/requests` | `matched` (count before the limit) and `rows` |
| `/stream` | the WebSocket |

Every REST answer also carries `epoch` (an id of this history, new after a proxy restart), `since` (the history is complete from this time on; it moves forward when old events are evicted) and `now`.

| Parameter | Used by | Values | Default |
|---|---|---|---|
| `from`, `to` | series, requests | ms; `from` included, `to` excluded | required |
| `method`, `route` | all three | comma-separated list | every one |
| `status` | all three | `all`, a class (`5xx`) or a code (`404`) | `all` |
| `minMs` | all three | minimum duration | 0 |
| `metric` | series | `count`, `rate`, `errors`, `errorRatio`, `avgMs`, `p50Ms`, `p95Ms`, `maxMs` | `rate` |
| `groupBy` | series | `none`, `endpoint`, `method`, `route`, `status` | `endpoint` |
| `step` | series | 1,000 ms or more, at most 5,000 points per series | 15,000 |
| `limit`, `order` | requests | 1–5,000; `newest` or `slowest` | 200, `newest` |
| `backfillSec` | stream | 0–3,600 s of history on connect | 60 |
| `epoch`, `after` | stream | continue after this event | – |

Rules that keep the numbers honest:
- **Complete steps only.** A step that is not over yet, or that the range cuts, is left out. Otherwise the last point would always look like a drop in traffic.
- **Unknown is not zero.** A step that began before the history is `null`. Counts without requests are 0, but ratios and durations without requests are `null`.
- **Percentiles are measured values** (nearest rank), not estimates from histogram buckets.
- **`errorRatio` refuses a status filter or grouping**, because without every status it would always be 0 or 1.

Errors are JSON with a `field`: `{"error":"metric must be one of: …","field":"metric"}`.

| Status | When |
|---|---|
| 400 | a parameter is missing or invalid |
| 404, 405 | unknown path, wrong method |
| 426 | `/stream` without a WebSocket upgrade |
| 503 | more than 100 live clients |

## WebSocket stream

The server sends JSON messages. The client sends nothing after connecting.

| `type` | When | Content |
|---|---|---|
| `hello` | once, on connect | recent events, `epoch`, `lastSeq`, server clock, `resumed`, `completeSince`, `dropped` |
| `events` | at most every 250 ms, when there are new ones | the new events, `lastSeq`, `completeSince`, `dropped` |
| `ping` | every 5 s | server clock |
| `error` | a refused query; the connection then closes (1008) | `error`, `field` |

- **Reconnect:** after 1, 2, 4, 8, then every 15 s. The client also reconnects when nothing, not even a `ping`, has arrived for 15 s, because a frozen server does not close the connection.
- **Resume:** the client sends `epoch` and the last sequence number it saw, and the server continues after it. A new `epoch` means the proxy restarted. What happened in between is unknown, so the client drops its old events and starts with the new history.
- **Gaps are reported:** `completeSince` is the time from which on every matching event was delivered (0 when nothing new is missing). It moves when the history no longer holds an event, when a batch exceeds 5,000 events, or when a slow client falls behind. The panel computes its numbers only from the complete part and says how much of its window is missing.
- **Slow clients:** the server keeps up to 5,000 waiting events per client. After 30 s without progress it closes the connection and frees the slot.
- **Clock:** the panel measures "the last minute" by the server's clock.

## Data source

**Query editor:** three query types (Time series, Request table, Live stream) with the filters above. Methods and routes accept dashboard variables, also with several values. Status accepts a variable with one value. The route list comes from `/endpoints`.

**Variables:** a dashboard variable can list routes or methods. Set its custom "All" value to `*`, as the supplied dashboard does: then "All" sends no filter, and routes that appear later are included.

**Step:** the largest of the minimum step, Grafana's interval and what keeps the range under 5,000 points.

**Errors:**
- Each query fails on its own, so one bad query does not empty the others.
- Messages name the cause: unreachable API, wrong address, refused parameter.
- A notice says when the range starts before the history, or when the limit cut the rows.

**Settings:** the URL as Grafana's server reaches it (`http://proxy:9092` in this stack). **Save & test** checks the REST API and the WebSocket separately and names the one that fails.

## Live Requests panel

- Requests/s, error ratio and p95 for the last 1, 2 or 5 minutes, and bars of successful and failed requests.
- A table of endpoints, failing ones first. Clicking one filters the panel.
- The latest requests, with an "Errors only" switch.
- **Pause** holds the panel and counts what arrives meanwhile. **Resume** shows it.
- **Zoom to errors** appears when the error ratio is above the threshold. It sets the dashboard's time range around the burst, so Incident Lens on the same dashboard shows that interval. Prometheus is up to about 30 s behind the live panel.
- The badge says LIVE, PAUSED or RECONNECTING. While the connection is down, the window stays at the last known moment.
- It uses one "Live stream" query. Two live queries could hold the same request, so they are never added up.

## Limits

- The history is in memory and belongs to one proxy process. It suits a demo, not long-term storage; Prometheus keeps the metrics.
- Duration covers the whole response of the Tasks API, as in the Prometheus metrics, and includes an injected delay.
- Grafana's refresh restarts a live query, so the stream reconnects at each automatic refresh and reloads its recent history, as far back as the query's History setting (300 s by default).
- The events API has no login of its own. It listens only inside the Compose network, and Grafana's data source proxy is the only way in from the host. Grafana itself gives anonymous users Admin access on localhost, so the stack is for local use only.
- Alerting is not supported: the data source runs in the browser and has no backend part.

## Check it

```bash
node scripts/live-check/check.cjs
```

It runs 13 checks in a real Grafana and Chrome: REST, a refused parameter, Save & test, live updates, a new fault, pause, filters, Zoom to errors, a variable, a frozen proxy with five known requests and every sequence number received exactly once, an unreachable API and page errors. It needs the running stack with sample traffic, Google Chrome, Node and `npm ci` in `plugin/`. The last result is in [live-check.json](screenshots/live-check.json).
