// Can Arda Yetiş
// Bonus 14: background jobs.
import { and, eq, lt, sql } from "drizzle-orm";
import type { Drizzle } from "./db.ts";
import { tasks } from "./schema.ts";

/**
 * Hard-delete tasks that became done more than `days` days ago and return how many rows
 * went. With `uploadDir` it also deletes their attached images (Bonus 12), so no file is
 * left behind without a task. Running it again finds nothing new, so it is idempotent.
 */
export async function purgeOldDone(
  db: Drizzle,
  days: number,
  uploadDir?: string,
): Promise<number> {
  const cutoff = sql`(strftime('%s','now') - ${days * 86400})`;
  const removed = await db.delete(tasks)
    .where(and(eq(tasks.status, "done"), lt(tasks.completedAt, cutoff)))
    .returning({ id: tasks.id, attachment: tasks.attachment });

  if (uploadDir) {
    for (const { attachment } of removed) {
      if (!attachment) continue;
      try {
        // The name is our own UUID from the database, never user input.
        await Deno.remove(`${uploadDir}/${attachment}`);
      } catch (err) {
        if (!(err instanceof Deno.errors.NotFound)) throw err; // already gone is fine
      }
    }
  }
  return removed.length;
}
