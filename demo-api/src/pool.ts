// Can Arda Yetiş

/**
 * Bonus 6 (option B): a small generic pool. Items are handed out one caller at a time;
 * when all are busy, callers wait in a FIFO queue instead of failing.
 */
export class Pool<T> {
  #idle: T[];
  #waiting: ((item: T) => void)[] = [];
  readonly size: number;

  constructor(items: T[]) {
    if (items.length === 0) throw new Error("a pool needs at least one item");
    this.#idle = [...items];
    this.size = items.length;
  }

  /** How many items are borrowed right now, and how many callers wait for one. */
  get stats() {
    return { inUse: this.size - this.#idle.length, waiting: this.#waiting.length };
  }

  acquire(): Promise<T> {
    const item = this.#idle.pop();
    if (item !== undefined) return Promise.resolve(item);
    return new Promise((resolve) => this.#waiting.push(resolve));
  }

  release(item: T) {
    const next = this.#waiting.shift();
    if (next) next(item); // hand it straight to the next waiter
    else this.#idle.push(item);
  }

  /** Borrow, run, and always give back, even when fn throws. */
  async use<R>(fn: (item: T) => Promise<R>): Promise<R> {
    const item = await this.acquire();
    try {
      return await fn(item);
    } finally {
      this.release(item);
    }
  }
}
