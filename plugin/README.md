# Incident Lens (Grafana panel)

A Grafana panel plugin for incident investigation on the Tasks API metrics. It compares the selected time range with the equal-length preceding range per endpoint, shows summary cards, an all-endpoints table and three charts (requests/s, error ratio, p95), and flags threshold breaches. The student name is always shown in the panel header.

Panel queries (refIds `req`, `err`, `p95`, `req_prev`, `err_prev`, `p95_prev`) are defined in `docs/ARCHITECTURE.md`. Analysis code lives in `src/analysis/` and has no React dependency.

## Build

```
npm ci && npm run build
```

Other checks: `npm run typecheck`, `npm run lint`, `npm run test:ci`.

The full setup and demo are in the project README at the repository root.

## AI investigation

The panel has an "Investigate" button between the cards and the charts. It builds an evidence document from the panel data (arm `selected`, `summary` or `raw`, set in the "AI investigation" options) and posts it to the local ai-proxy (`aiProxyUrl`, default `http://localhost:8787/investigate`). Findings are validated against the evidence and shown with the cited Grafana values; "Show on chart" highlights the range and "Zoom" sets the dashboard time range.

- `mock` mode returns a deterministic answer with estimated tokens, labelled MOCK. No model is called.
- `live` mode makes the proxy call the model. The proxy holds the credential and the prompt. The browser holds no credential and sends evidence only.
- Contract: `docs/EVIDENCE.md`.
