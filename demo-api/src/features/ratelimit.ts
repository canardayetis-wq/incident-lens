// Can Arda Yetiş
// Bonus 15: rate limit on failed logins, per email.

/** The login route asks this before checking a password, and reports the outcome. */
export interface LoginGuard {
  /** Seconds until the next attempt is allowed, or 0 when the email may try now. */
  retryAfter(email: string): Promise<number>;
  recordFailure(email: string): Promise<void>;
  recordSuccess(email: string): Promise<void>;
}

export const MAX_FAILURES = 5;
export const WINDOW_MS = 60_000;

/** n failures so far; the window ends at `reset` (ms since the epoch). */
type Entry = { n: number; reset: number };

/** The only thing the guard needs from a store, so Map and KV are interchangeable. */
interface FailureStore {
  get(email: string): Promise<Entry | null>;
  /**
   * Read-modify-write as one step, so two failures at the same moment are both counted.
   * `ttlMs` is how long the entry may live; stores that can forget by themselves do.
   */
  update(
    email: string,
    next: (current: Entry | null) => Entry,
    ttlMs: number,
  ): Promise<void>;
  delete(email: string): Promise<void>;
}

function memoryStore(): FailureStore {
  const map = new Map<string, Entry>();
  return {
    get: (email) => Promise.resolve(map.get(email) ?? null),
    // JavaScript runs this without interruption, so the Map update is already atomic.
    update: (email, next) => {
      map.set(email, next(map.get(email) ?? null));
      return Promise.resolve();
    },
    delete: (email) => {
      map.delete(email);
      return Promise.resolve();
    },
  };
}

/** Survives a restart; `expireIn` makes KV drop the entry when the window is over. */
function kvStore(kv: Deno.Kv): FailureStore {
  const key = (email: string) => ["login-fails", email];
  return {
    get: async (email) => (await kv.get<Entry>(key(email))).value,
    // Optimistic concurrency: the write only succeeds if nobody changed the entry since we
    // read it (versionstamp check); otherwise read again and retry.
    update: async (email, next, ttlMs) => {
      for (let attempt = 0; attempt < 10; attempt++) {
        const current = await kv.get<Entry>(key(email));
        const result = await kv.atomic()
          .check(current)
          .set(key(email), next(current.value), { expireIn: ttlMs })
          .commit();
        if (result.ok) return;
      }
      throw new Error("could not record a failed login after 10 attempts");
    },
    delete: async (email) => {
      await kv.delete(key(email));
    },
  };
}

/**
 * Max 5 failures per email in a 60 s window (counted from the first failure).
 * `now` is injectable so a test can move the clock instead of sleeping.
 */
export function createLoginGuard(
  kv: Deno.Kv | null,
  now: () => number = Date.now,
): LoginGuard {
  const store = kv ? kvStore(kv) : memoryStore();

  /** The entry while its window is still open; an old window counts as nothing. */
  async function open(email: string): Promise<Entry | null> {
    const entry = await store.get(email);
    return entry && entry.reset > now() ? entry : null;
  }

  return {
    async retryAfter(email) {
      const entry = await open(email);
      if (!entry || entry.n < MAX_FAILURES) return 0;
      // Whole seconds, rounded up, never 0 (0 would mean "try now").
      return Math.max(1, Math.ceil((entry.reset - now()) / 1000));
    },
    async recordFailure(email) {
      const t = now();
      // The TTL only lets KV forget the entry; the window itself is checked with `reset`.
      await store.update(
        email,
        (entry) =>
          entry && entry.reset > t
            ? { n: entry.n + 1, reset: entry.reset }
            : { n: 1, reset: t + WINDOW_MS },
        WINDOW_MS,
      );
    },
    async recordSuccess(email) {
      await store.delete(email);
    },
  };
}
