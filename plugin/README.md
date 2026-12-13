# Incident Lens (Grafana panel)

A Grafana panel plugin for incident investigation on the Tasks API metrics. It compares the selected time range with the equal-length preceding range per endpoint, shows summary cards, an all-endpoints table and three charts (requests/s, error ratio, p95), and flags threshold breaches. The student name is always shown in the panel header.

Panel queries (refIds `req`, `err`, `p95`, `req_prev`, `err_prev`, `p95_prev`) are defined in `docs/ARCHITECTURE.md`. Analysis code lives in `src/analysis/` and has no React dependency.

## Other plugins in this folder

One build produces three plugins (contract: `docs/DATASOURCE.md`):

- `src/datasource/`: the data source "Tasks API Events" (`canardayetis-tasksevents-datasource`), with REST queries and a WebSocket stream.
- `src/live-panel/`: the panel "Live Requests" (`canardayetis-liverequests-panel`), which shows that stream.

## Build

```
npm ci && npm run build
```

Other checks: `npm run typecheck`, `npm run lint`, `npm run test:ci`.

The full setup and demo are in the project README at the repository root.

## AI investigation

The panel has an "Investigate" button between the cards and the charts. It builds an evidence document from the panel's Grafana data and sends it to the chosen provider. The panel has its own switches for the provider and the evidence method (`selected`, `summary`, `raw`); the "AI investigation" options set their defaults.

- **Browser model** (since 1.3): `Qwen2.5-3B-Instruct-q4f16_1-MLC` runs in the Grafana browser tab on WebGPU through WebLLM (`src/evidence/browser.ts`).
  - There is no server model and no API key, and the evidence stays in the browser. Only the model files are downloaded (about 2 GB, once).
  - It needs a browser and GPU with WebGPU and `shader-f16`. The panel says why when they are missing.
  - Several panels on one page share the loaded model, and their calls run one after another.
- **Mock** returns a deterministic answer with estimated tokens, labelled MOCK. No model is called.
- **Server (Claude)** posts the evidence to the local ai-proxy (`aiProxyUrl`, default `http://localhost:8787/investigate`), which holds the credential.

Every finding is checked against the evidence and shown with the cited Grafana values. "Show on chart" highlights the range, and "Zoom" sets the dashboard time range. Contract: `docs/EVIDENCE.md`.

## Layout

The layout follows the panel's own size, not the browser window's. At 640 px or wider it shows cards, three charts and the endpoint table. Below 640 px it shows an incident status line, a one-line summary, one chart with a metric switcher, and an endpoint list.
