// Can Arda Yetiş
// Bonus 3: GET /api/me/summary, plus a deliberately naive version for the N+1 demo.
import { createRoute, z } from "@hono/zod-openapi";
import { and, count, eq, isNull } from "drizzle-orm";
import type { Api, Deps } from "../deps.ts";
import type { Drizzle } from "../db.ts";
import { bearer, errors, jsonOf } from "../routes/common.ts";
import { TASK_STATUSES, tasks, type TaskStatus } from "../schema.ts";

export type Summary = Record<TaskStatus, number> & { total: number };

const SummarySchema = z
  .object({
    "todo": z.number().int(),
    "in-progress": z.number().int(),
    "done": z.number().int(),
    total: z.number().int(),
  })
  .openapi("TaskSummary");

const emptySummary = (): Summary => ({
  "todo": 0,
  "in-progress": 0,
  "done": 0,
  total: 0,
});

/** The good version: ONE query, grouped by status. Statuses without tasks stay 0. */
export async function summaryOneQuery(db: Drizzle, userId: number): Promise<Summary> {
  const rows = await db
    .select({ status: tasks.status, n: count() })
    .from(tasks)
    .where(and(eq(tasks.userId, userId), isNull(tasks.deletedAt)))
    .groupBy(tasks.status);
  const summary = emptySummary();
  for (const { status, n } of rows) {
    summary[status] = n;
    summary.total += n;
  }
  return summary;
}

/**
 * The naive version, only for scripts/n_plus_one.ts: load all the tasks, then ask the
 * database once more for every status. It sends 1 + (number of statuses) queries and
 * pulls every row into memory just to count them.
 */
export async function summaryNaive(db: Drizzle, userId: number): Promise<Summary> {
  const mine = and(eq(tasks.userId, userId), isNull(tasks.deletedAt));
  const all = await db.select().from(tasks).where(mine);
  const summary = emptySummary();
  for (const status of TASK_STATUSES) {
    const rows = await db.select({ n: count() }).from(tasks)
      .where(and(mine, eq(tasks.status, status)));
    summary[status] = rows[0]?.n ?? 0;
    summary.total += summary[status];
  }
  if (summary.total !== all.length) throw new Error("summary does not match the tasks");
  return summary;
}

const getSummary = createRoute({
  method: "get",
  path: "/api/me/summary",
  tags: ["tasks"],
  security: bearer,
  summary: "How many of my tasks are in each status",
  responses: {
    200: jsonOf(
      SummarySchema,
      "Counts per status and the total (deleted tasks excluded)",
    ),
    ...errors(401),
  },
});

export function registerSummary(app: Api, { database }: Deps) {
  app.openapi(getSummary, async (c) => {
    const summary = await database.use((db) => summaryOneQuery(db, c.get("userId")));
    return c.json(summary, 200);
  });
}
