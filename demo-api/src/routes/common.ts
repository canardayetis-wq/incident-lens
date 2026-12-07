// Can Arda Yetiş
import { ErrorSchema } from "../errors.ts";

const DESCRIPTIONS = {
  400: "Invalid body, query or JSON",
  401: "Missing, unknown or expired token",
  403: "Logged in, but the role is not allowed",
  404: "Not found (or owned by someone else)",
  409: "Conflict",
  413: "File too large",
  415: "File type not allowed",
  429: "Too many attempts",
  500: "Internal error",
  426: "Not a WebSocket upgrade request",
  503: "Not ready",
} as const;
type ErrorCode = keyof typeof DESCRIPTIONS;

/** OpenAPI entries for the error answers of a route, all with the one error shape. */
export function errors<const C extends ErrorCode>(...codes: C[]) {
  return Object.fromEntries(
    codes.map((code) => [
      code,
      {
        description: DESCRIPTIONS[code],
        content: { "application/json": { schema: ErrorSchema } },
      },
    ]),
  ) as unknown as {
    [K in C]: {
      description: string;
      content: { "application/json": { schema: typeof ErrorSchema } };
    };
  };
}

/** A JSON response entry for OpenAPI. */
export const jsonOf = <S>(schema: S, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

/** A JSON request body entry for OpenAPI; `required` makes a missing body a 400. */
export const jsonBody = <S>(schema: S) => ({
  required: true,
  content: { "application/json": { schema } },
});

/** Marks a route as needing "Authorization: Bearer <token>" in the docs. */
export const bearer = [{ Bearer: [] }];
