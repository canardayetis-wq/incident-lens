// Can Arda Yetiş
// Incident snapshots for the stage 4 benchmark: the panel's own six queries, sent once to Grafana's
// query API and stored, so every arm and every rerun reads identical data. No model is involved.
import type { DataFrame, Field, FieldType } from "@grafana/data";
import type { AnalysisSettings } from "../plugin/src/evidence/index.ts";

export const SNAPSHOT_VERSION = 1;
/** Prometheus scrapes every 15 s, so Grafana runs the panel's queries at a 15 s step (docs/ARCHITECTURE.md). */
export const REQUEST_INTERVAL_MS = 15_000;
export const MAX_DATA_POINTS = 800;

export interface Target {
  refId: string;
  datasource: { type: string; uid: string };
  expr: string;
  [k: string]: unknown;
}

export interface Snapshot {
  version: number;
  incident: string;
  runRecord: string | null;
  from: number;
  to: number;
  requestIntervalMs: number;
  maxDataPoints: number;
  panelOptions: AnalysisSettings;
  queries: Target[];
  /** Grafana's /api/ds/query response, unchanged. */
  response: GrafanaResponse;
  responseSha256: string;
  grafanaVersion: string | null;
  pluginVersion: string | null;
  takenAt: string;
}

interface FrameJSON {
  schema: {
    refId?: string;
    name?: string;
    meta?: DataFrame["meta"];
    fields: Array<{ name: string; type: string; config?: Field["config"]; labels?: Record<string, string> }>;
  };
  data?: { values: unknown[][] };
}

export interface GrafanaResponse {
  results: Record<string, { frames?: FrameJSON[]; error?: string; status?: number }>;
}

export async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Grafana's frame JSON → the DataFrame shape the panel receives (fields with values, config, labels; meta). */
export function framesFromResponse(resp: GrafanaResponse): DataFrame[] {
  const out: DataFrame[] = [];
  for (const [refId, result] of Object.entries(resp.results ?? {})) {
    if (result.error) {
      throw new Error(`query ${refId} failed: ${result.error}`);
    }
    for (const f of result.frames ?? []) {
      const values = f.data?.values ?? [];
      const fields: Field[] = f.schema.fields.map((s, i) => ({
        name: s.name,
        type: s.type as FieldType,
        config: s.config ?? {},
        values: values[i] ?? [],
        ...(s.labels ? { labels: s.labels } : {}),
      }));
      out.push({
        refId: f.schema.refId ?? refId,
        name: f.schema.name,
        meta: f.schema.meta,
        fields,
        length: fields[0]?.values.length ?? 0,
      });
    }
  }
  return out;
}

/** The incident window, fixed before any model runs: 2 min before the onset minute, 6 min long. */
export function windowForRun(record: Record<string, unknown>): { from: number; to: number; onset: string } {
  const onset = (record.expected as { onset?: string } | undefined)?.onset ??
    (record.injection as { onset?: string } | undefined)?.onset;
  if (!onset) {
    throw new Error("run record has no expected.onset or injection.onset");
  }
  const minute = Math.floor(Date.parse(onset) / 60_000) * 60_000;
  return { from: minute - 120_000, to: minute + 240_000, onset };
}

export function queryBody(queries: Target[], from: number, to: number) {
  return {
    from: String(from),
    to: String(to),
    queries: queries.map((q) => ({ ...q, range: true, instant: false, intervalMs: REQUEST_INTERVAL_MS, maxDataPoints: MAX_DATA_POINTS })),
  };
}

export async function takeSnapshot(opts: {
  grafanaUrl: string;
  dashboard: { panels: Array<{ type: string; targets?: Target[]; options?: AnalysisSettings }> };
  incident: string;
  runRecord: string | null;
  from: number;
  to: number;
  pluginVersion: string | null;
  fetchFn?: typeof fetch;
}): Promise<Snapshot> {
  const f = opts.fetchFn ?? fetch;
  const panel = opts.dashboard.panels.find((p) => p.type === "canardayetis-incidentlens-panel");
  if (!panel?.targets?.length) {
    throw new Error("dashboard has no Incident Lens panel with targets");
  }
  const res = await f(`${opts.grafanaUrl}/api/ds/query`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(queryBody(panel.targets, opts.from, opts.to)),
  });
  if (!res.ok) {
    throw new Error(`Grafana /api/ds/query answered ${res.status}: ${await res.text()}`);
  }
  const text = await res.text();
  const response = JSON.parse(text) as GrafanaResponse;
  framesFromResponse(response); // fails early on a query error
  let grafanaVersion: string | null = null;
  try {
    const h = await f(`${opts.grafanaUrl}/api/health`);
    grafanaVersion = ((await h.json()) as { version?: string }).version ?? null;
  } catch {
    grafanaVersion = null;
  }
  return {
    version: SNAPSHOT_VERSION,
    incident: opts.incident,
    runRecord: opts.runRecord,
    from: opts.from,
    to: opts.to,
    requestIntervalMs: REQUEST_INTERVAL_MS,
    maxDataPoints: MAX_DATA_POINTS,
    panelOptions: panel.options ?? {},
    queries: panel.targets,
    response,
    responseSha256: await sha256(text),
    grafanaVersion,
    pluginVersion: opts.pluginVersion,
    takenAt: new Date().toISOString(),
  };
}
