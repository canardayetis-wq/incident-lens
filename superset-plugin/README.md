# superset-plugin-chart-incident-lens

A Superset chart plugin, developed by Can Arda Yetiş. It finds intervals where an endpoint's error ratio is above a threshold and lists them. It shows the request and error counts and a timeline for each endpoint. Click an endpoint to cross-filter the dashboard.

It brings the deterministic part of the Grafana Incident Lens panel to Superset: error ratio per time bucket, thresholds, and breach intervals. There is no AI in this chart.

![Incident Lens in Superset](../docs/images/superset-dashboard.png)

## What it shows

- **Header:** "Incident Lens" and "Developed by Can Arda Yetiş".
- **Rule:** the threshold, the bucket length (from the time grain) and the minimum number of requests per bucket.
- **Incidents:** runs of adjacent buckets whose error ratio is above the threshold, newest first. Up to six are listed; earlier ones are counted and stay shaded in the timelines. Each one gives its start and end (UTC), duration, failed and total requests, and the peak bucket.
- **Endpoint table:** status (`breach`, `ok`, `sparse`, `idle`), requests, errors, error ratio, number of incidents. A timeline has grey request bars and red error bars, with the incident intervals shaded. Hover over a bar for its numbers.
- **Cross-filter:** clicking an endpoint filters the other charts on the dashboard to it. Clicking it again clears the filter. This needs exactly one physical endpoint column.
- **Notices:** a missing setting (time column, time grain, endpoint, metrics), no requests in the range, a result cut by the row limit, or "Not judged" when no bucket has the minimum number of requests.
- **Compact layout:** below 560 px of chart width, each timeline moves under its row.

## Rules

- A bucket **breaches** when errors ÷ requests is above the threshold (strictly above) and the bucket has at least the minimum number of requests.
- Buckets with fewer requests are drawn faded and never judged. They also break an incident, as does a bucket with no row.
- An error count above the request count is capped, so a ratio is never above 100%.
- The bucket length is the time grain (PT30S → 30 s, P1W → 7 days, also Superset's week grains that start on a given day). Month, quarter and year buckets end on the same day of the next month, quarter or year in UTC. Without a grain the chart asks for one.

## Controls

| Control | Use |
|---|---|
| X-axis | The time column (`ts` in the demo dataset) |
| Time grain | The bucket length, default 30 seconds |
| Endpoint | The column that names the endpoint (`endpoint`). Several columns are joined with " · ". |
| Requests | A metric that counts requests (`requests` = `COUNT(*)`) |
| Errors | A metric that counts failed requests (`errors` = `SUM(is_error)`) |
| Filters, Row limit | Superset's own. The time range is a filter on the time column. |
| Error ratio threshold | 0–1, default 0.05. On the **Customize** tab; redraws without a new query. |
| Minimum requests per bucket | Default 5. On the **Customize** tab; redraws without a new query. |

## Code

| File | Purpose |
|---|---|
| `src/plugin/index.ts` | `ChartPlugin` with metadata (name, thumbnail, cross-filter behaviour) |
| `src/plugin/controlPanel.ts` | The controls above |
| `src/plugin/buildQuery.ts` | One query grouped by time bucket and endpoint, with both metrics |
| `src/plugin/transformProps.ts` | Reads the rows, checks the settings, runs the analysis |
| `src/analysis.ts` | Bucket and incident logic. It has no imports, so Jest and Deno test the same file. |
| `src/IncidentLensChart.tsx` | The React chart, styled with Superset's theme tokens |
| `test/*.test.ts(x)` | Jest tests run with Superset's setup: query, props, rendering, cross-filter, notices |
| `test/analysis_test.ts` | Deno tests of the analysis |

## Install into Superset

This is the documented way to add a local chart plugin to Superset:
1. Copy this folder to `superset-frontend/plugins/plugin-chart-incident-lens`.
2. Add `"superset-plugin-chart-incident-lens": "file:./plugins/plugin-chart-incident-lens"` to `superset-frontend/package.json`.
3. Register the plugin in `src/visualizations/presets/MainPreset.ts` with `new IncidentLensChartPlugin().configure({ key: 'incident_lens' })`.
4. Build the frontend.

[`../superset/install-plugin.mjs`](../superset/install-plugin.mjs) does steps 2 and 3. [`../superset/Dockerfile`](../superset/Dockerfile) runs all four steps on Superset 6.1.0 and puts the built frontend into the official image. See [`../superset/README.md`](../superset/README.md).

## Tests

```bash
deno test superset-plugin/test/analysis_test.ts
```

```bash
cd stack && docker build --target plugin-test --build-context plugin=../superset-plugin ../superset
```

The second command type-checks the plugin against Superset 6.1.0's sources and runs the Jest tests inside a Superset frontend checkout, because the plugin uses Superset's packages and test helpers. It needs the same build as the image (about 15 minutes the first time).
