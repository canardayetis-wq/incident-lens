// Can Arda Yetiş
// Bonus 16: cache GET /api/tasks/:id in Deno KV.
import type { Task } from "../schema.ts";
import type { TaskEvents } from "../events.ts";

/** The task routes use this; it must never return one user's task to another user. */
export interface TaskCache {
  get(userId: number, id: number): Promise<Task | null>;
  set(userId: number, task: Task): Promise<void>;
  delete(userId: number, id: number): Promise<void>;
}

/** No cache: every read goes to the database. */
export const noCache: TaskCache = {
  get: () => Promise.resolve(null),
  set: () => Promise.resolve(),
  delete: () => Promise.resolve(),
};

const TTL_MS = 60_000;

/** The user id is part of the key, so one user can never read another user's entry. */
const key = (userId: number, id: number) => ["task", userId, id];

/**
 * Build the cache for the app: KV when given, otherwise no cache. Entries live 60 s and
 * are deleted as soon as the task is updated, deleted or restored.
 */
export function createTaskCache(kv: Deno.Kv | null, events: TaskEvents): TaskCache {
  if (!kv) return noCache;
  const cache: TaskCache = {
    async get(userId, id) {
      return (await kv.get<Task>(key(userId, id))).value;
    },
    async set(userId, task) {
      await kv.set(key(userId, task.id), task, { expireIn: TTL_MS });
    },
    async delete(userId, id) {
      await kv.delete(key(userId, id));
    },
  };
  events.on(({ type, userId, task }) => {
    // A new task cannot be cached yet, so "created" needs nothing.
    if (type !== "created") return cache.delete(userId, task.id);
  });
  return cache;
}
