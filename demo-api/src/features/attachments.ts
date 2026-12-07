// Can Arda Yetiş
// Bonus 12: upload and download a task image.
import { createRoute, z } from "@hono/zod-openapi";
import { sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import type { Api, Deps } from "../deps.ts";
import type { AppEnv } from "../env.ts";
import { fail } from "../errors.ts";
import { bearer, errors, jsonOf } from "../routes/common.ts";
import { own } from "../routes/tasks.ts";
import { tasks } from "../schema.ts";
import { TaskParams, TaskSchema } from "../validation.ts";

const MAX_BYTES = 1_000_000;
const tag = ["attachments"];

/** Allowed types: the extension we store and the magic bytes every such file starts with. */
const TYPES: Record<string, { ext: string; magic: number[] }> = {
  "image/png": { ext: ".png", magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  "image/jpeg": { ext: ".jpg", magic: [0xff, 0xd8, 0xff] },
};

/**
 * Runs before the form is parsed: an upload that announces more than 1 MB (plus a margin
 * for the form's boundaries) is refused before its body is read into memory.
 */
const limitSize: MiddlewareHandler<AppEnv> = async (c, next) => {
  const declared = Number(c.req.header("content-length") ?? 0);
  if (declared > MAX_BYTES + 16_384) return fail(c, 413, "file too large (max 1 MB)");
  await next();
};

/**
 * Describes the form for the docs page, so /docs shows a file picker. The schema accepts
 * anything on purpose: the route itself answers 400, 413 and 415 with precise messages.
 */
const UploadForm = z.object({
  file: z
    .union([z.instanceof(File), z.string()])
    .optional()
    .openapi({ type: "string", format: "binary", description: "PNG or JPEG, max 1 MB" }),
});

const upload = createRoute({
  method: "post",
  path: "/api/tasks/{id}/attachment",
  tags: tag,
  security: bearer,
  summary: "Attach a PNG or JPEG (max 1 MB) to a task; multipart form field `file`",
  middleware: [limitSize] as const,
  request: {
    params: TaskParams,
    body: { content: { "multipart/form-data": { schema: UploadForm } } },
  },
  responses: {
    200: jsonOf(TaskSchema, "The task with its new attachment"),
    ...errors(400, 401, 404, 413, 415),
  },
});

const download = createRoute({
  method: "get",
  path: "/api/tasks/{id}/attachment",
  tags: tag,
  security: bearer,
  summary: "Download the task's attachment",
  request: { params: TaskParams },
  responses: {
    200: {
      description: "The image bytes",
      content: {
        "image/png": { schema: z.string().openapi({ format: "binary" }) },
        "image/jpeg": { schema: z.string().openapi({ format: "binary" }) },
      },
    },
    ...errors(401, 404),
  },
});

export function registerAttachments(app: Api, deps: Deps) {
  const { database, events, config } = deps;
  const dir = config.UPLOAD_DIR;

  app.openapi(upload, async (c) => {
    const { id } = c.req.valid("param");
    const userId = c.get("userId");
    const [current] = await database.use((db) =>
      db.select().from(tasks).where(own(id, userId))
    );
    if (!current) return fail(c, 404, "task not found");

    const file = (await c.req.parseBody())["file"];
    if (!(file instanceof File)) return fail(c, 400, "file required");
    if (file.size > MAX_BYTES) return fail(c, 413, "file too large (max 1 MB)");
    const kind = TYPES[file.type];
    if (!kind) return fail(c, 415, "only image/png and image/jpeg are allowed");

    // The type comes from the client, so also check the real first bytes.
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!kind.magic.every((b, i) => bytes[i] === b)) {
      return fail(c, 415, "file content does not match its type");
    }

    // The stored name is generated; the uploader's file name is never used.
    const name = crypto.randomUUID() + kind.ext;
    await Deno.mkdir(dir, { recursive: true });
    await Deno.writeFile(`${dir}/${name}`, bytes);

    const [task] = await database.use((db) =>
      db.update(tasks)
        .set({
          attachment: name,
          attachmentType: file.type,
          updatedAt: sql`(strftime('%s','now'))`,
        })
        .where(own(id, userId))
        .returning()
    );
    if (!task) { // deleted while we were saving
      await removeFile(dir, name);
      return fail(c, 404, "task not found");
    }
    if (current.attachment) await removeFile(dir, current.attachment);
    await events.emit({ type: "updated", userId, task });
    return c.json(task, 200);
  });

  app.openapi(download, async (c) => {
    const { id } = c.req.valid("param");
    const [task] = await database.use((db) =>
      db.select({ name: tasks.attachment, type: tasks.attachmentType })
        .from(tasks).where(own(id, c.get("userId")))
    );
    if (!task?.name || !task.type) return fail(c, 404, "attachment not found");
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = await Deno.readFile(`${dir}/${task.name}`);
    } catch (err) {
      if (err instanceof Deno.errors.NotFound) {
        return fail(c, 404, "attachment not found");
      }
      throw err;
    }
    return c.body(bytes, 200, {
      "content-type": task.type,
      // Never let a browser guess a different type for these bytes.
      "x-content-type-options": "nosniff",
    });
  });
}

async function removeFile(dir: string, name: string) {
  try {
    await Deno.remove(`${dir}/${name}`);
  } catch (err) {
    if (!(err instanceof Deno.errors.NotFound)) throw err;
  }
}
