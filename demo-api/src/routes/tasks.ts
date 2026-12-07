// Can Arda Yetiş
import { createRoute } from "@hono/zod-openapi";
import { and, asc, count, eq, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import type { Api, Deps } from "../deps.ts";
import { fail } from "../errors.ts";
import { tasks } from "../schema.ts";
import {
  ListQuery,
  OkSchema,
  TaskBody,
  type TaskInput,
  TaskPage,
  TaskParams,
  TaskSchema,
} from "../validation.ts";
import { bearer, errors, jsonBody, jsonOf } from "./common.ts";

const tag = ["tasks"];

const list = createRoute({
  method: "get",
  path: "/api/tasks",
  tags: tag,
  security: bearer,
  summary: "One page of my tasks, optionally only one status",
  request: { query: ListQuery },
  responses: { 200: jsonOf(TaskPage, "A page of tasks"), ...errors(400, 401) },
});

const create = createRoute({
  method: "post",
  path: "/api/tasks",
  tags: tag,
  security: bearer,
  request: { body: jsonBody(TaskBody) },
  responses: { 201: jsonOf(TaskSchema, "The new task"), ...errors(400, 401) },
});

const getOne = createRoute({
  method: "get",
  path: "/api/tasks/{id}",
  tags: tag,
  security: bearer,
  request: { params: TaskParams },
  responses: { 200: jsonOf(TaskSchema, "The task"), ...errors(401, 404) },
});

const update = createRoute({
  method: "put",
  path: "/api/tasks/{id}",
  tags: tag,
  security: bearer,
  summary: "Replace a task (fields left out get their defaults)",
  request: { params: TaskParams, body: jsonBody(TaskBody) },
  responses: { 200: jsonOf(TaskSchema, "The updated task"), ...errors(400, 401, 404) },
});

const remove = createRoute({
  method: "delete",
  path: "/api/tasks/{id}",
  tags: tag,
  security: bearer,
  summary: "Delete a task (soft: it can be restored)",
  request: { params: TaskParams },
  responses: { 200: jsonOf(OkSchema, "Deleted"), ...errors(401, 404) },
});

const restore = createRoute({
  method: "post",
  path: "/api/tasks/{id}/restore",
  tags: tag,
  security: bearer,
  summary: "Bring a deleted task back",
  request: { params: TaskParams },
  responses: { 200: jsonOf(TaskSchema, "The restored task"), ...errors(401, 404) },
});

const now = sql`(strftime('%s','now'))`;

/** completedAt follows the status: stamped when a task becomes done, cleared otherwise. */
const completedAtFor = (input: TaskInput): SQL | null =>
  input.status === "done" ? sql`coalesce(${tasks.completedAt}, ${now})` : null;

/**
 * R4: every query goes through `own`: the id AND the owner must match, and a deleted task
 * is invisible (Bonus 2). So another user's task, a deleted one and a missing one all
 * look the same: 404.
 */
export const own = (id: number, userId: number) =>
  and(eq(tasks.id, id), eq(tasks.userId, userId), isNull(tasks.deletedAt));

export function registerTaskRoutes(app: Api, deps: Deps) {
  const { database, events, cache } = deps;

  // R6: page, limit and status; `total` uses the same filter as `items`.
  app.openapi(list, async (c) => {
    const { page, limit, status } = c.req.valid("query");
    const filter = and(
      eq(tasks.userId, c.get("userId")),
      isNull(tasks.deletedAt),
      status ? eq(tasks.status, status) : undefined,
    );
    const [items, [{ total }]] = await database.use((db) =>
      Promise.all([
        db.select().from(tasks).where(filter).orderBy(asc(tasks.id)).limit(limit)
          .offset((page - 1) * limit),
        db.select({ total: count() }).from(tasks).where(filter),
      ])
    );
    return c.json({ items, page, limit, total }, 200);
  });

  app.openapi(create, async (c) => {
    const input = c.req.valid("json");
    const userId = c.get("userId");
    const [task] = await database.use((db) =>
      db.insert(tasks)
        .values({ ...input, userId, completedAt: input.status === "done" ? now : null })
        .returning()
    );
    await events.emit({ type: "created", userId, task });
    return c.json(task, 201);
  });

  // Bonus 16: answered from the cache when possible.
  app.openapi(getOne, async (c) => {
    const { id } = c.req.valid("param");
    const userId = c.get("userId");
    const cached = await cache.get(userId, id);
    if (cached) return c.json(cached, 200);
    const [task] = await database.use((db) =>
      db.select().from(tasks).where(own(id, userId))
    );
    if (!task) return fail(c, 404, "task not found");
    await cache.set(userId, task);
    return c.json(task, 200);
  });

  app.openapi(update, async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const userId = c.get("userId");
    const [task] = await database.use((db) =>
      db.update(tasks)
        .set({ ...input, completedAt: completedAtFor(input), updatedAt: now })
        .where(own(id, userId))
        .returning()
    );
    if (!task) return fail(c, 404, "task not found");
    await events.emit({ type: "updated", userId, task });
    return c.json(task, 200);
  });

  // Bonus 2: soft delete. The row stays, stamped with deletedAt.
  app.openapi(remove, async (c) => {
    const { id } = c.req.valid("param");
    const userId = c.get("userId");
    const [task] = await database.use((db) =>
      db.update(tasks).set({ deletedAt: now }).where(own(id, userId)).returning()
    );
    if (!task) return fail(c, 404, "task not found");
    await events.emit({ type: "deleted", userId, task });
    return c.json({ ok: true as const }, 200);
  });

  // Bonus 2: only a deleted task of mine can be restored; anything else is 404.
  app.openapi(restore, async (c) => {
    const { id } = c.req.valid("param");
    const userId = c.get("userId");
    const [task] = await database.use((db) =>
      db.update(tasks)
        .set({ deletedAt: null, updatedAt: now })
        .where(
          and(eq(tasks.id, id), eq(tasks.userId, userId), isNotNull(tasks.deletedAt)),
        )
        .returning()
    );
    if (!task) return fail(c, 404, "task not found");
    await events.emit({ type: "restored", userId, task });
    return c.json(task, 200);
  });
}
