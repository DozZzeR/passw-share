import { InMemoryVaultStore, KeyRing, createVaultCrypto } from '@passw-share/core';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { resolveConfig } from '../src/config.js';
import { parseServerEnv } from '../src/env.js';
import { mapError } from '../src/http/error-handler.js';
import { randomKekHex, setup } from './helpers.js';

describe('directory routes, healthcheck, env parsing & db boundaries', () => {
  it('advertises the configured web page independently of the API request host', async () => {
    const app = buildApp({
      store: new InMemoryVaultStore(), crypto: createVaultCrypto(new KeyRing({ 1: Buffer.alloc(32, 1) }, 1)),
      config: { webAppUrl: 'https://team.example/vault/' },
    });
    try {
      const response = await app.inject({ method: 'GET', url: '/server-info', headers: { host: 'localhost' } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ webAppUrl: 'https://team.example/vault/' });
    } finally {
      await app.close();
    }
  });
  it('exposes /health with 200 ok and 503 when healthCheck fails', async () => {
    const store = new InMemoryVaultStore();
    const crypto = createVaultCrypto(new KeyRing({ 1: Buffer.alloc(32, 1) }, 1));
    const healthy = buildApp({ store, crypto, healthCheck: async () => undefined });
    const okRes = await healthy.inject({ method: 'GET', url: '/health' });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toEqual({ status: 'ok' });

    const broken = buildApp({
      store, crypto, healthCheck: async () => { throw new Error('secret-db-creds'); },
    });
    const failRes = await broken.inject({ method: 'GET', url: '/health' });
    expect(failRes.statusCode).toBe(503);
    expect(failRes.json()).toEqual({ status: 'unavailable' });
    expect(failRes.body).not.toContain('secret-db-creds');
  });

  it('serves workspaces, categories, members, groups, grants and /admin/users without passwordHash', async () => {
    const { call, root, onboard } = await setup();
    const admin = await root();
    const dev = await onboard(admin, 'dev1');

    // Workspaces
    const wsRes = await call({
      method: 'POST', url: '/workspaces', cookie: admin.cookie, payload: { name: 'Client A', kind: 'client' },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspace = wsRes.json<{ id: string }>();

    expect((await call({
      method: 'POST', url: '/workspaces', bearer: dev.bearer, payload: { name: 'No', kind: 'company' },
    })).statusCode).toBe(403);

    const adminWorkspaces = (await call({ method: 'GET', url: '/workspaces', bearer: admin.bearer }))
      .json<{ id: string; kind: string }[]>();
    expect(adminWorkspaces.some((ws) => ws.id === workspace.id)).toBe(true);
    expect(adminWorkspaces.some((ws) => ws.kind === 'personal')).toBe(false); // Root seed had no personal ws, dev's personal is hidden

    // Project + category + member + remove member
    const project = (await call({
      method: 'POST', url: '/projects', bearer: admin.bearer, payload: { name: 'App', workspaceId: workspace.id },
    })).json<{ id: string }>();
    const category = (await call({
      method: 'POST', url: `/projects/${project.id}/categories`, bearer: admin.bearer, payload: { name: 'API' },
    })).json<{ id: string }>();

    expect((await call({ method: 'GET', url: `/projects/${project.id}/categories`, bearer: admin.bearer }))
      .json<{ id: string }[]>().map((c) => c.id)).toEqual([category.id]);

    expect((await call({
      method: 'POST', url: `/projects/${project.id}/members`, bearer: admin.bearer,
      payload: { userId: dev.userId, role: 'dev' },
    })).statusCode).toBe(201);
    expect((await call({ method: 'GET', url: `/projects/${project.id}/members`, bearer: dev.bearer }))
      .json<{ userId: string }[]>().length).toBe(2);

    // Groups + grants
    const group = (await call({
      method: 'POST', url: '/groups', bearer: admin.bearer, payload: { name: 'Platform' },
    })).json<{ id: string }>();
    expect((await call({
      method: 'POST', url: `/groups/${group.id}/members`, bearer: admin.bearer, payload: { userId: dev.userId },
    })).statusCode).toBe(200);
    expect((await call({ method: 'GET', url: '/groups', bearer: dev.bearer }))
      .json<{ id: string }[]>().map((g) => g.id)).toEqual([group.id]);

    const grant = (await call({
      method: 'POST', url: '/grants', bearer: admin.bearer,
      payload: { targetType: 'project', targetId: project.id, principalType: 'group', principalId: group.id, level: 'read' },
    })).json<{ id: string }>();
    expect((await call({ method: 'GET', url: `/grants?projectId=${project.id}`, bearer: admin.bearer }))
      .json<{ id: string }[]>().map((g) => g.id)).toEqual([grant.id]);
    expect((await call({ method: 'GET', url: `/grants?projectId=${project.id}`, bearer: dev.bearer }))
      .json()).toEqual([]);

    expect((await call({
      method: 'DELETE', url: `/groups/${group.id}/members/${dev.userId}`, bearer: admin.bearer,
    })).statusCode).toBe(200);
    expect((await call({
      method: 'DELETE', url: `/projects/${project.id}/members/${dev.userId}`, bearer: admin.bearer,
    })).statusCode).toBe(204);

    // /admin/users strictly hides passwordHash and rejects regular user
    expect((await call({ method: 'GET', url: '/admin/users', bearer: dev.bearer })).statusCode).toBe(403);
    const usersRes = await call({ method: 'GET', url: '/admin/users', bearer: admin.bearer });
    expect(usersRes.statusCode).toBe(200);
    expect(usersRes.body).not.toContain('passwordHash');
    expect(usersRes.json<{ id: string }[]>().length).toBe(2);
  });

  it('parses server environment variables and validates KEKs and bootstrap trio', () => {
    const hexKey = randomKekHex();
    const b64Key = Buffer.from(randomKekHex(), 'hex').toString('base64');
    const env = parseServerEnv({
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/passwshare',
      HOST: '127.0.0.1',
      PORT: '4000',
      KEK_V1: hexKey,
      KEK_V2: b64Key,
      KEK_ACTIVE_VERSION: '2',
      ALLOWED_ORIGINS: 'https://a.test, https://b.test',
      SECURE_COOKIES: 'false',
      BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test',
      BOOTSTRAP_ADMIN_NAME: 'Admin',
      BOOTSTRAP_ADMIN_PASSWORD: 'super-secret-password',
    });
    expect(env.host).toBe('127.0.0.1');
    expect(env.port).toBe(4000);
    expect(env.keyRing.activeVersion).toBe(2);
    expect(env.apiConfig.allowedOrigins).toEqual(['https://a.test', 'https://b.test']);
    expect(env.apiConfig.secureCookies).toBe(false);
    expect(env.bootstrapAdmin?.email).toBe('admin@example.test');

    expect(() => parseServerEnv({
      DATABASE_URL: 'postgresql://localhost/db', KEK_V1: 'short', KEK_ACTIVE_VERSION: '1',
    })).toThrow();
    expect(() => parseServerEnv({
      DATABASE_URL: 'postgresql://localhost/db', KEK_V1: hexKey, KEK_ACTIVE_VERSION: '1',
      BOOTSTRAP_ADMIN_EMAIL: 'only-email@example.test',
    })).toThrow();
  });

  it('forbids pg and db adapter imports in both routes and services', async () => {
    const eslint = new ESLint();
    const [routePg] = await eslint.lintText("import { Pool } from 'pg';\nexport const x = Pool;\n", {
      filePath: 'apps/api/src/routes/fixture.js',
    });
    expect(routePg?.fatalErrorCount).toBe(0);
    expect(routePg?.messages.map((m) => m.ruleId)).toContain('critic/api-route-boundary');

    const [servicePg] = await eslint.lintText("import { Pool } from 'pg';\nexport const x = Pool;\n", {
      filePath: 'apps/api/src/services/fixture.js',
    });
    expect(servicePg?.fatalErrorCount).toBe(0);
    expect(servicePg?.messages.map((m) => m.ruleId)).toContain('no-restricted-imports');

    const [serviceDb] = await eslint.lintText("import { PostgresVaultStore } from '../db/postgres-vault-store.js';\nexport const y = PostgresVaultStore;\n", {
      filePath: 'apps/api/src/services/fixture.js',
    });
    expect(serviceDb?.fatalErrorCount).toBe(0);
    expect(serviceDb?.messages.map((m) => m.ruleId)).toContain('no-restricted-imports');
  }, 30_000);

  it('refuses placeholder KEKs and a missing active KEK', () => {
    const base = { DATABASE_URL: 'postgresql://localhost/db', KEK_ACTIVE_VERSION: '1' };
    expect(() => parseServerEnv({ ...base, KEK_V1: '0'.repeat(64) })).toThrow(/placeholder/);
    expect(() => parseServerEnv({ ...base, KEK_V1: 'ab'.repeat(32) })).toThrow(/placeholder/);
    expect(() => parseServerEnv({ ...base, KEK_V1: '' })).toThrow(/KEK_V1 must be set/);
    expect(() => parseServerEnv({ ...base, KEK_V1: randomKekHex() })).not.toThrow();
  });

  it('uses a __Host- session cookie when cookies are Secure', () => {
    expect(resolveConfig({}).cookieName).toBe('__Host-pws_session');
    expect(resolveConfig({ secureCookies: false }).cookieName).toBe('pws_session');
    expect(resolveConfig({ cookieName: 'custom' }).cookieName).toBe('custom');
  });

  it('defaults DB timeouts and maps lock/statement timeouts to a retryable 503', () => {
    const env = parseServerEnv({
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/passwshare', KEK_V1: randomKekHex(), KEK_ACTIVE_VERSION: '1',
    });
    expect(env.dbTimeouts).toEqual({ statementMs: 15_000, lockMs: 5_000, idleInTransactionMs: 30_000 });
    expect(mapError(Object.assign(new Error('lock'), { code: '55P03' }))).toEqual({ status: 503, body: { error: 'BUSY' }, retryAfter: 1 });
    expect(mapError(Object.assign(new Error('slow'), { code: '57014' })).status).toBe(503);
  });
});
