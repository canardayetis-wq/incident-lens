// Can Arda Yetiş
import { createRoute, z } from "@hono/zod-openapi";
import { sql } from "drizzle-orm";
import type { Api, Deps } from "../deps.ts";
import { jsonOf } from "./common.ts";
import { ErrorSchema } from "../errors.ts";

const Ok = z.object({ ok: z.literal(true) });
const Ready = z.object({ ready: z.literal(true) });
// Not ready is a failure too, so it also carries the error shape (with the request id).
const NotReady = ErrorSchema.extend({ ready: z.literal(false) });

export function registerHealth(app: Api, { database }: Deps) {
  // Given in the starter.
  app.openapi(
    createRoute({
      method: "get",
      path: "/health",
      tags: ["health"],
      responses: { 200: jsonOf(Ok, "The API answers") },
    }),
    (c) => c.json({ ok: true as const }, 200),
  );

  // Bonus 11: liveness. Only says that the process runs; never touches the database,
  // so a slow database does not make the platform restart a healthy process.
  app.openapi(
    createRoute({
      method: "get",
      path: "/healthz",
      tags: ["health"],
      responses: { 200: jsonOf(Ok, "The process is up") },
    }),
    (c) => c.json({ ok: true as const }, 200),
  );

  // Bonus 11: readiness. Can this instance serve requests right now? Asks the database.
  app.openapi(
    createRoute({
      method: "get",
      path: "/readyz",
      tags: ["health"],
      responses: {
        200: jsonOf(Ready, "The database answers"),
        503: jsonOf(NotReady, "The database does not answer"),
      },
    }),
    async (c) => {
      try {
        await database.use((db) => db.run(sql`SELECT 1`));
        return c.json({ ready: true as const }, 200);
      } catch (err) {
        console.error("readiness check failed", err); // the reason stays in the log
        return c.json({
          ready: false as const,
          error: "database not ready",
          requestId: c.get("requestId"),
        }, 503);
      }
    },
  );
}
