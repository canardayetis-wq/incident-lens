// Can Arda Yetiş
import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import { BadRequest, EventStore, parseRows, parseSeries, queryRows, querySeries } from "./events.ts";
import { eventsHandler } from "./events_api.ts";

const T0 = 1_700_000_000_000; // a multiple of 1,000 and 10,000

/** A store with a hand-set clock. `add` records one request at T0 + `at` ms. */
function setup(capacity?: number) {
  let now = T0;
  const store = new EventStore(capacity, () => now);
  return {
    store,
    at: (ms: number) => now = T0 + ms,
    add(ms: number, method: string, route: string, status: number, durationMs = 10, injected = false) {
      now = T0 + ms;
      return store.record({ method, route, status, durationMs, injected });
    },
  };
}
const params = (o: Record<string, string | number>) =>
  new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)]));

Deno.test("series: complete steps only, grouped by endpoint, with a real zero and a null ratio", () => {
  const { store, add, at } = setup();
  add(1_000, "POST", "/api/tasks", 201);
  add(2_000, "POST", "/api/tasks", 500);
  add(3_000, "GET", "/api/tasks", 200);
  add(21_000, "POST", "/api/tasks", 201);
  at(35_000); // the fourth step is not over yet
  const q = { from: T0, to: T0 + 60_000, step: 10_000 };
  const rate = querySeries(store, parseSeries(params({ ...q, metric: "rate" })));
  assertEquals(rate.times, [T0, T0 + 10_000, T0 + 20_000]);
  assertEquals(rate.series, [
    { labels: { method: "GET", route: "/api/tasks" }, values: [0.1, 0, 0] },
    { labels: { method: "POST", route: "/api/tasks" }, values: [0.2, 0, 0.1] },
  ]);
  const ratio = querySeries(store, parseSeries(params({ ...q, metric: "errorRatio", method: "POST" })));
  assertEquals(ratio.series[0].values, [0.5, null, 0]);
});

Deno.test("series: steps before the history began are null, not zero", () => {
  const { store, at } = setup();
  at(30_000);
  const q = parseSeries(params({ from: T0 - 20_000, to: T0 + 30_000, step: 10_000, metric: "count", groupBy: "none" }));
  assertEquals(querySeries(store, q).series[0].values, [null, null, 0, 0, 0]);
});

Deno.test("series: percentiles are measured values", () => {
  const { store, add, at } = setup();
  for (let i = 1; i <= 20; i++) add(i, "GET", "/health", 200, i);
  at(10_000);
  const value = (metric: string) =>
    querySeries(store, parseSeries(params({ from: T0, to: T0 + 10_000, step: 10_000, metric, groupBy: "none" })))
      .series[0].values[0];
  assertEquals([value("p50Ms"), value("p95Ms"), value("maxMs"), value("avgMs")], [10, 19, 20, 10.5]);
});

Deno.test("rows: filters combine, the total is kept, and slowest sorts by duration", () => {
  const { store, add } = setup();
  add(1, "GET", "/api/tasks", 200, 5);
  add(2, "POST", "/api/tasks", 500, 50);
  add(3, "POST", "/api/tasks", 503, 20);
  add(4, "POST", "/health", 500, 90);
  const rows = (o: Record<string, string | number>) =>
    queryRows(store, parseRows(params({ from: T0, to: T0 + 100, ...o })));
  assertEquals(rows({ status: "5xx", route: "/api/tasks" }).rows.map((r) => r.status), [503, 500]);
  assertEquals(rows({ status: "503" }).rows.length, 1);
  assertEquals(rows({ method: "GET,POST", minMs: 20 }).matched, 3);
  const slow = rows({ order: "slowest", limit: 2 });
  assertEquals([slow.matched, ...slow.rows.map((r) => r.durationMs)], [4, 90, 50]);
});

Deno.test("parameters: each bad value names its field", () => {
  const range = { from: 1, to: 100_000 };
  const bad: Array<[string, Record<string, string | number>]> = [
    ["from", { to: 5 }],
    ["from", { from: 9, to: 5 }],
    ["to", { from: 1, to: "soon" }],
    ["step", { ...range, step: 1 }],
    ["step", { from: 1, to: 1e9, step: 1000 }],
    ["metric", { ...range, metric: "magic" }],
    ["metric", { ...range, metric: "errorRatio", status: "5xx" }],
    ["groupBy", { ...range, groupBy: "user" }],
    ["method", { ...range, method: "STEAL" }],
    ["route", { ...range, route: "tasks" }],
    ["status", { ...range, status: "9xx" }],
    ["minMs", { ...range, minMs: -1 }],
  ];
  for (const [field, o] of bad) {
    const e = assertThrows(() => parseSeries(params(o)), BadRequest);
    assertEquals(e.field, field, JSON.stringify(o));
  }
  assertThrows(() => parseRows(params({ ...range, limit: 1e6 })), BadRequest);
});

Deno.test("store: a full history drops the oldest events and moves `since`", () => {
  const { store, add } = setup(10);
  for (let i = 1; i <= 11; i++) add(i, "GET", "/health", 200);
  assertEquals([store.size, store.lastSeq, store.since], [10, 11, T0 + 2]);
  assertEquals(store.after(9).map((e) => e.seq), [10, 11]);
});

Deno.test("store: a millisecond that lost an event is not complete", () => {
  const store = new EventStore(2, () => T0);
  for (let i = 0; i < 3; i++) store.record(req());
  assertEquals([store.size, store.since], [2, T0 + 1]);
});

Deno.test("store: unknown methods share one label and a clock step back keeps the order", () => {
  const { store, add } = setup();
  add(100, "BREW", "/health", 200);
  const second = add(50, "GET", "/health", 200);
  assertEquals(second.time, T0 + 100);
  assertEquals(store.endpoints().map((e) => e.method), ["GET", "OTHER"]);
});

Deno.test("REST: JSON answers, and 400, 404, 405 and 426 for bad calls", async () => {
  const { store, add } = setup();
  add(5, "GET", "/api/tasks", 200);
  const handler = eventsHandler(store);
  const call = async (path: string, init?: RequestInit) => {
    const res = handler(new Request(`http://x/api/v1${path}`, init));
    return [res.status, await res.json()] as const;
  };
  assertEquals((await call("/health"))[1].events, 1);
  assertEquals((await call("/health"))[1].epoch, store.epoch);
  assertEquals((await call(`/requests?from=${T0}&to=${T0 + 10}`))[1].epoch, store.epoch);
  assertEquals((await call("/endpoints"))[1].endpoints, [{ method: "GET", route: "/api/tasks", count: 1 }]);
  assertEquals((await call(`/requests?from=${T0}&to=${T0 + 10}`))[1].rows[0].route, "/api/tasks");
  assertEquals(await call("/series?from=1&to=2&metric=no").then(([s, b]) => [s, b.field]), [400, "metric"]);
  assertEquals((await call("/nope"))[0], 404);
  assertEquals((await call("/health", { method: "POST" }))[0], 405);
  assertEquals((await call("/stream"))[0], 426);
});

// ---------------------------------------------------------------- WebSocket, over a real server

// deno-lint-ignore no-explicit-any
type Message = any;

async function withServer(
  run: (store: EventStore, open: (query: string) => Client) => Promise<void>,
  { store = new EventStore(), maxClients = 10 } = {},
) {
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, eventsHandler(store, { maxClients }));
  const clients: Client[] = [];
  try {
    await run(store, (query) => {
      const c = new Client(`ws://127.0.0.1:${server.addr.port}/api/v1/stream?${query}`);
      clients.push(c);
      return c;
    });
  } finally {
    for (const c of clients) await c.close();
    await server.shutdown();
  }
}

class Client {
  #queue: Message[] = [];
  #waiting: Array<(m: Message) => void> = [];
  #ws: WebSocket;
  closed: Promise<CloseEvent>;
  constructor(url: string) {
    this.#ws = new WebSocket(url);
    this.closed = new Promise((r) => this.#ws.onclose = r);
    this.#ws.onmessage = (m) => {
      const data = JSON.parse(m.data);
      const next = this.#waiting.shift();
      next ? next(data) : this.#queue.push(data);
    };
  }
  next(): Promise<Message> {
    const m = this.#queue.shift();
    return m ? Promise.resolve(m) : new Promise((r) => this.#waiting.push(r));
  }
  async close() {
    this.#ws.close();
    await this.closed;
  }
}
const req = (status = 200, route = "/api/tasks") => ({
  method: "GET",
  route,
  status,
  durationMs: 1,
  injected: false,
});

Deno.test("WebSocket: sends recent history, then matching events as they happen", () =>
  withServer(async (store, open) => {
    store.record(req(500));
    store.record(req(200));
    const c = open("status=5xx&backfillSec=60");
    const hello = await c.next();
    assertEquals([hello.type, hello.resumed, hello.events.length, hello.lastSeq], ["hello", false, 1, 2]);
    store.record(req(200));
    store.record(req(503));
    const live = await c.next();
    assertEquals([live.type, live.events.map((e: Message) => e.status), live.lastSeq], ["events", [503], 4]);
  }));

Deno.test("WebSocket: a reconnect resumes after the last event without a gap or a repeat", () =>
  withServer(async (store, open) => {
    store.record(req());
    const first = open("");
    const { epoch, lastSeq } = await first.next();
    await first.close();
    store.record(req());
    store.record(req());
    const again = await open(`epoch=${epoch}&after=${lastSeq}`).next();
    assertEquals([again.resumed, again.dropped, again.events.map((e: Message) => e.seq)], [true, 0, [2, 3]]);
    // Another process has another epoch: the old position means nothing there.
    const other = await open(`epoch=old&after=${lastSeq}`).next();
    assertEquals([other.resumed, other.events.length], [false, 3]);
  }));

Deno.test("WebSocket: says from when on the events are complete", async () => {
  let now = 100_000;
  const store = new EventStore(10, () => now);
  await withServer(async (store, open) => {
    now = 200_000;
    // Asked for 60 s, so nothing is claimed about the time before.
    assertEquals((await open("backfillSec=60").next()).completeSince, 140_000);
    // The history itself is younger than that.
    const hello = await open("backfillSec=3600").next();
    assertEquals(hello.completeSince, 100_000);
    store.record(req());
    const resume = `epoch=${hello.epoch}&after=1`;
    assertEquals((await open(resume).next()).completeSince, 0);
    for (let i = 0; i < 11; i++) {
      now += 1000;
      store.record(req());
    }
    // Events 1 and 2 left the history while the client was away. It has seen only the first.
    const late = await open(resume).next();
    assertEquals([late.resumed, late.dropped, late.completeSince], [true, 1, 201_001]);
  }, { store });
});

Deno.test("WebSocket: refuses clients over the limit, and a closed one frees its slot", () =>
  withServer(async (_store, open) => {
    const [a, b, c] = [open(""), open(""), open("")];
    await Promise.all([a.next(), b.next()]);
    await c.closed;
    await a.close();
    // The server notices the close a moment after the client.
    await new Promise((r) => setTimeout(r, 50));
    assertEquals((await open("").next()).type, "hello");
  }, { maxClients: 2 }));

Deno.test("WebSocket: a bad query is explained and then closed with 1008", () =>
  withServer(async (_store, open) => {
    const c = open("status=banana");
    const m = await c.next();
    assertEquals([m.type, m.field], ["error", "status"]);
    assert((await c.closed).code === 1008);
  }));
