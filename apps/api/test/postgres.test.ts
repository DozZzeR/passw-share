import { makeAuditEvent } from '@passw-share/core';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prepareDatabase } from '../src/cli/prepare-database.js';
import { runRewrapAllDeks } from '../src/cli/rewrap-all-deks.js';
import { resolveConfig } from '../src/config.js';
import { PostgresAgentStore } from '../src/db/postgres-agent-store.js';
import { PostgresConnectCodeStore, PostgresSessionStore } from '../src/db/postgres-auth-stores.js';
import { PostgresRateLimiter } from '../src/db/postgres-rate-limiter.js';
import { PostgresVaultStore } from '../src/db/postgres-vault-store.js';
import { pruneExpired } from '../src/db/maintenance.js';
import { upgradeReport } from '../src/cli/check-upgrade.js';
import { runMigrations } from '../src/db/migrate.js';
import { migrations } from '../src/db/migrations.js';
import { PostgresRateLimitStore } from '../src/db/postgres-rate-limit-store.js';
import { RateLimiter } from '../src/services/rate-limiter.js';
import { startServer } from '../src/server.js';
import type { RunningServer } from '../src/server.js';
import { cookieFrom, ORIGIN, PASSWORD, randomKekHex, statuses } from './helpers.js';

const kekV1Hex = randomKekHex();
const PG_TEST_URL = process.env.PG_TEST_URL;

function withSearchPath(rawUrl: string, schema: string): string {
  const url = new URL(rawUrl);
  url.searchParams.set('options', `-c search_path=${schema}`);
  return url.toString();
}

function withCredentials(rawUrl: string, username: string, password: string): string {
  const url = new URL(rawUrl);
  url.username = username;
  url.password = password;
  return url.toString();
}

describe.skipIf(!PG_TEST_URL)('PostgreSQL integration, persistence & concurrency', () => {
  const schema = `pws_test_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
  const oldDatabases: string[] = [];
  let adminPool: Pool;
  let pool: Pool;
  let schemaUrl: string;

  const envFor = () => ({
    DATABASE_URL: schemaUrl,
    HOST: '127.0.0.1',
    PORT: '0',
    KEK_V1: kekV1Hex,
    KEK_ACTIVE_VERSION: '1',
    ALLOWED_ORIGINS: ORIGIN,
    SECURE_COOKIES: 'false',
    BOOTSTRAP_ADMIN_EMAIL: 'root@pg.test',
    BOOTSTRAP_ADMIN_NAME: 'PG Root',
    BOOTSTRAP_ADMIN_PASSWORD: 'pg-root-password-123',
  });

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: PG_TEST_URL });
    await adminPool.query(`CREATE SCHEMA "${schema}"`);
    schemaUrl = withSearchPath(PG_TEST_URL!, schema);
    pool = new Pool({ connectionString: schemaUrl });
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
    for (const name of [schema, ...oldDatabases]) await adminPool.query(`DROP SCHEMA IF EXISTS "${name}" CASCADE`);
    await adminPool.end();
  });

  beforeEach(async () => {
    // Runs strictly inside the ephemeral test schema; never touches public or audit_logs.
    await pool.query(`
      TRUNCATE TABLE
        rate_limits, agent_keys, agent_accounts, connect_codes, session_tokens, sessions, invitations, access_grants, project_members,
        project_transfers, secrets, categories, projects, workspaces, users
      CASCADE
    `);
  });

  async function boot(): Promise<RunningServer> {
    return startServer({ env: envFor(), logger: false });
  }

  it('runs migrations idempotently, indexes secrets.category_id, and blocks UPDATE/DELETE/TRUNCATE on audit_logs', async () => {
    expect(await runMigrations(pool)).toEqual([]);

    const idx = await pool.query<{ indexname: string }>(
      'SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND indexname = $2',
      [schema, 'secrets_category_id_idx'],
    );
    expect(idx.rows).toHaveLength(1);

    const server = await boot();
    try {
      const { rows } = await pool.query<{ id: string }>('SELECT id FROM audit_logs ORDER BY seq DESC LIMIT 1');
      const auditId = rows[0]?.id;
      expect(auditId).toBeTruthy();
      await expect(pool.query('DELETE FROM audit_logs WHERE id = $1', [auditId])).rejects.toThrow(/append-only/);
      await expect(pool.query("UPDATE audit_logs SET action = 'tampered' WHERE id = $1", [auditId]))
        .rejects.toThrow(/append-only/);
      await expect(pool.query('TRUNCATE TABLE audit_logs')).rejects.toThrow(/append-only/);
    } finally {
      await server.close();
    }
  }, 30_000);

  it('leaves one project admin per project on upgrade: the owner, or another active admin', async () => {
    // The state before migration 013: several admins in one project.
    await pool.query('DROP INDEX project_members_single_admin_idx');
    await pool.query("DELETE FROM schema_migrations WHERE version = '013_single_project_admin'");
    await pool.query(`
      INSERT INTO users (id, email, name, password_hash, system_role, status) VALUES
        ('ann', 'ann@pg.test', 'Ann', 'h', 'user', 'active'), ('zoe', 'zoe@pg.test', 'Zoe', 'h', 'user', 'active'),
        ('off', 'off@pg.test', 'Off', 'h', 'user', 'disabled');
      INSERT INTO workspaces (id, name, kind) VALUES ('w', 'W', 'company');
      INSERT INTO projects (id, workspace_id, name, created_by, is_personal) VALUES
        ('owned', 'w', 'Owned', 'zoe', false), ('orphan', 'w', 'Orphan', 'off', false), ('single', 'w', 'Single', 'off', false);
      INSERT INTO project_members (project_id, user_id, role) VALUES
        ('owned', 'ann', 'project_admin'), ('owned', 'zoe', 'project_admin'),
        ('orphan', 'off', 'project_admin'), ('orphan', 'zoe', 'project_admin'), ('orphan', 'ann', 'dev'),
        ('single', 'off', 'project_admin');
    `);
    expect(await runMigrations(pool)).toEqual(['013_single_project_admin']);
    const { rows } = await pool.query<{ row: string }>(
      "SELECT project_id || ':' || user_id || ':' || role AS row FROM project_members ORDER BY 1");
    expect(rows.map(({ row }) => row)).toEqual([
      'orphan:ann:dev', 'orphan:off:lead', 'orphan:zoe:project_admin',
      'owned:ann:lead', 'owned:zoe:project_admin', 'single:off:project_admin',
    ]);
    await expect(pool.query("UPDATE project_members SET role = 'project_admin' WHERE project_id = 'owned' AND user_id = 'ann'"))
      .rejects.toThrow(/project_members_single_admin_idx/);
  }, 30_000);

  /** A database as an older release left it: only the migrations before `version`. */
  async function databaseBefore(version: string): Promise<Pool> {
    const old = `${schema}_${version}_${oldDatabases.length}`;
    oldDatabases.push(old);
    await adminPool.query(`CREATE SCHEMA "${old}"`);
    const db = new Pool({ connectionString: withSearchPath(PG_TEST_URL!, old) });
    await db.query('CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    for (const migration of migrations.filter((candidate) => candidate.version < version)) {
      await db.query(migration.sql);
      await db.query('INSERT INTO schema_migrations (version) VALUES ($1)', [migration.version]);
    }
    return db;
  }

  it('reports what the upgrade will change without changing it, and finds past inviters', async () => {
    const db = await databaseBefore('013');
    try {
      await db.query(`
        INSERT INTO users (id, email, name, password_hash, system_role, status) VALUES
          ('boss', 'boss@pg.test', 'Boss', 'h', 'super_admin', 'active'), ('own', 'own@pg.test', 'Own', 'h', 'user', 'active'),
          ('bot', 'agent+ag@agents.passwshare.local', 'bot', 'h', 'user', 'active');
        INSERT INTO workspaces (id, name, kind, owner_user_id) VALUES ('w', 'W', 'company', NULL);
        INSERT INTO projects (id, workspace_id, name, created_by, is_personal) VALUES ('a', 'w', 'Apollo', 'own', false), ('b', 'w', 'Solo', 'own', false);
        INSERT INTO project_members (project_id, user_id, role) VALUES ('a', 'own', 'project_admin'), ('a', 'boss', 'project_admin'), ('b', 'own', 'project_admin');
        INSERT INTO groups (id, name) VALUES ('g', 'Ops');
        INSERT INTO agent_accounts (id, user_id, name, created_by, created_at) VALUES ('ag', 'bot', 'bot', 'boss', 1);
        INSERT INTO access_grants (id, target_type, target_id, principal_type, principal_id, level, granted_by, created_at) VALUES
          ('1', 'project', 'a', 'group', 'g', 'read', 'own', now()), ('2', 'project', 'a', 'user', 'bot', 'read', 'own', now());
        INSERT INTO audit_logs (id, occurred_at, actor_id, action, target_type, target_id, meta) VALUES
          ('1', '2026-12-01T10:00:00Z', 'boss', 'user.invited', 'user', 'inv', '{"email":"own@pg.test"}'),
          ('2', '2026-12-02T10:00:00Z', 'own', 'user.registered', 'user', 'own', '{}');
      `);
      const report = await upgradeReport(db);
      expect(report).toContain('  Apollo: Own stays admin; Boss becomes lead');
      expect(report).toContain('  Solo: Own');
      expect(report).toContain('  Apollo: Boss (super_admin) is project_admin');
      expect(report).toContain('  Ops: Apollo');
      expect(report).toContain('  bot: Apollo; loses access to whole projects or categories');
      expect((await db.query("SELECT 1 FROM project_members WHERE role = 'project_admin'")).rows).toHaveLength(3);

      await runMigrations(db);
      const { rows } = await db.query('SELECT id, invited_by, invited_at FROM users WHERE invited_by IS NOT NULL');
      expect(rows).toEqual([{ id: 'own', invited_by: 'boss', invited_at: new Date('2026-12-01T10:00:00Z') }]);
    } finally {
      await db.end();
    }
  }, 30_000);

  it('binds each agent to one project, splits shared ones and revokes every old key', async () => {
    const db = await databaseBefore('016');
    try {
      await db.query(`
        INSERT INTO users (id, email, name, password_hash, system_role, status)
          SELECT v, v || '@pg.test', v, 'h', 'user', 'active' FROM unnest(ARRAY['own', 'one', 'two', 'none', 'wide']) v;
        INSERT INTO workspaces (id, name, kind, owner_user_id) VALUES ('w', 'W', 'company', NULL);
        INSERT INTO projects (id, workspace_id, name, created_by, is_personal) VALUES ('a', 'w', 'A', 'own', false), ('b', 'w', 'B', 'own', false);
        INSERT INTO secrets (id, project_id, title, ciphertext, iv, auth_tag, wrapped_dek, dek_iv, dek_auth_tag, kek_version, created_by, updated_by, version, envelope_revision)
          SELECT 's' || p, p, 'S', 'x', 'x', 'x', 'x', 'x', 'x', 1, 'own', 'own', 1, 1 FROM unnest(ARRAY['a', 'b']) p;
        INSERT INTO agent_accounts (id, user_id, name, created_by, created_at)
          SELECT 'ag-' || v, v, v, 'own', 1 FROM unnest(ARRAY['one', 'two', 'none', 'wide']) v;
        INSERT INTO agent_keys (key_hash, id, agent_id, label, prefix, expires_at, created_at) VALUES ('h1', 'k1', 'ag-one', 'l', 'p', 9999999999999, 1);
        INSERT INTO access_grants (id, target_type, target_id, principal_type, principal_id, level, granted_by, created_at) VALUES
          ('1', 'secret', 'sa', 'user', 'one', 'read', 'own', now()), ('2', 'secret', 'sa', 'user', 'two', 'share', 'own', now()),
          ('3', 'secret', 'sb', 'user', 'two', 'see', 'own', now()), ('4', 'project', 'b', 'user', 'wide', 'read', 'own', now());
      `);
      expect(await runMigrations(db)).toContain('016_project_agents');
      const { rows } = await db.query<{ row: string }>(`
        SELECT concat_ws(':', a.name, u.status, u.agent_project_id, g.target_id, g.level) AS row
        FROM agent_accounts a JOIN users u ON u.id = a.user_id
        LEFT JOIN access_grants g ON g.principal_id = u.id AND g.revoked_at IS NULL ORDER BY 1`);
      expect(rows.map(({ row }) => row)).toEqual(['none:disabled', 'one:active:a:sa:read', 'two:active:a:sa:read', 'two:active:b:sb:see', 'wide:active:b']);
      const split = await db.query("SELECT count(*)::int AS n FROM agent_accounts a JOIN users u ON u.id = a.user_id AND u.email = 'agent+' || a.id || '@agents.passwshare.local'");
      expect(split.rows[0]).toEqual({ n: 1 });
      expect((await db.query('SELECT id FROM agent_keys WHERE revoked_at IS NULL')).rows).toEqual([]);
    } finally {
      await db.end();
    }
  }, 30_000);

  it('turns group grants into personal ones for the project members only, and keeps the old ones aside', async () => {
    const db = await databaseBefore('015');
    try {
      await db.query(`
        INSERT INTO users (id, email, name, password_hash, system_role, status) VALUES
          ('own', 'own@pg.test', 'Own', 'h', 'user', 'active'), ('dev', 'dev@pg.test', 'Dev', 'h', 'user', 'active'),
          ('out', 'out@pg.test', 'Out', 'h', 'user', 'active');
        INSERT INTO workspaces (id, name, kind, owner_user_id) VALUES ('w', 'W', 'company', NULL), ('pw', 'P', 'personal', 'dev');
        INSERT INTO projects (id, workspace_id, name, created_by, is_personal) VALUES
          ('p', 'w', 'P', 'own', false), ('mine', 'pw', 'Mine', 'dev', true);
        INSERT INTO project_members (project_id, user_id, role) VALUES ('p', 'own', 'project_admin'), ('p', 'dev', 'dev');
        INSERT INTO categories (id, project_id, name, slug) VALUES ('c', 'p', 'C', 'c');
        INSERT INTO groups (id, name) VALUES ('g', 'Ops');
        INSERT INTO group_members (group_id, user_id) VALUES ('g', 'dev'), ('g', 'out');
        INSERT INTO access_grants (id, target_type, target_id, principal_type, principal_id, level, granted_by, created_at, revoked_at) VALUES
          ('1', 'project', 'p', 'group', 'g', 'see', 'own', now(), NULL), ('2', 'category', 'c', 'group', 'g', 'write', 'own', now(), NULL),
          ('3', 'project', 'p', 'group', 'g', 'share', 'own', now(), now()), ('4', 'project', 'mine', 'group', 'g', 'read', 'dev', now(), NULL),
          ('5', 'project', 'p', 'project_role', 'p:dev', 'see', 'own', now(), NULL);
      `);
      expect(await runMigrations(db)).toContain('015_groups_to_personal_grants');
      const { rows } = await db.query<{ row: string }>(`
        SELECT concat_ws(':', target_type, target_id, principal_type, principal_id, level) AS row FROM access_grants ORDER BY 1`);
      expect(rows.map(({ row }) => row)).toEqual(['category:c:user:dev:write', 'project:p:project_role:p:dev:see', 'project:p:user:dev:see']);
      expect((await db.query('SELECT id FROM group_grants_archive ORDER BY id')).rows).toHaveLength(4);
      expect((await db.query('SELECT user_id FROM group_members')).rows).toHaveLength(2);
    } finally {
      await db.end();
    }
  }, 30_000);

  it('slides web and client sessions on use and ends both at the absolute cap', async () => {
    const server = await boot();
    try {
      const env = envFor();
      const userId = (await server.app.inject({
        method: 'POST', url: '/auth/login',
        payload: { email: env.BOOTSTRAP_ADMIN_EMAIL, password: env.BOOTSTRAP_ADMIN_PASSWORD, clientType: 'extension' },
      })).json<{ user: { id: string } }>().user.id;
      let clock = Date.now();
      const config = resolveConfig({ sessionTtlMs: 3_600_000, refreshTokenTtlMs: 7 * 86_400_000, sessionMaxMs: 20 * 86_400_000 });
      const store = new PostgresSessionStore(pool, config, () => clock);

      const web = (await store.create(userId, 'web'))!.cookieToken!;
      for (let i = 0; i < 3; i += 1) {
        clock += 50 * 60_000;
        expect(await store.authenticate(web, 'cookie')).not.toBeNull();
      }
      clock += 61 * 60_000;
      expect(await store.authenticate(web, 'cookie')).toBeNull();

      let refresh = (await store.create(userId, 'extension'))!.refreshToken!;
      for (const days of [6, 6, 6]) {
        clock += days * 86_400_000;
        const rotated = await store.refresh(refresh);
        expect(rotated?.kind).toBe('rotated');
        refresh = rotated?.kind === 'rotated' ? rotated.refreshToken! : refresh;
      }
      clock += 3 * 86_400_000;
      expect(await store.refresh(refresh)).toBeNull();
    } finally {
      await server.close();
    }
  }, 30_000);

  it('retains credentials created in the current epoch during delayed cleanup', async () => {
    const server = await boot();
    try {
      const env = envFor();
      const login = async () => (await server.app.inject({
        method: 'POST', url: '/auth/login',
        payload: { email: env.BOOTSTRAP_ADMIN_EMAIL, password: env.BOOTSTRAP_ADMIN_PASSWORD, clientType: 'extension' },
      })).json<{ accessToken: string; user: { id: string } }>();
      const old = await login();
      const codeStore = new PostgresConnectCodeStore(pool);
      const now = Date.now();
      expect(await codeStore.save('old-code-hash', {
        id: 'cc-old', userId: old.user.id, expiresAt: now + 60_000, userRevocationEpoch: 0,
      }, now, 0)).toBe(true);
      await pool.query('UPDATE users SET revocation_epoch = 1 WHERE id = $1', [old.user.id]);
      const fresh = await login();
      expect(await codeStore.save('fresh-code-hash', {
        id: 'cc-fresh', userId: old.user.id, expiresAt: now + 60_000, userRevocationEpoch: 1,
      }, now, 1)).toBe(true);

      const store = new PostgresSessionStore(pool, resolveConfig());
      await store.revokeUser(old.user.id, 1);
      await codeStore.revokeUser(old.user.id, 1);
      expect(await store.authenticate(old.accessToken, 'access')).toBeNull();
      expect(await store.authenticate(fresh.accessToken, 'access')).toMatchObject({ userRevocationEpoch: 1 });
      expect(await codeStore.consume('old-code-hash', now)).toBeNull();
      expect(await codeStore.consume('fresh-code-hash', now)).toMatchObject({ userRevocationEpoch: 1 });

      // Delayed agent key cleanup preserves keys issued after re-enable (epoch 1) while revoking epoch 0.
      const agentProject = (await server.app.inject({
        method: 'POST', url: '/projects', headers: { authorization: `Bearer ${fresh.accessToken}` }, payload: { name: 'Epochs' },
      })).json<{ id: string }>().id;
      const agent = (await server.app.inject({
        method: 'POST', url: `/projects/${agentProject}/agents`, headers: { authorization: `Bearer ${fresh.accessToken}` },
        payload: { name: 'epoch-bot' },
      })).json<{ id: string; userId: string }>();
      const k0 = (await server.app.inject({
        method: 'POST', url: `/projects/${agentProject}/agents/${agent.id}/keys`, headers: { authorization: `Bearer ${fresh.accessToken}` },
        payload: { label: 'epoch-0' },
      })).json<{ key: string }>().key;
      await pool.query('UPDATE users SET revocation_epoch = 1 WHERE id = $1', [agent.userId]);
      const k1 = (await server.app.inject({
        method: 'POST', url: `/projects/${agentProject}/agents/${agent.id}/keys`, headers: { authorization: `Bearer ${fresh.accessToken}` },
        payload: { label: 'epoch-1' },
      })).json<{ key: string }>().key;
      const agentStore = new PostgresAgentStore(pool);
      await agentStore.revokeAllKeysForAgent(agent.id, Date.now(), 1);
      expect((await server.app.inject({ method: 'GET', url: '/me', headers: { authorization: `Bearer ${k0}` } })).statusCode).toBe(401);
      expect((await server.app.inject({ method: 'GET', url: '/me', headers: { authorization: `Bearer ${k1}` } })).statusCode).toBe(200);
    } finally {
      await server.close();
    }
  }, 30_000);

  it('shares rate-limit budgets across independent API replicas and database clients', async () => {
    const replicaPool = new Pool({ connectionString: schemaUrl });
    const replicaA = await boot();
    const replicaB = await boot();
    try {
      const replicas = [new PostgresRateLimiter(pool), new PostgresRateLimiter(replicaPool)];
      const attempts = await Promise.allSettled(Array.from({ length: 8 }, (_, i) =>
        replicas[i % 2]!.consume('shared-budget', { max: 3, windowMs: 60_000 })));
      expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(3);
      for (const result of attempts) {
        if (result.status === 'rejected') expect(result.reason).toMatchObject({ name: 'RateLimitedError' });
      }

      // Five wrong passwords close sign-in, counted across alternating API replicas.
      const replies = [];
      for (let i = 0; i < 6; i += 1) {
        const target = i % 2 === 0 ? replicaA : replicaB;
        replies.push(await target.app.inject({
          method: 'POST', url: '/auth/login',
          payload: { email: 'replica-limit@pg.test', password: 'wrong-password' },
        }));
      }
      expect(replies.slice(0, 5).every((r) => r.statusCode === 401)).toBe(true);
      expect(replies[5]?.statusCode).toBe(429);
      expect(Number(replies[5]?.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      await replicaA.close();
      await replicaB.close();
      await replicaPool.end();
    }
  }, 30_000);

  it('provisions a least-privilege runtime role that runs API + rewrap while blocking DDL and audit tampering', async () => {
    const runtimeRole = `pws_rt_${Date.now()}_${Math.floor(Math.random() * 10_000)}`;
    const runtimePassword = 'ab'.repeat(32);
    const runtimeUrl = withCredentials(schemaUrl, runtimeRole, runtimePassword);
    let runtimePool: Pool | null = null;
    let runtimeServer: RunningServer | null = null;
    try {
      await prepareDatabase(pool, { runtimePassword, roleName: runtimeRole, schema });
      // Idempotent second run on an already-migrated schema.
      await prepareDatabase(pool, { runtimePassword, roleName: runtimeRole, schema });

      const runtimeEnv = { ...envFor(), DATABASE_URL: runtimeUrl, RUN_MIGRATIONS: 'false' };
      runtimeServer = await startServer({ env: runtimeEnv, logger: false });

      const login = await runtimeServer.app.inject({
        method: 'POST', url: '/auth/login',
        payload: { email: runtimeEnv.BOOTSTRAP_ADMIN_EMAIL, password: runtimeEnv.BOOTSTRAP_ADMIN_PASSWORD, clientType: 'extension' },
      });
      expect(login.statusCode).toBe(200);
      const { accessToken: bearer, user: admin } = login.json<{ accessToken: string; user: { id: string } }>();

      const layoutRoute = { url: '/me/personal-layout', headers: { authorization: `Bearer ${bearer}` } };
      const initialLayout = { version: 0, sort: 'title-asc', folders: [] };
      expect((await runtimeServer.app.inject({ method: 'GET', ...layoutRoute })).json()).toEqual(initialLayout);
      const layoutRequest = { method: 'PUT' as const, ...layoutRoute, payload: {
        ...initialLayout, folders: [{ id: 'db', name: 'Databases', entries: [] }],
      } };
      const writes = await Promise.all([runtimeServer.app.inject(layoutRequest), runtimeServer.app.inject(layoutRequest)]);
      expect(statuses(writes)).toEqual([200, 409]);
      const stored = { ...layoutRequest.payload, version: 1 };
      expect((await runtimeServer.app.inject({ method: 'GET', ...layoutRoute })).json()).toEqual(stored);

      const proj = (await runtimeServer.app.inject({
        method: 'POST', url: '/projects', headers: { authorization: `Bearer ${bearer}` }, payload: { name: 'LeastPriv' },
      })).json<{ id: string }>();
      const secret = (await runtimeServer.app.inject({
        method: 'POST', url: '/secrets', headers: { authorization: `Bearer ${bearer}` },
        payload: { projectId: proj.id, title: 'App', payload: { password: 'runtime-role-pw' } },
      })).json<{ id: string }>();
      const revealed = await runtimeServer.app.inject({
        method: 'POST', url: `/secrets/${secret.id}/reveal`, headers: { authorization: `Bearer ${bearer}` },
      });
      expect(revealed.statusCode).toBe(200);
      expect(revealed.json<{ password: string }>().password).toBe('runtime-role-pw');

      // Agent key issue + revoke + rollback check under runtime role.
      const agent = (await runtimeServer.app.inject({
        method: 'POST', url: `/projects/${proj.id}/agents`, headers: { authorization: `Bearer ${bearer}` }, payload: { name: 'rt-bot' },
      })).json<{ id: string }>();
      const keyRes = await runtimeServer.app.inject({
        method: 'POST', url: `/projects/${proj.id}/agents/${agent.id}/keys`, headers: { authorization: `Bearer ${bearer}` },
        payload: { label: 'rt-key' },
      });
      expect(keyRes.statusCode).toBe(201);
      const { record: keyRec } = keyRes.json<{ record: { id: string } }>();
      expect((await runtimeServer.app.inject({
        method: 'DELETE', url: `/projects/${proj.id}/agents/${agent.id}/keys/${keyRec.id}`, headers: { authorization: `Bearer ${bearer}` },
      })).statusCode).toBe(200);

      // Verify transactional rollback: duplicate key_hash leaves no orphan audit row.
      runtimePool = new Pool({ connectionString: runtimeUrl });
      const agentStore = new PostgresAgentStore(runtimePool);
      const dupHash = 'cd'.repeat(32);
      const okEvent = makeAuditEvent({
        id: 'aud-pg-ok', occurredAt: new Date().toISOString(), actorId: admin.id,
        action: 'agent.key_issued', targetId: 'key-ok', meta: { agentId: agent.id },
      });
      expect(await agentStore.saveKeyIfActive(dupHash, {
        id: 'key-ok', agentId: agent.id, label: 'ok', prefix: 'pws_ag_ok',
        expiresAt: Date.now() + 60_000, createdAt: Date.now(), revokedAt: null, userRevocationEpoch: 0,
      }, okEvent)).toBe(true);
      const badEvent = makeAuditEvent({
        id: 'aud-pg-rollback', occurredAt: new Date().toISOString(), actorId: admin.id,
        action: 'agent.key_issued', targetId: 'key-dup', meta: { agentId: agent.id },
      });
      await expect(agentStore.saveKeyIfActive(dupHash, {
        id: 'key-dup', agentId: agent.id, label: 'dup', prefix: 'pws_ag_dup',
        expiresAt: Date.now() + 60_000, createdAt: Date.now(), revokedAt: null, userRevocationEpoch: 0,
      }, badEvent)).rejects.toThrow();
      const rolledBackAudit = await runtimePool.query('SELECT id FROM audit_logs WHERE id = $1', ['aud-pg-rollback']);
      expect(rolledBackAudit.rowCount).toBe(0);

      // Restricted role can rewrap DEKs (without migrations) and cannot tamper with audit_logs or schema.
      const rewrap = await runRewrapAllDeks({
        env: { ...runtimeEnv, KEK_V2: randomKekHex(), KEK_ACTIVE_VERSION: '2' },
        actorEmail: runtimeEnv.BOOTSTRAP_ADMIN_EMAIL,
      });
      expect(rewrap).toMatchObject({ rotatedCount: 1, failureCount: 0, referencedKekVersions: [2] });

      await expect(runtimePool.query('DELETE FROM audit_logs')).rejects.toThrow(/permission denied/);
      await expect(runtimePool.query("UPDATE audit_logs SET action = 'x'")).rejects.toThrow(/permission denied/);
      await expect(runtimePool.query('TRUNCATE TABLE audit_logs')).rejects.toThrow(/permission denied/);
      await expect(runtimePool.query('SELECT * FROM schema_migrations')).rejects.toThrow(/permission denied/);
      await expect(runtimePool.query('CREATE TABLE forbidden_ddl (id TEXT)')).rejects.toThrow(/permission denied/);
      await expect(runtimePool.query('ALTER TABLE audit_logs DISABLE TRIGGER ALL')).rejects.toThrow(/must be owner/);

      // Every migrated table except audit_logs, schema_migrations and the retired group tables must be granted to the runtime role.
      const missingGrants = await pool.query<{ tablename: string }>(`
        SELECT tablename FROM pg_tables
        WHERE schemaname = $1 AND tablename NOT IN ('audit_logs', 'schema_migrations', 'groups', 'group_members', 'group_grants_archive')
          AND NOT (
            has_table_privilege($2, format('%I.%I', schemaname, tablename), 'SELECT')
            AND has_table_privilege($2, format('%I.%I', schemaname, tablename), 'INSERT')
            AND has_table_privilege($2, format('%I.%I', schemaname, tablename), 'UPDATE')
            AND has_table_privilege($2, format('%I.%I', schemaname, tablename), 'DELETE')
          )
      `, [schema, runtimeRole]);
      expect(missingGrants.rows).toEqual([]);

      // Directory lookup query count stays constant as secret count grows and never reads ciphertexts.
      const runDirectoryAndCount = async (directoryPool: Pool) => {
        const executedSql: string[] = [];
        const origConnect = directoryPool.connect.bind(directoryPool);
        const spyPool = Object.create(directoryPool) as Pool;
        spyPool.connect = (async () => {
          const client = await origConnect();
          const origQuery = client.query.bind(client);
          const origRelease = client.release.bind(client);
          client.query = ((text: unknown, ...rest: unknown[]) => {
            if (typeof text === 'string') executedSql.push(text);
            return (origQuery as (...args: unknown[]) => unknown)(text, ...rest);
          }) as typeof client.query;
          client.release = ((err?: Error | boolean) => {
            client.query = origQuery;
            client.release = origRelease;
            origRelease(err);
          }) as typeof client.release;
          return client;
        }) as typeof directoryPool.connect;
        const dir = await new PostgresVaultStore(spyPool).readSecretDirectory(admin.id, proj.id);
        return { count: dir.secrets.size, queries: executedSql };
      };
      const oneSecret = await runDirectoryAndCount(runtimePool);
      for (let i = 0; i < 4; i += 1) {
        await runtimeServer.app.inject({
          method: 'POST', url: '/secrets', headers: { authorization: `Bearer ${bearer}` },
          payload: { projectId: proj.id, title: `S${i}`, payload: { password: `pw-${i}` } },
        });
      }
      const fiveSecrets = await runDirectoryAndCount(runtimePool);
      expect(oneSecret.count).toBe(1);
      expect(fiveSecrets.count).toBe(5);
      expect(fiveSecrets.queries.length).toBe(oneSecret.queries.length);
      expect(fiveSecrets.queries.join('\n')).not.toMatch(/ciphertext|password_hash/i);
    } finally {
      await runtimeServer?.close();
      await runtimePool?.end();
      await adminPool.query(`REVOKE ALL ON ALL TABLES IN SCHEMA "${schema}" FROM "${runtimeRole}"`).catch(() => undefined);
      await adminPool.query(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA "${schema}" FROM "${runtimeRole}"`).catch(() => undefined);
      await adminPool.query(`REVOKE ALL ON SCHEMA "${schema}" FROM "${runtimeRole}"`).catch(() => undefined);
      await adminPool.query(`DROP ROLE IF EXISTS "${runtimeRole}"`).catch(() => undefined);
    }
  }, 45_000);

  it('persists encrypted secrets, grants, audit logs and sessions across server restarts', async () => {
    let secretId: string;
    let bearer: string;
    let cookie: string;
    const env = envFor();

    const first = await boot();
    try {
      const health = await first.app.inject({ method: 'GET', url: '/health' });
      expect(health.statusCode).toBe(200);

      const login = await first.app.inject({
        method: 'POST', url: '/auth/login',
        payload: { email: env.BOOTSTRAP_ADMIN_EMAIL, password: env.BOOTSTRAP_ADMIN_PASSWORD, clientType: 'extension' },
      });
      expect(login.statusCode).toBe(200);
      bearer = login.json<{ accessToken: string }>().accessToken;
      const webLogin = await first.app.inject({
        method: 'POST', url: '/auth/login',
        payload: { email: env.BOOTSTRAP_ADMIN_EMAIL, password: env.BOOTSTRAP_ADMIN_PASSWORD, clientType: 'web' },
      });
      cookie = cookieFrom(webLogin);

      const project = (await first.app.inject({
        method: 'POST', url: '/projects', headers: { authorization: `Bearer ${bearer}` },
        payload: { name: 'Prod' },
      })).json<{ id: string }>();

      const created = await first.app.inject({
        method: 'POST', url: '/secrets', headers: { authorization: `Bearer ${bearer}` },
        payload: { projectId: project.id, title: 'DB Root', domain: 'db.internal', username: 'postgres', payload: { password: 'pg-secret-password' } },
      });
      expect(created.statusCode).toBe(201);
      secretId = created.json<{ id: string }>().id;
    } finally {
      await first.close();
    }

    // Boot a brand-new server instance against the same PostgreSQL schema (bootstrap must stay idempotent).
    const second = await boot();
    try {
      const me = await second.app.inject({ method: 'GET', url: '/me', headers: { cookie } });
      expect(me.statusCode).toBe(200);
      expect(me.json<{ email: string }>().email).toBe(env.BOOTSTRAP_ADMIN_EMAIL);

      const revealed = await second.app.inject({
        method: 'POST', url: `/secrets/${secretId}/reveal`, headers: { authorization: `Bearer ${bearer}` },
      });
      expect(revealed.statusCode).toBe(200);
      expect(revealed.json<{ password: string }>().password).toBe('pg-secret-password');

      const audit = await second.app.inject({
        method: 'GET', url: '/audit-logs', headers: { authorization: `Bearer ${bearer}` },
      });
      expect(audit.statusCode).toBe(200);
      expect(audit.json<{ action: string }[]>().some((e) => e.action === 'secret.revealed')).toBe(true);
    } finally {
      await second.close();
    }
  }, 30_000);

  it('handles parallel PATCH CAS, refresh rotation, single-use invites and member removal races on PostgreSQL', async () => {
    const env = envFor();
    const server = await boot();
    try {
      const login = await server.app.inject({
        method: 'POST', url: '/auth/login',
        payload: { email: env.BOOTSTRAP_ADMIN_EMAIL, password: env.BOOTSTRAP_ADMIN_PASSWORD, clientType: 'extension' },
      });
      const adminBearer = login.json<{ accessToken: string }>().accessToken;

      // 1. Concurrent single-use invite registrations -> exactly 1x 201, consumed atomically with user creation
      const inv = await server.app.inject({
        method: 'POST', url: '/auth/invitations', headers: { authorization: `Bearer ${adminBearer}` },
        payload: { email: 'racer@pg.test' },
      });
      const inviteToken = inv.json<{ inviteToken: string }>().inviteToken;
      const regs = await Promise.all(Array.from({ length: 6 }, (_, i) => server.app.inject({
        method: 'POST', url: '/auth/register', payload: { inviteToken, name: `Racer ${i}`, password: PASSWORD },
      })));
      expect(statuses(regs).filter((c) => c === 201)).toHaveLength(1);
      expect(statuses(regs).filter((c) => c === 400)).toHaveLength(5);

      const userLogin = await server.app.inject({
        method: 'POST', url: '/auth/login',
        payload: { email: 'racer@pg.test', password: PASSWORD, clientType: 'extension' },
      });
      const user = userLogin.json<{ user: { id: string }; accessToken: string; refreshToken: string }>();

      // 2. 8 concurrent PATCHes with same expectedVersion -> 1x 200, 7x 409
      const projects = (await server.app.inject({
        method: 'GET', url: '/projects', headers: { authorization: `Bearer ${user.accessToken}` },
      })).json<{ id: string }[]>();
      const personalId = projects[0]!.id;
      const sec = (await server.app.inject({
        method: 'POST', url: '/secrets', headers: { authorization: `Bearer ${user.accessToken}` },
        payload: { projectId: personalId, title: 'CAS', payload: { password: 'v1' } },
      })).json<{ id: string; version: number }>();

      const patches = await Promise.all(Array.from({ length: 8 }, (_, i) => server.app.inject({
        method: 'PATCH', url: `/secrets/${sec.id}`, headers: { authorization: `Bearer ${user.accessToken}` },
        payload: { expectedVersion: sec.version, title: `Edit ${i}`, payload: { password: `v${i}` } },
      })));
      expect(statuses(patches)).toEqual([200, ...Array<number>(7).fill(409)]);

      // 3. Concurrent member removal vs reveal (tests post-lock REPEATABLE READ snapshot)
      const team = (await server.app.inject({
        method: 'POST', url: '/projects', headers: { authorization: `Bearer ${adminBearer}` }, payload: { name: 'Team' },
      })).json<{ id: string }>();
      const teamSec = (await server.app.inject({
        method: 'POST', url: '/secrets', headers: { authorization: `Bearer ${adminBearer}` },
        payload: { projectId: team.id, title: 'Key', payload: { password: 'team-secret' } },
      })).json<{ id: string }>();
      await server.app.inject({
        method: 'POST', url: `/projects/${team.id}/members`, headers: { authorization: `Bearer ${adminBearer}` },
        payload: { userId: user.user.id, role: 'dev' },
      });
      await server.app.inject({
        method: 'POST', url: '/grants', headers: { authorization: `Bearer ${adminBearer}` },
        payload: { targetType: 'project', targetId: team.id, principalType: 'project_role', principalId: `${team.id}:dev`, level: 'read' },
      });

      const [removed, ...reveals] = await Promise.all([
        server.app.inject({
          method: 'DELETE', url: `/projects/${team.id}/members/${user.user.id}`,
          headers: { authorization: `Bearer ${adminBearer}` },
        }),
        ...Array.from({ length: 6 }, () => server.app.inject({
          method: 'POST', url: `/secrets/${teamSec.id}/reveal`, headers: { authorization: `Bearer ${user.accessToken}` },
        })),
      ]);
      expect(removed?.statusCode).toBe(204);
      expect(reveals.every((r) => r.statusCode === 200 || r.statusCode === 403)).toBe(true);
      expect((await server.app.inject({
        method: 'POST', url: `/secrets/${teamSec.id}/reveal`, headers: { authorization: `Bearer ${user.accessToken}` },
      })).statusCode).toBe(403);

      // 4. Concurrent refresh rotation: exactly 1x 200, 5x 401, and replay revokes the new access token too
      const refreshes = await Promise.all(Array.from({ length: 6 }, () => server.app.inject({
        method: 'POST', url: '/auth/refresh', payload: { refreshToken: user.refreshToken },
      })));
      expect(statuses(refreshes)).toEqual([200, 401, 401, 401, 401, 401]);
      const winner = refreshes.find((r) => r.statusCode === 200)!.json<{ accessToken: string }>();
      const afterReplay = await server.app.inject({
        method: 'GET', url: '/me', headers: { authorization: `Bearer ${winner.accessToken}` },
      });
      expect(afterReplay.statusCode).toBe(401);
    } finally {
      await server.close();
    }
  }, 45_000);

  it('rotates all DEKs from KEK V1 to V2 via runRewrapAllDeks and decrypts with V2 only', async () => {
    const kekV1 = kekV1Hex;
    const kekV2 = randomKekHex();
    const env = envFor();
    let secretId: string;

    // 1. Encrypt under KEK V1
    const v1Server = await startServer({ env: { ...env, KEK_V1: kekV1, KEK_ACTIVE_VERSION: '1' }, logger: false });
    try {
      const login = await v1Server.app.inject({
        method: 'POST', url: '/auth/login',
        payload: { email: env.BOOTSTRAP_ADMIN_EMAIL, password: env.BOOTSTRAP_ADMIN_PASSWORD, clientType: 'extension' },
      });
      const bearer = login.json<{ accessToken: string }>().accessToken;
      const project = (await v1Server.app.inject({
        method: 'POST', url: '/projects', headers: { authorization: `Bearer ${bearer}` }, payload: { name: 'Rot' },
      })).json<{ id: string }>();
      const created = await v1Server.app.inject({
        method: 'POST', url: '/secrets', headers: { authorization: `Bearer ${bearer}` },
        payload: { projectId: project.id, title: 'API Key', payload: { password: 'rotate-me-v1-to-v2' } },
      });
      expect(created.statusCode).toBe(201);
      secretId = created.json<{ id: string }>().id;
    } finally {
      await v1Server.close();
    }

    // 2. Run CLI rotation with V1 + V2 (active=2), without running migrations
    const summary = await runRewrapAllDeks({
      env: { ...env, KEK_V1: kekV1, KEK_V2: kekV2, KEK_ACTIVE_VERSION: '2' },
      actorEmail: env.BOOTSTRAP_ADMIN_EMAIL,
    });
    expect(summary).toEqual({
      activeKekVersion: 2,
      rotatedCount: 1,
      skippedCount: 0,
      failureCount: 0,
      failures: [],
      referencedKekVersions: [2],
      totpRotatedCount: 0,
    });

    // 3. Boot API with ONLY KEK_V2 (KEK_V1 retired) and verify secret decrypts cleanly
    const v2OnlyEnv: Record<string, string | undefined> = { ...env, KEK_V2: kekV2, KEK_ACTIVE_VERSION: '2' };
    delete v2OnlyEnv.KEK_V1;
    const v2Server = await startServer({ env: v2OnlyEnv, logger: false });
    try {
      const login = await v2Server.app.inject({
        method: 'POST', url: '/auth/login',
        payload: { email: env.BOOTSTRAP_ADMIN_EMAIL, password: env.BOOTSTRAP_ADMIN_PASSWORD, clientType: 'extension' },
      });
      const bearer = login.json<{ accessToken: string }>().accessToken;
      const revealed = await v2Server.app.inject({
        method: 'POST', url: `/secrets/${secretId}/reveal`, headers: { authorization: `Bearer ${bearer}` },
      });
      expect(revealed.statusCode).toBe(200);
      expect(revealed.json<{ password: string }>().password).toBe('rotate-me-v1-to-v2');
    } finally {
      await v2Server.close();
    }
  }, 30_000);

  it('atomically consumes a PostgreSQL connect code across 8 parallel exchanges and creates exactly 1 session', async () => {
    const env = envFor();
    const server = await boot();
    try {
      const login = await server.app.inject({
        method: 'POST', url: '/auth/login',
        payload: { email: env.BOOTSTRAP_ADMIN_EMAIL, password: env.BOOTSTRAP_ADMIN_PASSWORD, clientType: 'web' },
      });
      const cookie = cookieFrom(login);
      const beforeSessions = Number((await pool.query<{ count: string }>('SELECT count(*) FROM sessions')).rows[0]?.count ?? 0);

      const issued = await server.app.inject({
        method: 'POST', url: '/auth/connect-codes',
        headers: { cookie, origin: ORIGIN }, payload: { password: env.BOOTSTRAP_ADMIN_PASSWORD },
      });
      expect(issued.statusCode).toBe(201);
      const { code } = issued.json<{ code: string }>();

      const replies = await Promise.all(
        Array.from({ length: 8 }, () => server.app.inject({
          method: 'POST', url: '/auth/connect-codes/exchange', payload: { code },
        })),
      );
      expect(statuses(replies)).toEqual([200, 401, 401, 401, 401, 401, 401, 401]);

      const afterSessions = Number((await pool.query<{ count: string }>('SELECT count(*) FROM sessions')).rows[0]?.count ?? 0);
      expect(afterSessions).toBe(beforeSessions + 1);
    } finally {
      await server.close();
    }
  }, 30_000);

  it('shares rate-limit windows across replicas and admits exactly max hits under parallel load', async () => {
    const otherPool = new Pool({ connectionString: schemaUrl });
    try {
      const replicas = [new PostgresRateLimitStore(pool), new PostgresRateLimitStore(otherPool)];
      const t0 = 1_000_000;
      const limit = { max: 5, windowMs: 60_000 };
      const outcomes = await Promise.allSettled(Array.from({ length: 20 }, (_, i) =>
        new RateLimiter(replicas[i % 2], () => t0).consume('login:email:a@pg.test', limit)));
      expect(outcomes.filter(({ status }) => status === 'fulfilled')).toHaveLength(5);

      // A finished window restarts at 1; keys are stored only as digests.
      expect(await replicas[1]!.hit('login:email:a@pg.test', 60_000, t0 + 60_000)).toEqual({ count: 1, resetAt: t0 + 120_000 });
      const { rows } = await pool.query<{ key_hash: string }>('SELECT key_hash FROM rate_limits');
      expect(rows).toHaveLength(1);
      expect(rows[0]!.key_hash).not.toContain('pg.test');
    } finally {
      await otherPool.end();
    }
  });

  it('prunes expired sessions, tokens, invitations, codes and rate windows; one replica at a time', async () => {
    const server = await boot();
    try {
      const login = await server.app.inject({
        method: 'POST', url: '/auth/login',
        payload: { email: 'root@pg.test', password: 'pg-root-password-123', clientType: 'extension' },
      });
      expect(login.statusCode).toBe(200);
    } finally {
      await server.close();
    }
    const now = Date.now();
    await pool.query("INSERT INTO invitations (token_hash, id, email, expires_at) VALUES ('h1', 'i1', 'x@pg.test', $1), ('h2', 'i2', 'y@pg.test', $2)", [now - 1, now + 60_000]);
    await pool.query("INSERT INTO rate_limits (key_hash, count, reset_at) VALUES ('old', 3, $1), ('live', 1, $2)", [now - 1, now + 60_000]);
    const day = 24 * 60 * 60 * 1000;
    await pool.query(`INSERT INTO login_guards (key_hash, email_hash, last_attempt_at, trusted_until)
      VALUES ('stale', 'e', $1, 0), ('fresh', 'e', $2, 0), ('known', 'e', $1, $3)`, [now - day - 1, now, now + day]);
    await pool.query("UPDATE session_tokens SET expires_at = $1 WHERE kind = 'access'", [now - 1]);

    // Two replicas at once: either one skips the round (try-lock) or the second finds nothing left.
    const runs = (await Promise.all([pruneExpired(pool, now), pruneExpired(pool, now)])).filter((run) => run !== null);
    const total = (key: 'sessions' | 'sessionTokens' | 'invitations' | 'rateLimits') =>
      runs.reduce((sum, run) => sum + run[key], 0);
    expect([total('sessions'), total('sessionTokens'), total('invitations'), total('rateLimits')]).toEqual([0, 1, 1, 1]);
    const guards = await pool.query<{ key_hash: string }>("SELECT key_hash FROM login_guards WHERE email_hash = 'e' ORDER BY 1");
    expect(guards.rows.map((row) => row.key_hash)).toEqual(['fresh', 'known']);
    const left = await pool.query<{ kind: string }>('SELECT kind FROM session_tokens');
    expect(left.rows.map(({ kind }) => kind)).toEqual(['refresh']);

    await pool.query('UPDATE sessions SET expires_at = $1', [now - 1]);
    expect(await pruneExpired(pool, now)).toMatchObject({ sessions: 1 });
    expect((await pool.query('SELECT 1 FROM session_tokens')).rowCount).toBe(0);
  });

  it('applies lock and statement timeouts to the runtime pool', async () => {
    const server = await startServer({ env: { ...envFor(), DB_LOCK_TIMEOUT_MS: '1234', DB_STATEMENT_TIMEOUT_MS: '4321' }, logger: false });
    try {
      const client = await server.pool.connect();
      try {
        expect((await client.query<{ lock_timeout: string }>('SHOW lock_timeout')).rows[0]?.lock_timeout).toBe('1234ms');
        expect((await client.query<{ statement_timeout: string }>('SHOW statement_timeout')).rows[0]?.statement_timeout).toBe('4321ms');
      } finally {
        client.release();
      }
    } finally {
      await server.close();
    }
  });
});
