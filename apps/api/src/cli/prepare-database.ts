import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { runMigrations } from '../db/migrate.js';

const IDENT_RE = /^[a-z_][a-z0-9_]{0,62}$/;
const HEX_PASSWORD_RE = /^[a-f0-9]{64}$/i;

export interface PrepareDatabaseOptions {
  runtimePassword: string;
  ownerPassword?: string;
  roleName?: string;
  schema?: string;
}

function safeIdent(name: string, label: string): string {
  if (!IDENT_RE.test(name)) throw new Error(`Invalid ${label} identifier`);
  return name;
}

/**
 * Applies pending schema migrations as the owner role and idempotently provisions
 * a least-privilege runtime role for the API and DEK rewrap CLI.
 */
export async function prepareDatabase(pool: Pool, options: PrepareDatabaseOptions): Promise<void> {
  const roleName = safeIdent(options.roleName ?? 'passwshare_runtime', 'role');
  const schema = safeIdent(options.schema ?? 'public', 'schema');
  const password = options.runtimePassword;
  if (!HEX_PASSWORD_RE.test(password) || (options.ownerPassword !== undefined && password === options.ownerPassword)) {
    throw new Error('API_DB_PASSWORD must be an independent 32-byte hex password');
  }

  await runMigrations(pool);
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('passwshare:runtime-role', 0))");
    const role = await client.query<{ privileged: boolean }>(`
      SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls
             OR EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
             OR EXISTS (SELECT FROM pg_class WHERE relowner = r.oid)
             OR EXISTS (SELECT FROM pg_database WHERE datdba = r.oid)
             OR EXISTS (SELECT FROM pg_namespace WHERE nspowner = r.oid) AS privileged
      FROM pg_roles r WHERE rolname = $1
    `, [roleName]);
    if (role.rows[0]?.privileged) {
      throw new Error('The runtime role already owns objects or has elevated privileges');
    }
    if (!role.rowCount) {
      await client.query(
        `CREATE ROLE ${roleName} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
      );
    }
    // The password has already been restricted to hex. Keep it out of process arguments and logs.
    await client.query(
      `ALTER ROLE ${roleName} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`,
    );
    await client.query(`
      REVOKE CREATE ON SCHEMA ${schema} FROM PUBLIC, ${roleName};
      GRANT USAGE ON SCHEMA ${schema} TO ${roleName};
      REVOKE ALL ON ALL TABLES IN SCHEMA ${schema} FROM ${roleName};
      REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${schema} FROM ${roleName};
      GRANT SELECT, INSERT, UPDATE, DELETE ON
        ${schema}.users, ${schema}.workspaces, ${schema}.projects, ${schema}.categories, ${schema}.secrets,
        ${schema}.project_members, ${schema}.access_grants,
        ${schema}.invitations, ${schema}.sessions, ${schema}.session_tokens, ${schema}.connect_codes,
        ${schema}.agent_accounts, ${schema}.agent_keys, ${schema}.rate_limits, ${schema}.personal_layouts,
        ${schema}.project_role_requests, ${schema}.project_transfers, ${schema}.user_totp,
        ${schema}.login_guards, ${schema}.login_locks, ${schema}.login_lock_views TO ${roleName};
      REVOKE ALL ON ${schema}.audit_logs, ${schema}.schema_migrations FROM ${roleName};
      GRANT SELECT, INSERT ON ${schema}.audit_logs TO ${roleName};
      GRANT USAGE ON SEQUENCE ${schema}.audit_logs_seq_seq TO ${roleName}
    `);
    await client.query('COMMIT');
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

// The one-shot Compose service receives owner credentials via PG*.
// The long-lived API receives only the runtime connection string.
const isEntrypoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  const pool = new Pool();
  try {
    await prepareDatabase(pool, {
      runtimePassword: process.env.API_DB_PASSWORD ?? '',
      ownerPassword: process.env.PGPASSWORD,
    });
  } finally {
    await pool.end();
  }
}
