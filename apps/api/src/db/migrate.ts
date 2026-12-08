import type { Pool } from 'pg';
import { migrations } from './migrations.js';

const MIGRATION_LOCK_KEY = 'passwshare:schema_migrations';

/** Applies all pending SQL migrations idempotently under a PostgreSQL advisory lock. */
export async function runMigrations(pool: Pool): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];
  let broken = false;
  try {
    await client.query('BEGIN');
    // Replicas starting together wait here for the first one; the runtime pool timeouts don't apply.
    await client.query('SET LOCAL lock_timeout = 0');
    await client.query('SET LOCAL statement_timeout = 0');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [MIGRATION_LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    const existing = await client.query<{ version: string }>('SELECT version FROM schema_migrations');
    const done = new Set(existing.rows.map((row) => row.version));

    for (const migration of migrations) {
      if (done.has(migration.version)) continue;
      await client.query(migration.sql);
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [migration.version]);
      applied.push(migration.version);
    }
    await client.query('COMMIT');
    return applied;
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
