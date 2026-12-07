// Can Arda Yetiş
import { createRoute, z } from "@hono/zod-openapi";
import { and, asc, count, eq, isNull } from "drizzle-orm";
import type { Api, Deps } from "../deps.ts";
import type { Drizzle } from "../db.ts";
import { requireRole } from "../auth.ts";
import { ROLES, tasks, users } from "../schema.ts";
import { bearer, errors, jsonOf } from "./common.ts";

const AdminUser = z
  .object({
    id: z.number().int(),
    email: z.string(),
    role: z.enum(ROLES),
    createdAt: z.number().int(),
    taskCount: z.number().int(),
  })
  .openapi("AdminUser");

const listUsers = createRoute({
  method: "get",
  path: "/api/admin/users",
  tags: ["admin"],
  security: bearer,
  summary: "All users with their number of tasks (admins only)",
  middleware: [requireRole("admin")] as const,
  responses: {
    200: jsonOf(z.object({ items: z.array(AdminUser) }), "Every user"),
    ...errors(401, 403),
  },
});

/**
 * Bonus 3 + 9: every user with their number of (not deleted) tasks in ONE query. The
 * LEFT JOIN keeps users without tasks (count 0); GROUP BY folds the joined rows per user.
 */
export function usersWithTaskCounts(db: Drizzle) {
  return db
    .select({
      id: users.id,
      email: users.email,
      role: users.role,
      createdAt: users.createdAt,
      taskCount: count(tasks.id),
    })
    .from(users)
    .leftJoin(tasks, and(eq(tasks.userId, users.id), isNull(tasks.deletedAt)))
    .groupBy(users.id)
    .orderBy(asc(users.id));
}

/**
 * Bonus 3: the classic N+1, only for scripts/n_plus_one.ts. One query for the users,
 * then one more query per user: 1 + N round trips, growing with the number of users.
 */
export async function usersWithTaskCountsNaive(db: Drizzle) {
  const all = await db.select().from(users).orderBy(asc(users.id));
  const result = [];
  for (const user of all) {
    const [{ n }] = await db.select({ n: count() }).from(tasks)
      .where(and(eq(tasks.userId, user.id), isNull(tasks.deletedAt)));
    const { id, email, role, createdAt } = user;
    result.push({ id, email, role, createdAt, taskCount: n });
  }
  return result;
}

/** Bonus 9: an admin-only route. requireAuth (on /api/*) runs first, then requireRole. */
export function registerAdminRoutes(app: Api, { database }: Deps) {
  app.openapi(listUsers, async (c) => {
    const items = await database.use((db) => usersWithTaskCounts(db));
    return c.json({ items }, 200);
  });
}
