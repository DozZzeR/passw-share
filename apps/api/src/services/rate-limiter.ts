import type { RateLimit } from '../config.js';

export class RateLimitedError extends Error {
  constructor(public readonly retryAfterSeconds: number) {
    super('RATE_LIMITED');
    this.name = 'RateLimitedError';
  }
}

export interface RequestLimiter {
  consume(key: string, limit: RateLimit): void | Promise<void>;
}

export interface RateLimitWindow {
  count: number;
  resetAt: number;
}

/**
 * Counter storage for the fixed-window limiter. `hit` must be atomic: it increments the window
 * for `key` (starting a fresh one when the stored window ended at or before `now`) and returns it.
 * A shared store (PostgreSQL) keeps limits global when several API replicas run behind Caddy.
 */
export interface RateLimitStore {
  hit(key: string, windowMs: number, now: number): Promise<RateLimitWindow>;
}

/** Process-local store for tests and single-instance development. */
export class MemoryRateLimitStore implements RateLimitStore {
  readonly #windows = new Map<string, RateLimitWindow>();

  async hit(key: string, windowMs: number, now: number): Promise<RateLimitWindow> {
    let window = this.#windows.get(key);
    if (!window || window.resetAt <= now) {
      window = { count: 0, resetAt: now + windowMs };
      this.#windows.set(key, window);
    }
    window.count += 1;
    if (this.#windows.size > 10_000) this.#prune(now);
    return { ...window };
  }

  #prune(now: number): void {
    for (const [key, window] of this.#windows) if (window.resetAt <= now) this.#windows.delete(key);
  }
}

/** Fixed-window limiter over a RateLimitStore; throws RateLimitedError once a window is spent. */
export class RateLimiter {
  constructor(
    private readonly store: RateLimitStore = new MemoryRateLimitStore(),
    private readonly now: () => number = Date.now,
  ) {}

  async consume(key: string, limit: RateLimit): Promise<void> {
    const now = this.now();
    const window = await this.store.hit(key, limit.windowMs, now);
    if (window.count > limit.max) {
      throw new RateLimitedError(Math.max(1, Math.ceil((window.resetAt - now) / 1000)));
    }
  }
}
