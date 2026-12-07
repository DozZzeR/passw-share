import type { Pool } from 'pg';
import type { RateLimit } from '../config.js';
import { RateLimitedError } from '../services/rate-limiter.js';
import type { RequestLimiter } from '../services/rate-limiter.js';
import { hashToken } from '../security/auth-crypto.js';

export class PostgresRateLimiter implements RequestLimiter {
  private nextCleanup = 0;

  constructor(private readonly pool: Pool) {}

  async consume(key: string, limit: RateLimit): Promise<void> {
    if (Date.now() >= this.nextCleanup) {
      this.nextCleanup = Date.now() + 60_000;
      await this.pool.query('DELETE FROM rate_limits WHERE expires_at <= now()').catch(() => undefined);
    }
    const result = await this.pool.query<{ hits: number; retry_seconds: number }>(`
      INSERT INTO rate_limits (bucket, hits, expires_at)
      VALUES ($1, 1, now() + $2 * interval '1 millisecond')
      ON CONFLICT (bucket) DO UPDATE SET
        hits = CASE WHEN rate_limits.expires_at <= now() THEN 1
                    ELSE LEAST(rate_limits.hits + 1, $3::integer + 1) END,
        expires_at = CASE WHEN rate_limits.expires_at <= now() THEN excluded.expires_at
                          ELSE rate_limits.expires_at END
      RETURNING hits, GREATEST(1, ceil(extract(epoch FROM expires_at - now())))::integer AS retry_seconds
    `, [hashToken(key), limit.windowMs, limit.max]);
    const window = result.rows[0]!;
    if (window.hits > limit.max) throw new RateLimitedError(window.retry_seconds);
  }
}
