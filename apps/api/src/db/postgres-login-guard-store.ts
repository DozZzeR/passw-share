import type { Pool } from 'pg';
import type { LoginLockPolicy } from '../config.js';
import { LOGIN_FAILURES_FORGET_MS } from '../services/login-guard.js';
import type { LoginAttempt, LoginGuardStore, LoginKeys, LoginLock } from '../services/login-guard.js';

/** One upsert per attempt: its row lock serialises parallel guesses across API replicas. */
export class PostgresLoginGuardStore implements LoginGuardStore {
  constructor(private readonly pool: Pool) {}

  async attempt(keys: LoginKeys, now: number, policy: LoginLockPolicy): Promise<LoginAttempt> {
    const trusted = await this.pool.query(
      'SELECT 1 FROM login_guards WHERE key_hash = $1 AND trusted_until > $2', [keys.source, now],
    );
    const key = trusted.rowCount ? keys.source : keys.shared;
    const counted = await this.pool.query<{ locked_until: string }>(`
      INSERT INTO login_guards AS g (key_hash, email_hash, failures, last_attempt_at) VALUES ($1, $2, 1, $3::bigint)
      ON CONFLICT (key_hash) DO UPDATE SET (failures, locked_until, last_attempt_at) = (
        SELECT n, CASE WHEN n % $5::int <> 0 THEN 0 WHEN n = $5::int THEN $3::bigint + $6::bigint ELSE $3::bigint + $7::bigint END, $3::bigint
        FROM (SELECT CASE WHEN greatest(g.last_attempt_at, g.locked_until) + $4::bigint <= $3::bigint THEN 1 ELSE g.failures + 1 END AS n) next
      )
      WHERE g.locked_until <= $3::bigint
      RETURNING locked_until
    `, [key, keys.shared, now, LOGIN_FAILURES_FORGET_MS, policy.attempts, policy.firstMs, policy.nextMs]);
    const row = counted.rows[0];
    if (row) return { allowed: true, key, lockedUntil: Number(row.locked_until) || null };
    const locked = await this.pool.query<{ locked_until: string }>('SELECT locked_until FROM login_guards WHERE key_hash = $1', [key]);
    return { allowed: false, lockedUntil: Number(locked.rows[0]?.locked_until ?? now) };
  }

  async release(key: string): Promise<void> {
    await this.pool.query('UPDATE login_guards SET failures = greatest(failures - 1, 0), locked_until = 0 WHERE key_hash = $1', [key]);
  }

  async succeed(key: string, keys: LoginKeys, now: number, trustedUntil: number): Promise<void> {
    await this.pool.query('UPDATE login_guards SET failures = 0, locked_until = 0 WHERE key_hash = $1', [key]);
    await this.pool.query(`
      INSERT INTO login_guards (key_hash, email_hash, last_attempt_at, trusted_until) VALUES ($1, $2, $3, $4)
      ON CONFLICT (key_hash) DO UPDATE SET failures = 0, locked_until = 0, trusted_until = EXCLUDED.trusted_until
    `, [keys.source, keys.shared, now, trustedUntil]);
  }

  async clear(shared: string): Promise<void> {
    await this.pool.query('DELETE FROM login_guards WHERE email_hash = $1', [shared]);
  }

  async recordLock(lock: LoginLock): Promise<void> {
    await this.pool.query(
      'INSERT INTO login_locks (user_id, locked_at, locked_until) VALUES ($1, $2, $3)',
      [lock.userId, lock.lockedAt, lock.lockedUntil],
    );
  }

  async locksSince(since: number): Promise<LoginLock[]> {
    const { rows } = await this.pool.query<{ user_id: string; locked_at: string; locked_until: string }>(
      'SELECT user_id, locked_at, locked_until FROM login_locks WHERE locked_at > $1 ORDER BY locked_at', [since],
    );
    return rows.map((row) => ({ userId: row.user_id, lockedAt: Number(row.locked_at), lockedUntil: Number(row.locked_until) }));
  }

  async seenUpTo(viewerId: string): Promise<number> {
    const { rows } = await this.pool.query<{ seen_up_to: string }>('SELECT seen_up_to FROM login_lock_views WHERE user_id = $1', [viewerId]);
    return Number(rows[0]?.seen_up_to ?? 0);
  }

  async markSeen(viewerId: string, lockedAt: number): Promise<void> {
    await this.pool.query(`
      INSERT INTO login_lock_views (user_id, seen_up_to) VALUES ($1, $2)
      ON CONFLICT (user_id) DO UPDATE SET seen_up_to = greatest(login_lock_views.seen_up_to, EXCLUDED.seen_up_to)
    `, [viewerId, lockedAt]);
  }
}
