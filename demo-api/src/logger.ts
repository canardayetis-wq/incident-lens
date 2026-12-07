// Can Arda Yetiş
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "./env.ts";
import type { Log } from "./deps.ts";

/** Default: one JSON object per line on stdout, easy to search and to ship to a log tool. */
export const jsonLog: Log = (entry) => console.log(JSON.stringify(entry));

/**
 * Bonus 10: give every request an id, send it back in `x-request-id`, and write one log
 * line after the response is known. Only the path is logged: no query string (a
 * WebSocket token travels there), no headers (Authorization), no body (passwords).
 */
export const requestLogger = (log: Log): MiddlewareHandler<AppEnv> => async (c, next) => {
  const requestId = crypto.randomUUID();
  const start = performance.now();
  c.set("requestId", requestId);
  c.header("x-request-id", requestId);
  await next();
  if (!c.res.headers.has("x-request-id")) {
    try {
      c.res.headers.set("x-request-id", requestId);
    } catch {
      // some responses (a WebSocket upgrade) have read-only headers
    }
  }
  log({
    time: new Date().toISOString(),
    level: c.res.status >= 500 ? "error" : "info",
    requestId,
    method: c.req.method,
    path: c.req.path,
    status: c.res.status,
    ms: Math.round(performance.now() - start),
    userId: c.get("userId") ?? null,
  });
};
