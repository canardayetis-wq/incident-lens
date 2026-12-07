// Can Arda Yetiş
import bcrypt from "bcryptjs";
import { jwtVerify, SignJWT } from "jose";
import { and, eq, gt, sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import type { Db } from "./db.ts";
import type { AppEnv } from "./env.ts";
import { fail } from "./errors.ts";
import { type Role, ROLES, sessions, users } from "./schema.ts";

const nowSeconds = sql`(strftime('%s','now'))`;

export const hashPassword = (plain: string) => bcrypt.hash(plain, 10);
export const checkPassword = (plain: string, hash: string) => bcrypt.compare(plain, hash);

/**
 * Login compares against this hash when the email is unknown, so an unknown email takes
 * as long as a wrong password and the response time does not reveal which emails exist.
 */
let dummyHash: Promise<string> | undefined;
export const timingSafeDummyHash = () => (dummyHash ??= hashPassword("no-such-user-pw"));

// ---------- R3: sessions (given in the starter) ----------

const SESSION_SECONDS = 60 * 60; // a session lives for one hour

/** Log a user in: store a random token for them and return it. */
export async function createSession(db: Db, userId: number): Promise<string> {
  const token = crypto.randomUUID();
  await db.client.execute({
    sql:
      "INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, strftime('%s','now') + ?)",
    args: [token, userId, SESSION_SECONDS],
  });
  return token;
}

/** Return the user id that owns a valid, unexpired token, or null. */
export async function userIdFromToken(db: Db, token: string): Promise<number | null> {
  const res = await db.client.execute({
    sql:
      "SELECT user_id FROM sessions WHERE token = ? AND expires_at > strftime('%s','now')",
    args: [token],
  });
  const id = res.rows[0]?.user_id;
  return id === undefined ? null : Number(id);
}

// ---------- Bonus 7: signed tokens (JWT) ----------

export const JWT_TTL = "1h";

export function signToken(
  secret: string,
  user: Identity,
  expiresIn: string | number = JWT_TTL,
): Promise<string> {
  return new SignJWT({ role: user.role })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(user.userId))
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(new TextEncoder().encode(secret));
}

/** The user behind a valid token, or null for a bad, tampered or expired one. */
export async function verifyToken(
  secret: string,
  token: string,
): Promise<Verified | null> {
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      algorithms: ["HS256"], // never accept "none" or another algorithm
    });
    const userId = Number(payload.sub);
    const role = ROLES.find((r) => r === payload.role);
    // Our tokens always carry an expiry; one without it is not ours.
    if (!Number.isInteger(userId) || userId < 1 || !role || !payload.exp) return null;
    return { userId, role, expiresAt: payload.exp * 1000 };
  } catch {
    return null; // bad signature, malformed or expired
  }
}

// ---------- One interface for both kinds of token ----------

export type Identity = { userId: number; role: Role };
/** A checked token: who it belongs to and when it stops being valid (ms since epoch). */
export type Verified = Identity & { expiresAt: number };

/** Login issues a token, requireAuth verifies it. Sessions and JWT both fit. */
export interface TokenService {
  readonly kind: "session" | "jwt";
  issue(user: Identity): Promise<string>;
  verify(token: string): Promise<Verified | null>;
}

/** R3: a random token stored in the sessions table; the role is read from users. */
export function sessionTokens(database: Db): TokenService {
  return {
    kind: "session",
    issue: (user) => createSession(database, user.userId),
    async verify(token) {
      // One query: the unexpired session, its expiry, and the role of its user.
      const [row] = await database.db
        .select({
          userId: sessions.userId,
          expiresAt: sessions.expiresAt,
          role: users.role,
        })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(and(eq(sessions.token, token), gt(sessions.expiresAt, nowSeconds)));
      return row
        ? { userId: row.userId, role: row.role, expiresAt: row.expiresAt * 1000 }
        : null;
    },
  };
}

/** Bonus 7: a signed token; verifying it needs no database lookup at all. */
export function jwtTokens(secret: string): TokenService {
  return {
    kind: "jwt",
    issue: (user) => signToken(secret, user),
    verify: (token) => verifyToken(secret, token),
  };
}

// ---------- Middleware ----------

/**
 * The token from "Authorization: Bearer <token>", or null when the header is wrong. The
 * scheme name is case-insensitive (RFC 7235), so "bearer <token>" works too.
 */
export function bearerToken(header: string | undefined): string | null {
  return /^Bearer ([^\s]+)$/i.exec(header ?? "")?.[1] ?? null;
}

/**
 * R3: no header, a header that is not "Bearer <token>", or an unknown/expired token →
 * 401, and the route never runs. Otherwise the user id and role are stored on the
 * context for the routes.
 */
export const requireAuth =
  (tokens: TokenService): MiddlewareHandler<AppEnv> => async (c, next) => {
    const token = bearerToken(c.req.header("authorization"));
    const who = token ? await tokens.verify(token) : null;
    if (!who) return fail(c, 401, "unauthorized");
    c.set("userId", who.userId);
    c.set("role", who.role);
    await next();
  };

/** Bonus 9: 401 when nobody is logged in, 403 when the role is not allowed. */
export const requireRole =
  (...roles: Role[]): MiddlewareHandler<AppEnv> => async (c, next) => {
    const role = c.get("role");
    if (!role) return fail(c, 401, "unauthorized");
    if (!roles.includes(role)) return fail(c, 403, "forbidden");
    await next();
  };
