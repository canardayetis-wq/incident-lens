// Can Arda Yetiş
// Controlled scenarios for the stage 4 comparison: error spike, traffic surge, database slowdown
// (simulated as proxy delay on the read routes) and normal traffic. Every endpoint has its own
// fixed request schedule, so a slow route does not throttle the others. Writes runs/<run-id>.json
// with what was injected and when; the expected answers per scenario are in fixtures/.
//
//   deno run -A scripts/scenario.ts <error-spike|traffic-surge|db-slowdown|normal> [baselineSec=540] [faultSec=120] [recoverySec=60]
import type { ChaosRule } from "../proxy/chaos.ts";
import { withFault } from "./fault.ts";

/** Baseline long enough to fill the panel's previous window: 6 min window + 2 min lead + up to 1 min alignment. */
export const MIN_BASELINE_SEC = 540;

export type ScenarioName = "error-spike" | "traffic-surge" | "db-slowdown" | "normal";

export interface Scenario {
  description: string;
  /** Proxy fault rules during the fault phase (ttlSec is added at run time). */
  rules: Omit<ChaosRule, "ttlSec" | "expiresAt">[];
  /** Request-rate multiplier per endpoint during the fault phase. */
  surge: Record<string, number>;
  injected: string[];
  symptom: "errorRatio" | "traffic" | "p95" | null;
}

/** Base schedule: requests per second for each endpoint key. */
export const BASE_RATE: Record<string, number> = {
  "GET /api/tasks": 2,
  "POST /api/tasks": 2,
  "GET /api/tasks/{id}": 1,
  "GET /health": 0.5,
};

export const SCENARIOS: Record<ScenarioName, Scenario> = {
  "error-spike": {
    description: "POST /api/tasks answers HTTP 500 (injected by the proxy)",
    rules: [{ method: "POST", route: "/api/tasks", status: 500 }],
    surge: {},
    injected: ["POST /api/tasks"],
    symptom: "errorRatio",
  },
  "traffic-surge": {
    description: "GET /api/tasks request rate ×6 from the load generator",
    rules: [],
    surge: { "GET /api/tasks": 6 },
    injected: ["GET /api/tasks"],
    symptom: "traffic",
  },
  "db-slowdown": {
    description: "read routes delayed 900 ms by the proxy, standing in for a slow database",
    rules: [
      { method: "GET", route: "/api/tasks", delayMs: 900 },
      { method: "GET", route: "/api/tasks/{id}", delayMs: 900 },
    ],
    surge: {},
    injected: ["GET /api/tasks", "GET /api/tasks/{id}"],
    symptom: "p95",
  },
  normal: {
    description: "steady traffic, nothing injected",
    rules: [],
    surge: {},
    injected: [],
    symptom: null,
  },
};

/** Requests per second for every endpoint in a phase. */
export function ratesFor(s: Scenario, faultPhase: boolean): Record<string, number> {
  return Object.fromEntries(
    Object.entries(BASE_RATE).map(([k, r]) => [k, faultPhase ? r * (s.surge[k] ?? 1) : r]),
  );
}

export function isScenario(name: string): name is ScenarioName {
  return name in SCENARIOS;
}

if (import.meta.main) {
  const API = Deno.env.get("API") ?? "http://localhost:8080";
  const ADMIN = Deno.env.get("ADMIN") ?? "http://localhost:9091";
  const [name, ...rest] = Deno.args;
  if (!name || !isScenario(name)) {
    console.error(`usage: scenario.ts <${Object.keys(SCENARIOS).join("|")}> [baselineSec] [faultSec] [recoverySec]`);
    Deno.exit(2);
  }
  // The panel compares the incident window (2 min before the onset minute, 6 min long; bench/snapshot.ts)
  // with the 6 min before it. A 540 s baseline keeps that previous window fully active, so traffic
  // changes and baselines can be judged. Shorter baselines leave it idle ("baseline inactive").
  const [baselineSec = MIN_BASELINE_SEC, faultSec = 120, recoverySec = 60] = rest.map(Number);
  if (baselineSec < MIN_BASELINE_SEC) {
    console.warn(`baseline ${baselineSec}s < ${MIN_BASELINE_SEC}s: the previous window will be partly idle`);
  }
  const scenario = SCENARIOS[name];
  const runId = `${name}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const counts: Record<string, number> = {};
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    try {
      const res = await fetch(API + path, {
        method,
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const key = `${method} ${path.replace(/\/\d+$/, "/{id}")} ${res.status}`;
      counts[key] = (counts[key] ?? 0) + 1;
      return res;
    } catch (e) {
      const key = `${method} ${path.replace(/\/\d+$/, "/{id}")} network-error`;
      counts[key] = (counts[key] ?? 0) + 1;
      throw e;
    }
  };
  const chaos = async (method: "PUT" | "DELETE", body?: unknown) => {
    const res = await fetch(ADMIN + "/__chaos", {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`chaos ${method} failed: ${res.status} ${await res.text()}`);
    await res.body?.cancel();
  };

  // A throwaway local demo account; its password is random and never stored.
  const email = `demo-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const password = crypto.randomUUID();
  await (await call("POST", "/auth/register", undefined, { email, password })).body?.cancel();
  const login = await call("POST", "/auth/login", undefined, { email, password });
  if (!login.ok) throw new Error(`login failed: ${login.status}`);
  const { token } = await login.json();

  const ids: number[] = [];
  let n = 0;
  const send: Record<string, () => Promise<unknown>> = {
    "GET /api/tasks": () => call("GET", "/api/tasks", token).then((r) => r.body?.cancel()),
    "POST /api/tasks": () =>
      call("POST", "/api/tasks", token, { title: `scenario task ${n++}` }).then(async (r) => {
        if (r.status === 201) ids.push((await r.json()).id);
        else await r.body?.cancel();
      }),
    "GET /api/tasks/{id}": () =>
      ids.length ? call("GET", `/api/tasks/${ids[n % ids.length]}`, token).then((r) => r.body?.cancel()) : Promise.resolve(),
    "GET /health": () => call("GET", "/health").then((r) => r.body?.cancel()),
  };

  /** Fire each endpoint on its own schedule without waiting for responses, so latency never lowers the rate. */
  const traffic = async (seconds: number, faultPhase: boolean) => {
    const rates = ratesFor(scenario, faultPhase);
    const inflight: Promise<unknown>[] = [];
    const end = Date.now() + seconds * 1000;
    await Promise.all(Object.entries(rates).map(async ([k, rps]) => {
      const interval = 1000 / rps;
      for (let next = Date.now(); next < end; next += interval) {
        await sleep(Math.max(0, next - Date.now()));
        inflight.push(send[k]().catch(() => undefined));
      }
    }));
    await Promise.all(inflight);
  };

  await chaos("DELETE");
  const t0 = new Date();
  console.log(`[${runId}] baseline ${baselineSec}s`);
  await traffic(baselineSec, false);
  const { onset, resolved } = await withFault(
    () => (scenario.rules.length ? chaos("PUT", { rules: scenario.rules.map((r) => ({ ...r, ttlSec: faultSec + 30 })) }) : Promise.resolve()),
    () => chaos("DELETE"),
    () => {
      console.log(`[${runId}] ${scenario.description} for ${faultSec}s`);
      return traffic(faultSec, true);
    },
  );
  console.log(`[${runId}] recovery ${recoverySec}s`);
  await traffic(recoverySec, false);
  const t1 = new Date();

  const record = {
    runId,
    scenario: name,
    description: scenario.description,
    source: "scripts/scenario.ts (load generator and proxy fault injection, docs/ARCHITECTURE.md)",
    command: `deno run -A scripts/scenario.ts ${name} ${baselineSec} ${faultSec} ${recoverySec}`,
    window: { from: t0.toISOString(), to: t1.toISOString() },
    injection: {
      endpoints: scenario.injected,
      symptom: scenario.symptom,
      rules: scenario.rules,
      surge: scenario.surge,
      // For "normal" these mark the phase in which nothing was injected.
      onset: onset.toISOString(),
      resolved: resolved.toISOString(),
    },
    baseRatePerSec: BASE_RATE,
    observedClientCounts: counts,
  };
  await Deno.mkdir(new URL("../runs/", import.meta.url), { recursive: true });
  const out = new URL(`../runs/${runId}.json`, import.meta.url);
  await Deno.writeTextFile(out, JSON.stringify(record, null, 2) + "\n");
  console.log(`[${runId}] wrote ${out.pathname}`);
  console.log(JSON.stringify(counts));
}
