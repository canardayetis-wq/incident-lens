// Can Arda Yetiş
// Sample data for a fresh stack (Compose service `sample-traffic`): steady Tasks API traffic, and
// POST /api/tasks answers 500 for one minute in every five. It stops after RUN_MINUTES, so the task
// list stays small. Not used by the benchmark: stop this service before running the scripts in scripts/.
const API = Deno.env.get("API") ?? "http://proxy:8080";
const ADMIN = Deno.env.get("ADMIN") ?? "http://proxy:9091";
const RUN_MINUTES = Number(Deno.env.get("RUN_MINUTES") ?? 60);
const CYCLE_SEC = 300;
const FAULT_FROM_SEC = 150;
const FAULT_SEC = 60;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const json = { "content-type": "application/json" };

async function login(): Promise<string> {
  // A throwaway local demo account; its password is random and never stored.
  const body = JSON.stringify({
    email: `sample-${crypto.randomUUID().slice(0, 8)}@example.test`,
    password: crypto.randomUUID(),
  });
  const post = (path: string) => fetch(API + path, { method: "POST", headers: json, body });
  await (await post("/auth/register")).body?.cancel();
  const res = await post("/auth/login");
  if (!res.ok) throw new Error(`login failed: ${res.status}`);
  return (await res.json()).token;
}

async function fault() {
  // The proxy drops the rule itself after ttlSec, so stopping this service cannot leave it on.
  const rules = [{ method: "POST", route: "/api/tasks", status: 500, ttlSec: FAULT_SEC }];
  const res = await fetch(`${ADMIN}/__chaos`, { method: "PUT", headers: json, body: JSON.stringify({ rules }) });
  if (!res.ok) throw new Error(`fault rule refused: ${res.status}`);
  await res.body?.cancel();
}

let token = "";
while (!token) {
  token = await login().catch(() => "");
  if (!token) await sleep(2000); // the API is still starting
}
console.log(`sample traffic for ${RUN_MINUTES} min; POST /api/tasks fails ${FAULT_SEC} s in every ${CYCLE_SEC} s`);

const headers = { ...json, authorization: `Bearer ${token}` };
let faultedCycle = -1;
for (let second = 0; second < RUN_MINUTES * 60; second++) {
  const tick = sleep(1000);
  const cycle = Math.floor(second / CYCLE_SEC);
  try {
    if (second % CYCLE_SEC >= FAULT_FROM_SEC && faultedCycle !== cycle) {
      await fault();
      faultedCycle = cycle;
    }
    const calls = [
      fetch(`${API}/api/tasks`, { headers }),
      fetch(`${API}/api/tasks`, { method: "POST", headers, body: JSON.stringify({ title: `sample task ${second}` }) }),
      fetch(`${API}/health`),
    ];
    for (const res of await Promise.all(calls)) await res.body?.cancel();
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
  }
  await tick;
}
console.log("sample traffic finished; `docker compose restart sample-traffic` runs it again");
