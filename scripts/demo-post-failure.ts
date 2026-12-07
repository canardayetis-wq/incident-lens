// Can Arda Yetiş
// Repeatable controlled incident: POST /api/tasks returns 500 for a fixed window while
// the other routes keep normal traffic. Writes runs/<run-id>.json with the ground truth.
//
//   deno run -A scripts/demo-post-failure.ts [baselineSec=180] [faultSec=120] [recoverySec=60]
import { parseArgs } from "jsr:@std/cli@1/parse-args";
import { withFault } from "./fault.ts";

const API = Deno.env.get("API") ?? "http://localhost:8080";
const ADMIN = Deno.env.get("ADMIN") ?? "http://localhost:9091";
const args = parseArgs(Deno.args);
const [baselineSec = 180, faultSec = 120, recoverySec = 60] = args._.map(Number);
const TICK_MS = 500;

const runId = `post-failure-${new Date().toISOString().replace(/[:.]/g, "-")}`;
const counts: Record<string, number> = {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(API + path, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const key = `${method} ${path.replace(/\/\d+$/, "/{id}")} ${res.status}`;
  counts[key] = (counts[key] ?? 0) + 1;
  return res;
}

async function chaos(method: "PUT" | "DELETE", body?: unknown) {
  const res = await fetch(ADMIN + "/__chaos", {
    method,
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`chaos ${method} failed: ${res.status} ${await res.text()}`);
}

// A throwaway local demo account; its password is random and never stored.
const email = `demo-${crypto.randomUUID().slice(0, 8)}@example.test`;
const password = crypto.randomUUID();
await call("POST", "/auth/register", undefined, { email, password });
const login = await call("POST", "/auth/login", undefined, { email, password });
if (!login.ok) throw new Error(`login failed: ${login.status}`);
const { token } = await login.json();

const ids: number[] = [];
async function traffic(seconds: number) {
  const end = Date.now() + seconds * 1000;
  let i = 0;
  while (Date.now() < end) {
    const jobs: Promise<unknown>[] = [
      call("GET", "/api/tasks", token).then((r) => r.body?.cancel()),
      call("POST", "/api/tasks", token, { title: `demo task ${i}` }).then(async (r) => {
        if (r.status === 201) ids.push((await r.json()).id);
        else await r.body?.cancel();
      }),
    ];
    if (ids.length && i % 2 === 0) {
      const id = ids[i % ids.length];
      jobs.push(call("GET", `/api/tasks/${id}`, token).then((r) => r.body?.cancel()));
    }
    if (i % 4 === 0) jobs.push(call("GET", "/health").then((r) => r.body?.cancel()));
    await Promise.all(jobs);
    i++;
    await sleep(TICK_MS);
  }
}

await chaos("DELETE");
const t0 = new Date();
console.log(`[${runId}] baseline ${baselineSec}s`);
await traffic(baselineSec);

// ttlSec is a second safety net: the proxy drops the rule itself if this process dies.
const { onset, resolved } = await withFault(
  () => chaos("PUT", {
    rules: [{ method: "POST", route: "/api/tasks", status: 500, ttlSec: faultSec + 30 }],
  }),
  () => chaos("DELETE"),
  () => {
    console.log(`[${runId}] fault on POST /api/tasks for ${faultSec}s`);
    return traffic(faultSec);
  },
);
console.log(`[${runId}] recovery ${recoverySec}s`);
await traffic(recoverySec);
const t1 = new Date();

const record = {
  runId,
  scenario: "single-endpoint error spike",
  source: "scripts/demo-post-failure.ts via proxy fault injection (docs/ARCHITECTURE.md)",
  command: `deno run -A scripts/demo-post-failure.ts ${baselineSec} ${faultSec} ${recoverySec}`,
  window: { from: t0.toISOString(), to: t1.toISOString() },
  expected: {
    endpoint: "POST /api/tasks",
    symptom: "5xx error rate",
    onset: onset.toISOString(),
    resolved: resolved.toISOString(),
    unaffected: ["GET /api/tasks", "GET /api/tasks/{id}", "GET /health"],
  },
  observedClientCounts: counts,
};
await Deno.mkdir(new URL("../runs/", import.meta.url), { recursive: true });
const out = new URL(`../runs/${runId}.json`, import.meta.url);
await Deno.writeTextFile(out, JSON.stringify(record, null, 2) + "\n");
console.log(`[${runId}] wrote ${out.pathname}`);
console.log(JSON.stringify(counts));
