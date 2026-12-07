// Can Arda Yetiş
import { z } from "zod";

/** The secrets that are fine on a laptop and never in production. */
const DEV_SECRETS = ["dev-secret", "change-me"];

/** "" in a .env file means "not set", so the default applies. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === "" ? undefined : v), schema);

/**
 * Bonus 11: every setting is read once, here, and checked. The rest of the code receives
 * a typed Config and never calls Deno.env.get itself.
 */
const ConfigSchema = z
  .object({
    APP_ENV: optional(
      z.enum(["development", "test", "production"]).default("development"),
    ),
    PORT: optional(z.coerce.number().int().min(1).max(65535).default(8000)),
    DATABASE_URL: optional(z.string().min(1).default("file:./tasks.db")),
    // Only for a hosted libSQL database (Turso, Bonus 19).
    DATABASE_AUTH_TOKEN: optional(z.string().min(1).optional()),
    DB_POOL_SIZE: optional(z.coerce.number().int().min(1).max(32).default(4)),
    AUTH_STRATEGY: optional(z.enum(["jwt", "session"]).default("jwt")),
    JWT_SECRET: optional(z.string().min(1).default("dev-secret")),
    ADMIN_EMAIL: optional(z.string().trim().toLowerCase().pipe(z.email()).optional()),
    // Deno KV file (cache, rate limit). Unset = Deno's default location for this script.
    KV_PATH: optional(z.string().min(1).optional()),
    UPLOAD_DIR: optional(z.string().min(1).default("./uploads")),
    WELCOME_TASK: optional(z.stringbool().default(true)),
  })
  .superRefine((c, ctx) => {
    if (c.APP_ENV !== "production") return;
    if (DEV_SECRETS.includes(c.JWT_SECRET) || c.JWT_SECRET.length < 32) {
      ctx.addIssue({
        code: "custom",
        path: ["JWT_SECRET"],
        message: "production needs a random JWT_SECRET of at least 32 characters",
      });
    }
  });

export type Config = z.infer<typeof ConfigSchema>;

export class ConfigError extends Error {}

/** Parse the environment (or any record, for tests). Throws one readable message. */
export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = ConfigSchema.safeParse(env);
  if (parsed.success) return parsed.data;
  const lines = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`);
  throw new ConfigError(`Invalid configuration:\n${lines.join("\n")}`);
}
