// Can Arda Yetiş
// Read-only REST and WebSocket API over the request history (docs/DATASOURCE.md). The Tasks API
// Events data source reaches it through Grafana's data source proxy, so it needs no host port or CORS.
import {
  BadRequest,
  type EventStore,
  intParam,
  matches,
  parseFilter,
  parseRows,
  parseSeries,
  queryRows,
  querySeries,
  type RequestEvent,
} from "./events.ts";

const FLUSH_MS = 250;
const PING_MS = 5_000;
/** Most events sent at once when a client connects or resumes, and most kept for a slow client. */
const MAX_BATCH = 5_000;
const MAX_CLIENTS = 100;
const SLOW_CLIENT_BYTES = 1_000_000;
/** A client that has not read its data for this long, or never finished connecting, loses its slot. */
const STALLED_MS = 30_000;

const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });

export function eventsHandler(store: EventStore, { maxClients = MAX_CLIENTS } = {}): (req: Request) => Response {
  let clients = 0;

  function stream(req: Request, params: URLSearchParams): Response {
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return json({ error: "this path is a WebSocket endpoint" }, 426, { upgrade: "websocket" });
    }
    if (clients >= maxClients) return json({ error: "too many live clients" }, 503);
    const { socket, response } = Deno.upgradeWebSocket(req);
    const timers: Array<ReturnType<typeof setInterval>> = [];
    let unsubscribe = () => {};
    // Taken now, not in `onopen`: several upgrades can be under way at once.
    clients++;
    let holdsSlot = true;
    const stop = () => {
      timers.forEach((t) => clearInterval(t));
      clearTimeout(opening);
      unsubscribe();
      if (holdsSlot) clients--;
      holdsSlot = false;
    };
    const opening = setTimeout(() => {
      stop();
      socket.close();
    }, STALLED_MS);
    socket.onclose = stop;
    socket.onerror = stop;
    socket.onopen = () => {
      clearTimeout(opening);
      const send = (message: Record<string, unknown>) => socket.send(JSON.stringify(message));

      // A browser cannot read the HTTP status of a refused upgrade, so a bad query is
      // answered on the open socket and then closed.
      let filter, backfillSec, after;
      try {
        filter = parseFilter(params);
        backfillSec = intParam(params, "backfillSec", { min: 0, max: 3_600, fallback: 60 });
        after = intParam(params, "after", { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
      } catch (e) {
        send({ type: "error", error: (e as Error).message, field: (e as BadRequest).field });
        socket.close(1008, "bad query");
        return;
      }
      const wanted = filter;

      // Same process as before: continue after the last event the client saw. Otherwise send recent history.
      const resumed = after > 0 && params.get("epoch") === store.epoch;
      const now = store.now();
      const history = resumed ? store.after(after) : store.range(now - backfillSec * 1000, now + 1);
      const missed = resumed && history.length ? history[0].seq - after - 1 : 0;
      const backlog = history.filter((e) => matches(e, wanted));
      const events = backlog.slice(-MAX_BATCH);
      const cut = backlog.length - events.length;
      // Every matching event from this time on is delivered. 0: nothing is missing since `after`.
      let completeSince = resumed ? 0 : Math.max(now - backfillSec * 1000, store.since);
      if (missed) completeSince = store.since;
      if (cut) completeSince = backlog[cut - 1].time + 1;
      send({
        type: "hello",
        epoch: store.epoch,
        now,
        lastSeq: store.lastSeq,
        resumed,
        completeSince,
        dropped: missed + cut,
        events,
      });

      let pending: RequestEvent[] = [];
      let dropped = 0;
      let droppedAt = 0;
      let readingAt = performance.now();
      unsubscribe = store.subscribe((e) => {
        if (!matches(e, wanted)) return;
        pending.push(e);
        if (pending.length > MAX_BATCH) {
          droppedAt = pending.shift()!.time;
          dropped++;
        }
      });
      timers.push(setInterval(() => {
        if (socket.readyState !== WebSocket.OPEN) return;
        if (socket.bufferedAmount > SLOW_CLIENT_BYTES) {
          // Keep collecting until it catches up. The slot is freed at once, because the closing
          // handshake needs the client's help.
          if (performance.now() - readingAt > STALLED_MS) {
            stop();
            socket.close(1013, "client too slow");
          }
          return;
        }
        readingAt = performance.now();
        if (!pending.length) return;
        const completeSince = dropped ? droppedAt + 1 : 0;
        send({ type: "events", lastSeq: store.lastSeq, completeSince, dropped, events: pending });
        pending = [];
        dropped = 0;
      }, FLUSH_MS));
      timers.push(setInterval(() => {
        // `now` and the steady beat let the client notice a dead connection and keep its clock aligned.
        if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount <= SLOW_CLIENT_BYTES) {
          send({ type: "ping", now: store.now() });
        }
      }, PING_MS));
    };
    return response;
  }

  return (req) => {
    const { pathname, searchParams } = new URL(req.url);
    const known = ["/api/v1/health", "/api/v1/endpoints", "/api/v1/series", "/api/v1/requests", "/api/v1/stream"];
    if (!known.includes(pathname)) return json({ error: "not found" }, 404);
    if (req.method !== "GET") return json({ error: "method not allowed" }, 405, { allow: "GET" });
    // `epoch` names this history; it changes only when the proxy restarts. `since` moves on eviction.
    const history = () => ({ epoch: store.epoch, since: store.since, now: store.now() });
    try {
      switch (pathname) {
        case "/api/v1/health":
          return json({ ok: true, ...history(), events: store.size, capacity: store.capacity });
        case "/api/v1/endpoints":
          return json({ ...history(), endpoints: store.endpoints() });
        case "/api/v1/series": {
          const q = parseSeries(searchParams);
          return json({ ...history(), metric: q.metric, step: q.step, ...querySeries(store, q) });
        }
        case "/api/v1/requests":
          return json({ ...history(), ...queryRows(store, parseRows(searchParams)) });
        default:
          return stream(req, searchParams);
      }
    } catch (e) {
      if (e instanceof BadRequest) return json({ error: e.message, field: e.field }, 400);
      console.error(e);
      return json({ error: "internal error" }, 500);
    }
  };
}
