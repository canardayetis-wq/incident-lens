// Can Arda Yetiş
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

/**
 * The allowed values. Drizzle's `enum` option and the Zod schemas use these constants; the
 * SQL CHECKs below have to spell the values out (a CHECK is plain SQL text), and a test in
 * tests/schema_test.ts proves both lists agree.
 */
export const TASK_STATUSES = ["todo", "in-progress", "done"] as const;
export const TASK_PRIORITIES = ["low", "medium", "high"] as const;
export const ROLES = ["user", "admin"] as const;
export type Role = (typeof ROLES)[number];
export type TaskStatus = (typeof TASK_STATUSES)[number];
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

// Unix seconds, computed by SQLite for every row (a JavaScript Date.now() would run once).
const nowSeconds = sql`(strftime('%s','now'))`;

export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  // Bonus 9: what the user may do. New accounts are "user".
  role: text("role", { enum: ROLES }).notNull().default("user"),
  createdAt: integer("created_at").notNull().default(nowSeconds),
});

// The sessions table is given: a login makes a row, a token finds it.
export const sessions = sqliteTable("sessions", {
  token: text("token").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  expiresAt: integer("expires_at").notNull(),
});

/**
 * A task belongs to exactly one user. Besides the required columns it has my own
 * `description`, `dueDate` (an ISO day such as 2026-12-04) and `updatedAt`.
 * The CHECK constraints make the database itself refuse a bad status or priority,
 * even if some code path forgot to validate.
 */
export const tasks = sqliteTable(
  "tasks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    status: text("status", { enum: TASK_STATUSES }).notNull().default("todo"),
    priority: text("priority", { enum: TASK_PRIORITIES }).notNull().default("medium"),
    dueDate: text("due_date"),
    createdAt: integer("created_at").notNull().default(nowSeconds),
    updatedAt: integer("updated_at").notNull().default(nowSeconds),
    // Bonus 2: DELETE only stamps the time; the row stays and can be restored.
    deletedAt: integer("deleted_at"),
    // Bonus 14: when the task became done, so old done tasks can be purged.
    completedAt: integer("completed_at"),
    // Bonus 12: the stored file name (a UUID, never the uploader's name) and its type.
    attachment: text("attachment"),
    attachmentType: text("attachment_type"),
  },
  (t) => [
    check("tasks_status_check", sql`${t.status} IN ('todo', 'in-progress', 'done')`),
    check("tasks_priority_check", sql`${t.priority} IN ('low', 'medium', 'high')`),
    // Bonus 4: lists filter by owner and status, so one index serves both columns.
    index("idx_tasks_user_status").on(t.userId, t.status),
  ],
);

export type Task = typeof tasks.$inferSelect;
