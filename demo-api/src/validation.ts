// Can Arda Yetiş
// One set of Zod schemas: they validate requests (R5) and describe the API (Bonus 8).
import { z } from "@hono/zod-openapi";
import { TASK_PRIORITIES, TASK_STATUSES } from "./schema.ts";

const Email = z.string().trim().toLowerCase().pipe(z.email()).openapi({
  example: "ada@example.com",
});

/**
 * Registration. The email is trimmed and lower-cased first, so " A@Example.com" and
 * "a@example.com" are the same account. bcrypt only reads the first 72 bytes of a
 * password, so longer ones are refused instead of silently cut.
 */
export const Credentials = z
  .object({
    email: Email,
    password: z.string().min(8).max(72).openapi({ example: "secret123" }),
  })
  .openapi("Credentials");

/**
 * Login only checks the shape: a wrong password of any length must reach the password
 * check and answer 401, not 400 (the length rule belongs to registration).
 */
export const LoginBody = z
  .object({
    email: Email,
    password: z.string().min(1).max(1000).openapi({ example: "secret123" }),
  })
  .openapi("Login");

/** POST and PUT on a task take the same body (PUT replaces the whole task). */
export const TaskBody = z
  .object({
    title: z.string().trim().min(1).max(100).openapi({ example: "Write the README" }),
    description: z.string().trim().max(500).nullable().default(null).openapi({
      example: "curl output for every route",
    }),
    status: z.enum(TASK_STATUSES).default("todo"),
    priority: z.enum(TASK_PRIORITIES).default("medium"),
    dueDate: z.iso.date().nullable().default(null).openapi({ example: "2026-12-04" }),
  })
  .openapi("TaskBody");
export type TaskInput = z.infer<typeof TaskBody>;

/** The query string of GET /api/tasks. Query values arrive as text, hence coerce. */
export const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1).openapi({ example: 1 }),
  limit: z.coerce.number().int().min(1).max(100).default(20).openapi({ example: 20 }),
  status: z.enum(TASK_STATUSES).optional(),
});

/**
 * A task id in the path: only plain digits without a leading zero. (A bare
 * `z.coerce.number()` would also accept "1e0", "0x1" or " 1" as task 1.) Anything else
 * cannot name a task, so the route answers 404.
 */
export const TaskId = z.string().regex(/^[1-9][0-9]{0,15}$/).transform(Number);
export const TaskParams = z.object({
  id: TaskId.openapi({ param: { name: "id", in: "path" }, example: 1 }),
});

// ---------- Response shapes (for the OpenAPI document) ----------

export const TaskSchema = z
  .object({
    id: z.number().int(),
    userId: z.number().int(),
    title: z.string(),
    description: z.string().nullable(),
    status: z.enum(TASK_STATUSES),
    priority: z.enum(TASK_PRIORITIES),
    dueDate: z.string().nullable(),
    createdAt: z.number().int().openapi({ description: "Unix seconds" }),
    updatedAt: z.number().int(),
    deletedAt: z.number().int().nullable(),
    completedAt: z.number().int().nullable(),
    attachment: z.string().nullable(),
    attachmentType: z.string().nullable(),
  })
  .openapi("Task");

export const TaskPage = z
  .object({
    items: z.array(TaskSchema),
    page: z.number().int(),
    limit: z.number().int(),
    total: z.number().int(),
  })
  .openapi("TaskPage");

export const PublicUser = z
  .object({ id: z.number().int(), email: z.string() })
  .openapi("User");

export const TokenSchema = z.object({ token: z.string() }).openapi("Token");
export const OkSchema = z.object({ ok: z.literal(true) }).openapi("Ok");
