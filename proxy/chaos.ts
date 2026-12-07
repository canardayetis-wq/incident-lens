// Can Arda Yetiş
// Controlled fault rules for repeatable incident scenarios (see docs/ARCHITECTURE.md).

export type ChaosRule = {
  method: string;
  route: string;
  /** Answer with this status instead of calling the API. */
  status?: number;
  /** Chance in [0, 1] that the rule applies to a matching request. Default 1. */
  probability?: number;
  /** Delay before answering or forwarding, in ms. */
  delayMs?: number;
  /** Drop the rule after this many seconds, so an interrupted run cannot leave it on. */
  ttlSec?: number;
  /** Set by parseRules from ttlSec: epoch ms after which the rule no longer applies. */
  expiresAt?: number;
};

export function parseRules(body: unknown, now = Date.now()): ChaosRule[] {
  const rules = (body as { rules?: unknown })?.rules;
  if (!Array.isArray(rules)) throw new Error("body must be {rules: [...]}");
  return rules.map((r, i) => {
    const { method, route, status, probability = 1, delayMs = 0, ttlSec } = r ??
      {};
    if (typeof method !== "string" || typeof route !== "string") {
      throw new Error(`rule ${i}: method and route are required strings`);
    }
    if (
      status !== undefined &&
      !(Number.isInteger(status) && status >= 100 && status <= 599)
    ) {
      throw new Error(`rule ${i}: status must be an HTTP status code`);
    }
    if (
      !(typeof probability === "number" && probability >= 0 && probability <= 1)
    ) {
      throw new Error(`rule ${i}: probability must be in [0, 1]`);
    }
    if (!(typeof delayMs === "number" && delayMs >= 0 && delayMs <= 30_000)) {
      throw new Error(`rule ${i}: delayMs must be in [0, 30000]`);
    }
    if (
      ttlSec !== undefined &&
      !(typeof ttlSec === "number" && ttlSec > 0 && ttlSec <= 3600)
    ) {
      throw new Error(`rule ${i}: ttlSec must be in (0, 3600]`);
    }
    const expiresAt = ttlSec === undefined ? undefined : now + ttlSec * 1000;
    return {
      method: method.toUpperCase(),
      route,
      status,
      probability,
      delayMs,
      ttlSec,
      expiresAt,
    };
  });
}

export function matchRule(
  rules: ChaosRule[],
  method: string,
  route: string,
  random = Math.random,
  now = Date.now(),
): ChaosRule | undefined {
  return activeRules(rules, now).find((r) =>
    r.method === method && r.route === route && random() < (r.probability ?? 1)
  );
}

/** Rules whose ttl has not run out. */
export function activeRules(rules: ChaosRule[], now = Date.now()): ChaosRule[] {
  return rules.filter((r) => r.expiresAt === undefined || r.expiresAt > now);
}
