// Can Arda Yetiş
// Bonus 13: WebSocket live updates.
import { z } from "@hono/zod-openapi";
import type { Api, Deps } from "../deps.ts";
import { fail } from "../errors.ts";
import { errors } from "../routes/common.ts";

/** The query of GET /ws. A token is a JWT or a session id: never empty, never huge. */
const WsQuery = z.object({
  token: z.string().min(1).max(4096).openapi({
    description: "the token from /auth/login",
  }),
});

/** setTimeout cannot wait longer than this (about 24.8 days). */
const MAX_DELAY = 2 ** 31 - 1;

/**
 * `GET /ws?token=...`: a browser cannot set an Authorization header on a WebSocket, so the
 * token travels in the query. It is checked BEFORE the upgrade, so a bad token gets a
 * plain 401 in the usual error shape. (The request logger records only the path, never
 * the query string, so the token does not end up in the logs.)
 */
export function registerLive(app: Api, deps: Deps) {
  // user id -> that user's open sockets (one per browser tab)
  const sockets = new Map<number, Set<WebSocket>>();

  const remove = (userId: number, socket: WebSocket) => {
    const set = sockets.get(userId);
    if (!set) return;
    set.delete(socket);
    if (set.size === 0) sockets.delete(userId); // no empty sets left behind
  };

  // Registered once per app: every task change goes only to the owner's sockets.
  deps.events.on(({ type, userId, task }) => {
    const message = JSON.stringify({ type, task });
    for (const socket of sockets.get(userId) ?? []) {
      if (socket.readyState === WebSocket.OPEN) socket.send(message);
    }
  });

  app.get("/ws", async (c) => {
    const query = WsQuery.safeParse(c.req.query());
    const who = query.success ? await deps.tokens.verify(query.data.token) : null;
    if (!who) return fail(c, 401, "unauthorized");

    if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
      return fail(c, 426, "this endpoint needs a WebSocket upgrade request");
    }

    const { socket, response } = Deno.upgradeWebSocket(c.req.raw);
    const userId = who.userId;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const cleanUp = () => {
      clearTimeout(expiry);
      remove(userId, socket);
    };

    socket.onopen = () => {
      let set = sockets.get(userId);
      if (!set) sockets.set(userId, set = new Set());
      set.add(socket);
      socket.send(JSON.stringify({ type: "hello" }));
      // A token is only valid until it expires; the open socket must not outlive it.
      // The client gets told why, then the socket closes (4001 is ours: "token expired").
      const left = Math.min(Math.max(0, who.expiresAt - Date.now()), MAX_DELAY);
      expiry = setTimeout(() => {
        if (socket.readyState !== WebSocket.OPEN) return;
        socket.send(JSON.stringify({ type: "expired" }));
        socket.close(4001, "token expired");
      }, left);
    };
    socket.onclose = cleanUp;
    socket.onerror = cleanUp;
    return response;
  });

  // Not an OpenAPI route (an upgrade has no JSON answer), but described in the docs too.
  app.openAPIRegistry.registerPath({
    method: "get",
    path: "/ws",
    tags: ["live"],
    summary:
      "WebSocket of my task changes ({ type, task }); closes when the token expires",
    request: { query: WsQuery },
    responses: {
      101: { description: "Switching to the WebSocket protocol" },
      ...errors(401, 426),
    },
  });
}
