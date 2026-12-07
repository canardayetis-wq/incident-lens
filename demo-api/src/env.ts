// Can Arda Yetiş
import type { Role } from "./schema.ts";

/**
 * What middleware stores on the Hono context: the request id (Bonus 10, set for every
 * request) and, after requireAuth, who is calling.
 */
export type AppEnv = {
  Variables: { requestId: string; userId: number; role: Role };
};
