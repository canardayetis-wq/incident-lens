// Can Arda Yetiş
import { createRoute } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import type { Api, Deps } from "../deps.ts";
import { checkPassword, hashPassword, timingSafeDummyHash } from "../auth.ts";
import { fail } from "../errors.ts";
import { users } from "../schema.ts";
import { Credentials, LoginBody, PublicUser, TokenSchema } from "../validation.ts";
import { errors, jsonBody, jsonOf } from "./common.ts";

const register = createRoute({
  method: "post",
  path: "/auth/register",
  tags: ["auth"],
  summary: "Create an account",
  request: { body: jsonBody(Credentials) },
  responses: {
    201: jsonOf(PublicUser, "The new user, without the password hash"),
    ...errors(400, 409),
  },
});

const login = createRoute({
  method: "post",
  path: "/auth/login",
  tags: ["auth"],
  summary: "Log in and receive a bearer token",
  request: { body: jsonBody(LoginBody) },
  responses: {
    200: jsonOf(TokenSchema, "A token for the Authorization header"),
    ...errors(400, 401, 429),
  },
});

export function registerAuthRoutes(app: Api, deps: Deps) {
  const { database, config, tokens, loginGuard, onboarding } = deps;

  // R3 + Bonus 2: the user and the welcome task are written in one transaction.
  app.openapi(register, async (c) => {
    const { email, password } = c.req.valid("json");
    // bcrypt is slow on purpose; hash before the transaction so it does not hold a lock.
    const passwordHash = await hashPassword(password);
    const role = email === config.ADMIN_EMAIL ? "admin" : "user"; // Bonus 9

    const user = await database.use((db) =>
      db.transaction(async (tx) => {
        const [created] = await tx
          .insert(users)
          .values({ email, passwordHash, role })
          .onConflictDoNothing() // the UNIQUE email decides, even for two racing requests
          .returning({ id: users.id, email: users.email });
        if (created && onboarding) await onboarding(tx, created.id);
        return created;
      })
    );
    if (!user) return fail(c, 409, "email already registered");
    return c.json(user, 201);
  });

  // R3: the same 401 for an unknown email and a wrong password.
  app.openapi(login, async (c) => {
    const { email, password } = c.req.valid("json");

    // Bonus 15: refuse before even checking the password.
    const wait = await loginGuard.retryAfter(email);
    if (wait > 0) {
      c.header("Retry-After", String(wait));
      return fail(c, 429, "too many failed logins, try again later");
    }

    const [user] = await database.use((db) =>
      db.select().from(users).where(eq(users.email, email))
    );
    // Always run bcrypt, so an unknown email takes as long as a wrong password.
    const ok = await checkPassword(
      password,
      user?.passwordHash ?? await timingSafeDummyHash(),
    );
    if (!user || !ok) {
      await loginGuard.recordFailure(email);
      return fail(c, 401, "invalid email or password");
    }
    await loginGuard.recordSuccess(email);
    return c.json(
      { token: await tokens.issue({ userId: user.id, role: user.role }) },
      200,
    );
  });
}
