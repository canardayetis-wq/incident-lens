// Can Arda Yetiş
// Reverse proxy in front of the Tasks API: Prometheus metrics, request events and controlled faults.
// The Tasks API itself is not modified.
import { Metrics, routeOf } from "./metrics.ts";
import { eventsHandler } from "./events_api.ts";
import { EventStore } from "./events.ts";
import { activeRules, type ChaosRule, matchRule, parseRules } from "./chaos.ts";

const UPSTREAM = Deno.env.get("UPSTREAM") ?? "http://localhost:8000";
const PORT = Number(Deno.env.get("PORT") ?? 8080);
const ADMIN_PORT = Number(Deno.env.get("ADMIN_PORT") ?? 9091);
const EVENTS_PORT = Number(Deno.env.get("EVENTS_PORT") ?? 9092);

const metrics = new Metrics();
const events = new EventStore();
let rules: ChaosRule[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

async function proxy(req: Request): Promise<Response> {
  const start = performance.now();
  const url = new URL(req.url);
  const route = routeOf(url.pathname);
  let res: Response;
  const rule = matchRule(rules, req.method, route);
  try {
    if (rule?.delayMs) await sleep(rule.delayMs);
    if (rule?.status) {
      await req.body?.cancel();
      res = json(
        { error: "injected fault", route, status: rule.status },
        rule.status,
      );
      res.headers.set("x-chaos", "1");
    } else {
      const target = new URL(url.pathname + url.search, UPSTREAM);
      const upstream = await fetch(target, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        redirect: "manual",
      });
      // Read the body so the duration covers the whole upstream response.
      const body = await upstream.arrayBuffer();
      // fetch already decoded the body, so its encoding and length headers no longer apply.
      const headers = new Headers(upstream.headers);
      headers.delete("content-encoding");
      headers.delete("content-length");
      res = new Response(body, { status: upstream.status, headers });
    }
  } catch (e) {
    res = json({ error: "upstream unavailable", detail: String(e) }, 502);
  }
  const durationMs = performance.now() - start;
  metrics.observe(req.method, route, res.status, durationMs / 1000);
  events.record({
    method: req.method,
    route,
    status: res.status,
    durationMs: Math.round(durationMs * 100) / 100,
    injected: rule !== undefined,
  });
  return res;
}

async function admin(req: Request): Promise<Response> {
  const { pathname } = new URL(req.url);
  if (pathname === "/metrics") {
    return new Response(metrics.render(), {
      headers: { "content-type": "text/plain; version=0.0.4" },
    });
  }
  if (pathname === "/__chaos") {
    if (req.method === "GET") {
      return json({ rules: rules = activeRules(rules) });
    }
    if (req.method === "DELETE") {
      rules = [];
      console.log(
        JSON.stringify({ time: new Date().toISOString(), chaos: "cleared" }),
      );
      return json({ rules });
    }
    if (req.method === "PUT") {
      try {
        rules = parseRules(await req.json());
      } catch (e) {
        return json({ error: String(e) }, 400);
      }
      console.log(
        JSON.stringify({ time: new Date().toISOString(), chaos: rules }),
      );
      return json({ rules });
    }
    return json({ error: "method not allowed" }, 405);
  }
  if (pathname === "/health") return json({ ok: true });
  return json({ error: "not found" }, 404);
}

Deno.serve({ port: PORT, hostname: "0.0.0.0" }, proxy);
Deno.serve({ port: ADMIN_PORT, hostname: "0.0.0.0" }, admin);
// A port of its own, because Grafana users can reach it and must not reach /__chaos.
Deno.serve({ port: EVENTS_PORT, hostname: "0.0.0.0" }, eventsHandler(events));
