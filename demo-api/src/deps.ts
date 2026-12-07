// Can Arda Yetiş
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Config } from "./config.ts";
import type { Db, Drizzle } from "./db.ts";
import type { AppEnv } from "./env.ts";
import type { TaskEvents } from "./events.ts";
import type { TokenService } from "./auth.ts";
import type { TaskCache } from "./features/cache.ts";
import type { LoginGuard } from "./features/ratelimit.ts";

export type Api = OpenAPIHono<AppEnv>;

/** The connection a transaction callback receives. */
export type Tx = Parameters<Parameters<Drizzle["transaction"]>[0]>[0];

/** Runs inside the registration transaction (Bonus 2): the default adds a welcome task. */
export type Onboarding = (tx: Tx, userId: number) => Promise<void>;

/** One JSON log line (Bonus 10). */
export type LogEntry = Record<string, unknown>;
export type Log = (entry: LogEntry) => void;

/** Everything a route or feature needs, built once in createApp and passed down. */
export type Deps = {
  database: Db;
  config: Config;
  tokens: TokenService;
  events: TaskEvents;
  /** Deno KV, when the process opened one (cache and rate limit use it). */
  kv: Deno.Kv | null;
  cache: TaskCache;
  loginGuard: LoginGuard;
  onboarding: Onboarding | null;
  log: Log;
};
