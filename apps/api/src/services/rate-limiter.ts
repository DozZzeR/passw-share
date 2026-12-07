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

interface Window {
  count: number;
  resetAt: number;
}

/**
 * Fixed-window limiter. `consume` is fully synchronous, so concurrent requests on the
 * single-threaded event loop can never both observe the same remaining budget.
 */
export class RateLimiter {
  readonly #windows = new Map<string, Window>();

  constructor(private readonly now: () => number = Date.now) {}

  consume(key: string, limit: RateLimit): void {
    const now = this.now();
    let window = this.#windows.get(key);
    if (!window || window.resetAt <= now) {
      window = { count: 0, resetAt: now + limit.windowMs };
      this.#windows.set(key, window);
    }
    window.count += 1;
    if (window.count > limit.max) {
      throw new RateLimitedError(Math.max(1, Math.ceil((window.resetAt - now) / 1000)));
    }
    if (this.#windows.size > 10_000) this.#prune(now);
  }

  #prune(now: number): void {
    for (const [key, window] of this.#windows) if (window.resetAt <= now) this.#windows.delete(key);
  }
}
