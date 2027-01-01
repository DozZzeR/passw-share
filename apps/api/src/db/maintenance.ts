import type { Pool } from 'pg';
import { LOGIN_FAILURES_FORGET_MS } from '../services/login-guard.js';

const MAINTENANCE_LOCK_KEY = 'passwshare:maintenance';

export interface PruneResult {
  sessions: number;
  sessionTokens: number;
  invitations: number;
  connectCodes: number;
  rateLimits: number;
  loginGuards: number;
  loginLocks: number;
}

/**
 * Deletes rows that can never be used again: expired sessions (their tokens cascade), expired
 * tokens of live sessions, expired invitations and connect codes, and finished rate-limit windows,
 * and sign-in counters and lock notices past their use.
 * With several replicas only one runs it at a time (try-lock); the others skip that round.
 */
export async function pruneExpired(pool: Pool, nowMs: number): Promise<PruneResult | null> {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    const lock = await client.query<{ ok: boolean }>(
      'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS ok', [MAINTENANCE_LOCK_KEY],
    );
    if (!lock.rows[0]?.ok) {
      await client.query('ROLLBACK');
      return null;
    }
    const count = async (sql: string) => (await client.query(sql, [nowMs])).rowCount ?? 0;
    const result: PruneResult = {
      sessions: await count('DELETE FROM sessions WHERE expires_at <= $1'),
      sessionTokens: await count('DELETE FROM session_tokens WHERE expires_at <= $1'),
      invitations: await count('DELETE FROM invitations WHERE expires_at <= $1'),
      connectCodes: await count('DELETE FROM connect_codes WHERE expires_at <= $1'),
      rateLimits: await count('DELETE FROM rate_limits WHERE reset_at <= $1'),
      loginGuards: await count(`DELETE FROM login_guards WHERE trusted_until <= $1
        AND greatest(last_attempt_at, locked_until) + ${LOGIN_FAILURES_FORGET_MS} <= $1`),
      loginLocks: await count(`DELETE FROM login_locks WHERE locked_at + ${30 * 24 * 60 * 60 * 1000} <= $1`),
    };
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      broken = true;
    }
    throw error;
  } finally {
    client.release(broken);
  }
}
