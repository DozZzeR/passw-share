import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runRewrapAllDeks } from '../src/cli/rewrap-all-deks.js';
import { pruneExpired } from '../src/db/maintenance.js';
import { runMigrations } from '../src/db/migrate.js';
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

describe.skipIf(!PG_TEST_URL)('PostgreSQL integration, persistence & concurrency', () => {
  const schema = `pws_test_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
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
    await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await adminPool.end();
  });

  beforeEach(async () => {
    // Runs strictly inside the ephemeral test schema; never touches public or audit_logs.
    await pool.query(`
      TRUNCATE TABLE
        rate_limits, agent_keys, agent_accounts, connect_codes, session_tokens, sessions, invitations, access_grants, project_members,
        group_members, groups, secrets, categories, projects, workspaces, users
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
  });

  it('persists encrypted secrets, groups, grants, audit logs and sessions across server restarts', async () => {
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

  it('handles parallel PATCH CAS, refresh rotation, single-use invites and group revoke races on PostgreSQL', async () => {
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

      // 3. Concurrent group removal vs reveal (tests post-lock REPEATABLE READ snapshot)
      const team = (await server.app.inject({
        method: 'POST', url: '/projects', headers: { authorization: `Bearer ${adminBearer}` }, payload: { name: 'Team' },
      })).json<{ id: string }>();
      const teamSec = (await server.app.inject({
        method: 'POST', url: '/secrets', headers: { authorization: `Bearer ${adminBearer}` },
        payload: { projectId: team.id, title: 'Key', payload: { password: 'team-secret' } },
      })).json<{ id: string }>();
      const group = (await server.app.inject({
        method: 'POST', url: '/groups', headers: { authorization: `Bearer ${adminBearer}` }, payload: { name: 'Ops' },
      })).json<{ id: string }>();
      await server.app.inject({
        method: 'POST', url: `/groups/${group.id}/members`, headers: { authorization: `Bearer ${adminBearer}` },
        payload: { userId: user.user.id },
      });
      await server.app.inject({
        method: 'POST', url: '/grants', headers: { authorization: `Bearer ${adminBearer}` },
        payload: { targetType: 'project', targetId: team.id, principalType: 'group', principalId: group.id, level: 'read' },
      });

      const [removed, ...reveals] = await Promise.all([
        server.app.inject({
          method: 'DELETE', url: `/groups/${group.id}/members/${user.user.id}`,
          headers: { authorization: `Bearer ${adminBearer}` },
        }),
        ...Array.from({ length: 6 }, () => server.app.inject({
          method: 'POST', url: `/secrets/${teamSec.id}/reveal`, headers: { authorization: `Bearer ${user.accessToken}` },
        })),
      ]);
      expect(removed?.statusCode).toBe(200);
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
        headers: { cookie, origin: ORIGIN },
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
    await pool.query("UPDATE session_tokens SET expires_at = $1 WHERE kind = 'access'", [now - 1]);

    // Two replicas at once: either one skips the round (try-lock) or the second finds nothing left.
    const runs = (await Promise.all([pruneExpired(pool, now), pruneExpired(pool, now)])).filter((run) => run !== null);
    const total = (key: 'sessions' | 'sessionTokens' | 'invitations' | 'rateLimits') =>
      runs.reduce((sum, run) => sum + run[key], 0);
    expect([total('sessions'), total('sessionTokens'), total('invitations'), total('rateLimits')]).toEqual([0, 1, 1, 1]);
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
