# Superset with the Incident Lens chart

Superset 6.1.0 with the [Incident Lens chart plugin](../superset-plugin/README.md) built into its frontend. Data comes from the same Tasks API traffic as Grafana. It is an optional part of the stack.

```
Tasks API ← proxy:8080 ← traffic
              └ proxy:9092 request history (REST, docs/DATASOURCE.md)
                  ↑ superset-loader: every 5 s, new requests → SQLite table `requests`
                      ↑ Superset (localhost:8088): dataset `requests` → Incident Lens chart and dashboard
```

## Run it

The main stack must be running (see the [README](../README.md)). Then, from `stack/`:

```bash
docker compose --profile superset up -d --build
```

The first build takes a long time (about 15–25 minutes on an M4). It clones Superset 6.1.0, installs its frontend packages, adds the plugin and builds the frontend. The build gives Node a 6 GB heap, so Docker needs about 8 GB of memory (Docker Desktop: Settings → Resources). Later starts take about a minute.

Open http://localhost:8088/superset/dashboard/incident-lens/ and sign in as `admin` with password `admin`. These are local development defaults. Set `SUPERSET_ADMIN_PASSWORD` and `SUPERSET_SECRET_KEY` before the first start to change them.

The dashboard shows the last 30 minutes. The sample traffic makes `POST /api/tasks` fail for one minute in every five. A fresh stack therefore shows its first incident after about five minutes.

To restart the sample traffic for another hour:

```bash
docker compose restart sample-traffic
```

## What is set up

`init.sh` runs at each start of the `superset` container. Every step is safe to repeat:
1. `superset db upgrade`: the metadata database (SQLite in the `superset-home` volume).
2. The admin user.
3. `superset init`: roles and permissions.
4. `provision.py`: the objects below, found by name and updated.

| Object | Content |
|---|---|
| Database "Tasks API requests" | `sqlite:////app/superset_home/data/tasks.db`, written by the loader |
| Dataset `requests` | One row per request: `ts` (UTC), `endpoint`, `method`, `route`, `status`, `status_class`, `is_error` (HTTP 5xx), `duration_ms`, `injected`. Metrics: `requests`, `errors`, `error_ratio`, `avg_duration_ms`. |
| Chart "Incident Lens · error ratio incidents" | The plugin (`viz_type` `incident_lens`), 30 s buckets, threshold 5%, at least 5 requests |
| Chart "Failed requests per 30 s by endpoint" | Superset's bar chart |
| Chart "Latest failed requests" | Superset's table |
| Dashboard "Incident Lens · Tasks API" | The three charts. Cross-filters are on, and the dashboard refreshes every 10 s. |

Clicking an endpoint in the Incident Lens chart filters the other two charts.

To build your own chart, choose "Incident Lens" under Charts → + Chart, or under "Evolution" in the chart picker. The threshold and the minimum number of requests are on the **Customize** tab.

An end-to-end check (Google Chrome, Node, and `npm ci` in `plugin/`) signs in, makes `GET /api/tasks` fail half the time for 40 s, and checks the dashboard against the SQLite table, the cross-filter on both other charts, the compact layout and the chart editor. It restores the proxy's fault rules and saves nothing in Superset. From the project root: `node scripts/superset-check/check.cjs`. Last result: [superset-check.json](../docs/screenshots/superset-check.json).

## Loader

`loader.py` uses only the Python standard library, so it runs in the Superset image as its own service (`superset-loader`):
- It reads `/api/v1/requests` from the proxy. The first pass reads up to 2 hours back; each later pass starts 5 s before the last stored request.
- It pages backwards when the API's limit of 5,000 rows cuts a result.
- The key is (history epoch, sequence number). The proxy gives each history an `epoch` that changes only when it restarts. Rows read twice are ignored, evicting old requests changes nothing, and a proxy restart starts a new history.
- A pass is all or nothing. If a page fails, or the proxy restarts during the pass, the pass is rolled back and the next one reads the same range again.
- It starts after Superset reports healthy, that is after `init.sh` has created the table, and it retries if the file is busy.
- It keeps 3 days of requests.
- It stores what the events API exposes: no paths, ids, query strings, headers or bodies.

## Tests

```bash
python3 -m unittest superset/test_loader.py
```

```bash
deno test superset-plugin/test/analysis_test.ts
```

```bash
cd stack && docker build --target plugin-test --build-context plugin=../superset-plugin ../superset
```

## Limits

- Superset's metadata and the request table are SQLite files. That suits one local user, not a shared server.
- The admin login and secret key are development defaults, and port 8088 listens on localhost only.
- The proxy holds at most 50,000 requests in memory, and the loader starts with up to 2 hours of them.
- The chart has no AI. The AI investigation is in the Grafana panel.
