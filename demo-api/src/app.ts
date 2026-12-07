// Can Arda Yetiş
import { OpenAPIHono } from "@hono/zod-openapi";
import { swaggerUI } from "@hono/swagger-ui";
import { HTTPException } from "hono/http-exception";
import type { Db } from "./db.ts";
import type { AppEnv } from "./env.ts";
import { type Config, loadConfig } from "./config.ts";
import type { Deps, Log, Onboarding } from "./deps.ts";
import { jwtTokens, requireAuth, sessionTokens } from "./auth.ts";
import { TaskEvents } from "./events.ts";
import { fail, invalid } from "./errors.ts";
import { jsonLog, requestLogger } from "./logger.ts";
import { tasks } from "./schema.ts";
import { registerHealth } from "./routes/health.ts";
import { registerAuthRoutes } from "./routes/auth.ts";
import { registerTaskRoutes } from "./routes/tasks.ts";
import { registerAdminRoutes } from "./routes/admin.ts";
import { createTaskCache } from "./features/cache.ts";
import { createLoginGuard } from "./features/ratelimit.ts";
import { registerSummary } from "./features/summary.ts";
import { registerAttachments } from "./features/attachments.ts";
import { registerLive } from "./features/live.ts";

export type AppOptions = {
  config?: Config;
  kv?: Deno.Kv | null;
  log?: Log;
  /** null turns the welcome task off; a function replaces it (tests use this). */
  onboarding?: Onboarding | null;
};

/** Bonus 2: the first task every new account gets, inside the register transaction. */
export const welcomeTask: Onboarding = async (tx, userId) => {
  await tx.insert(tasks).values({
    userId,
    title: "Welcome! Try changing my status",
    description: "Created together with your account in one transaction.",
  });
};

/** Build the whole application around a database, so tests can give it their own. */
export function createApp(database: Db, options: AppOptions = {}) {
  const config = options.config ?? loadConfig({});
  const kv = options.kv ?? null;
  const events = new TaskEvents();
  const deps: Deps = {
    database,
    config,
    kv,
    events,
    tokens: config.AUTH_STRATEGY === "session"
      ? sessionTokens(database)
      : jwtTokens(config.JWT_SECRET),
    cache: createTaskCache(kv, events),
    loginGuard: createLoginGuard(kv),
    onboarding: options.onboarding !== undefined
      ? options.onboarding
      : (config.WELCOME_TASK ? welcomeTask : null),
    log: options.log ?? jsonLog,
  };

  const app = new OpenAPIHono<AppEnv>({
    // R5: a request that fails its Zod schema answers in the one error shape. A path id
    // that is not a number cannot name a task, so it is a 404 like any unknown task.
    defaultHook: (result, c) => {
      if (result.success) return;
      if (result.target === "param") return fail(c, 404, "task not found");
      return invalid(c, result.error);
    },
  });

  app.use("*", requestLogger(deps.log)); // Bonus 10: first, so it sees every request
  app.use("/api/*", requireAuth(deps.tokens)); // R3: every /api route needs a token

  registerHealth(app, deps);
  registerAuthRoutes(app, deps);
  registerTaskRoutes(app, deps);
  registerAdminRoutes(app, deps);
  registerSummary(app, deps);
  registerAttachments(app, deps);
  registerLive(app, deps);

  // Bonus 8: the document is generated from the same Zod schemas that validate.
  app.openAPIRegistry.registerComponent("securitySchemes", "Bearer", {
    type: "http",
    scheme: "bearer",
    bearerFormat: config.AUTH_STRATEGY === "jwt" ? "JWT" : "opaque session token",
  });
  app.doc("/openapi.json", {
    openapi: "3.0.0",
    info: {
      title: "Tasks API",
      version: "1.0.0",
      description: "MIS 233 Assignment 5 by Can Arda Yetiş",
    },
  });
  app.get("/docs", swaggerUI({ url: "/openapi.json", persistAuthorization: true }));

  // R5: every failure leaves in the same shape.
  app.notFound((c) => fail(c, 404, "not found"));
  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      // The JSON validator throws these; the route table promises 400 for a bad body.
      if (err.message.startsWith("Malformed JSON")) {
        return fail(c, 400, "body must be valid JSON");
      }
      if (err.status === 415) {
        return fail(c, 400, "body must be JSON (content-type: application/json)");
      }
      return fail(c, err.status, err.message);
    }
    console.error(err); // the details go to the server log, never to the client
    return fail(c, 500, "internal error");
  });

  return Object.assign(app, { deps });
}
