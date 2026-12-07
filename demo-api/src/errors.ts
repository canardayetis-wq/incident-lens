// Can Arda Yetiş
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "@hono/zod-openapi";
import type { AppEnv } from "./env.ts";

/** The one error shape of this API, also published in the OpenAPI document. */
export const ErrorSchema = z
  .object({
    error: z.string(),
    issues: z
      .array(
        z.object({
          path: z.array(z.union([z.string(), z.number()])),
          message: z.string(),
        }),
      )
      .optional(),
    requestId: z.string().optional(),
  })
  .openapi("Error", {
    example: {
      error: "validation failed",
      issues: [{ path: ["email"], message: "Invalid email address" }],
      requestId: "3f1c2a54-8a0e-4c5b-9f0f-6c3a1d2b7e90",
    },
  });
export type ErrorBody = z.infer<typeof ErrorSchema>;
export type Issue = NonNullable<ErrorBody["issues"]>[number];

/** Every error carries the request id (Bonus 10), so a user can quote it in a report. */
export function fail<S extends ContentfulStatusCode>(
  c: Context<AppEnv>,
  status: S,
  error: string,
  issues?: Issue[],
) {
  const body: ErrorBody = { error, issues, requestId: c.get("requestId") };
  return c.json(body, status);
}

/** Only where and what: Zod's internal details (codes, regex patterns) stay inside. */
type ZodLikeError = {
  issues: readonly { path: readonly PropertyKey[]; message: string }[];
};

export function toIssues(error: ZodLikeError): Issue[] {
  return error.issues.map(({ path, message }) => ({
    path: path.map((p) => (typeof p === "symbol" ? String(p) : p)),
    message,
  }));
}

export function invalid(c: Context<AppEnv>, error: ZodLikeError) {
  return fail(c, 400, "validation failed", toIssues(error));
}
