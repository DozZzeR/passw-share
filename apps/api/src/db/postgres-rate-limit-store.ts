import type { Pool } from 'pg';
import { hashToken } from '../security/auth-crypto.js';
import type { RateLimitStore, RateLimitWindow } from '../services/rate-limiter.js';

/**
 * One atomic upsert per attempt: the row lock taken by ON CONFLICT DO UPDATE serialises concurrent
 * hits on the same key across replicas, so no two requests can observe the same remaining budget.
 */
export class PostgresRateLimitStore implements RateLimitStore {
  constructor(private readonly pool: Pool) {}

  async hit(key: string, windowMs: number, now: number): Promise<RateLimitWindow> {
    const res = await this.pool.query<{ count: number; reset_at: string }>(`
      INSERT INTO rate_limits (key_hash, count, reset_at) VALUES ($1, 1, $2::bigint + $3::bigint)
      ON CONFLICT (key_hash) DO UPDATE SET
        count = CASE WHEN rate_limits.reset_at <= $2 THEN 1 ELSE rate_limits.count + 1 END,
        reset_at = CASE WHEN rate_limits.reset_at <= $2 THEN $2::bigint + $3::bigint ELSE rate_limits.reset_at END
      RETURNING count, reset_at
    `, [hashToken(key), now, windowMs]);
    const row = res.rows[0]!;
    return { count: row.count, resetAt: Number(row.reset_at) };
  }
}
