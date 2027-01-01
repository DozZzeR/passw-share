import { describe, expect, it } from 'vitest';
import { FOREIGN, ORIGIN, PASSWORD, setup } from './helpers.js';

describe('CSRF', () => {
  it('rejects cookie mutations from foreign or missing origins and lets bearer through', async () => {
    const { app, call, root, onboard, personalProject, createSecret } = await setup();
    const user = await onboard(await root(), 'hana');
    const projectId = await personalProject(user);
    const secret = await createSecret(user, projectId);
    const body = { projectId, title: 'Db', payload: { password: 'x' } };

    for (const origin of [FOREIGN, null]) {
      expect((await call({ method: 'POST', url: '/secrets', cookie: user.cookie, origin, payload: body })).statusCode).toBe(403);
      expect((await call({
        method: 'PATCH', url: `/secrets/${secret.id}`, cookie: user.cookie, origin,
        payload: { expectedVersion: 1, title: 'Hacked', payload: { password: 'y' } },
      })).statusCode).toBe(403);
      expect((await call({ method: 'DELETE', url: `/secrets/${secret.id}?expectedVersion=1`, cookie: user.cookie, origin })).statusCode).toBe(403);
    }
    expect((await call({ method: 'GET', url: '/secrets', cookie: user.cookie, origin: FOREIGN })).statusCode).toBe(200);

    expect((await call({ method: 'POST', url: '/secrets', cookie: user.cookie, origin: ORIGIN, payload: body })).statusCode).toBe(201);
    for (const [referer, expected] of [[`${ORIGIN}/vault/page`, 201], [`${FOREIGN}/attack`, 403], ['not a url', 403]] as const) {
      const response = await app.inject({ method: 'POST', url: '/secrets', headers: { cookie: user.cookie, referer }, payload: body });
      expect(response.statusCode).toBe(expected);
    }
    expect((await call({ method: 'POST', url: '/secrets', bearer: user.bearer, origin: FOREIGN, payload: body })).statusCode).toBe(201);
    expect((await call({ method: 'DELETE', url: `/secrets/${secret.id}?expectedVersion=1`, bearer: user.bearer, origin: FOREIGN })).statusCode).toBe(204);
  }, 30_000);
});

describe('permission matrix', () => {
  it('enforces see/read, the personal-vault wall and admin-only audit', async () => {
    const { call, root, onboard, personalProject, createSecret } = await setup();
    const admin = await root();
    const alice = await onboard(admin, 'alice');
    const bob = await onboard(admin, 'bob');
    const personalSecret = await createSecret(alice, await personalProject(alice), 'alice-personal-only');
    // Personal secrets cannot be shared directly.
    expect((await call({
      method: 'POST', url: '/grants', bearer: alice.bearer,
      payload: { targetType: 'secret', targetId: personalSecret.id, principalType: 'user', principalId: bob.userId, level: 'see' },
    })).statusCode).toBe(403);
    expect((await call({ method: 'POST', url: `/secrets/${personalSecret.id}/reveal`, bearer: admin.bearer })).statusCode).toBe(403);

    await call({ method: 'PATCH', url: `/admin/users/${alice.userId}/permissions`, bearer: admin.bearer, payload: { canCreateProjects: true } });
    const sharedProj = (await call({ method: 'POST', url: '/projects', bearer: alice.bearer, payload: { name: 'TeamVault' } })).json<{ id: string }>();
    await call({ method: 'POST', url: `/projects/${sharedProj.id}/members`, bearer: alice.bearer, payload: { email: 'bob@example.test', role: 'viewer' } });
    const secret = await createSecret(alice, sharedProj.id, 'alice-top-secret');

    const grant = await call({
      method: 'POST', url: '/grants', bearer: alice.bearer,
      payload: { targetType: 'secret', targetId: secret.id, projectId: sharedProj.id, principalType: 'user', principalId: bob.userId, level: 'see' },
    });
    expect(grant.statusCode).toBe(201);

    const listed = await call({ method: 'GET', url: '/secrets?domain=mail.example.test', bearer: bob.bearer });
    expect(listed.statusCode).toBe(200);
    const [summary] = listed.json<Record<string, unknown>[]>();
    expect(summary).toMatchObject({ id: secret.id, title: 'Mail', username: 'ops', domain: 'mail.example.test' });
    for (const hidden of ['url', 'envelope', 'password', 'payload']) expect(summary).not.toHaveProperty(hidden);
    expect((await call({ method: 'GET', url: '/secrets?domain=other.test', bearer: bob.bearer })).json()).toEqual([]);

    expect((await call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: bob.bearer })).statusCode).toBe(403);
    expect((await call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: admin.bearer })).statusCode).toBe(403);
    const reveal = await call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: alice.bearer });
    expect(reveal.statusCode).toBe(200);
    expect(reveal.headers['cache-control']).toBe('no-store');
    expect(reveal.json()).toMatchObject({ password: 'alice-top-secret' });

    expect((await call({ method: 'GET', url: '/audit-logs', bearer: bob.bearer })).statusCode).toBe(403);
    const audit = await call({ method: 'GET', url: '/audit-logs', bearer: admin.bearer });
    expect(audit.statusCode).toBe(200);
    expect(audit.json<{ action: string }[]>().some(({ action }) => action === 'secret.revealed')).toBe(true);
    expect(audit.body).not.toContain('alice-top-secret');
  }, 30_000);

  it('manages projects, categories, members and moves secrets out of the personal vault', async () => {
    const { call, root, onboard, personalProject, createSecret } = await setup();
    const admin = await root();
    const alice = await onboard(admin, 'alina');
    const bob = await onboard(admin, 'boris');
    const secret = await createSecret(alice, await personalProject(alice));

    // New users need the server-level right before they can create shared projects.
    expect((await call({ method: 'POST', url: '/projects', bearer: alice.bearer, payload: { name: 'Shop' } })).statusCode).toBe(403);
    expect((await call({
      method: 'PATCH', url: `/admin/users/${alice.userId}/permissions`, bearer: bob.bearer, payload: { canCreateProjects: true },
    })).statusCode).toBe(403);
    const granted = await call({
      method: 'PATCH', url: `/admin/users/${alice.userId}/permissions`, bearer: admin.bearer, payload: { canCreateProjects: true },
    });
    expect(granted.json()).toMatchObject({ id: alice.userId, canCreateProjects: true });
    const project = await call({ method: 'POST', url: '/projects', bearer: alice.bearer, payload: { name: 'Shop' } });
    expect(project.statusCode).toBe(201);
    const projectId = project.json<{ id: string }>().id;
    const category = await call({ method: 'POST', url: `/projects/${projectId}/categories`, bearer: alice.bearer, payload: { name: 'Hosting' } });
    expect(category.statusCode).toBe(201);
    expect(category.json()).toMatchObject({ projectId, slug: 'hosting' });
    expect((await call({ method: 'POST', url: `/projects/${projectId}/categories`, bearer: alice.bearer, payload: { name: 'hosting' } })).statusCode).toBe(409);
    expect((await call({ method: 'POST', url: `/projects/${projectId}/categories`, bearer: bob.bearer, payload: { name: 'Mine' } })).statusCode).toBe(403);

    expect((await call({ method: 'POST', url: `/projects/${projectId}/members`, bearer: alice.bearer, payload: { userId: bob.userId, role: 'dev' } })).statusCode).toBe(201);
    expect((await call({ method: 'POST', url: `/projects/${projectId}/members`, bearer: alice.bearer, payload: { userId: bob.userId, role: 'qa' } })).statusCode).toBe(409);
    expect((await call({ method: 'POST', url: `/projects/${projectId}/members`, bearer: alice.bearer, payload: { userId: bob.userId, role: 'boss' } })).statusCode).toBe(400);
    expect((await call({ method: 'GET', url: '/projects', bearer: bob.bearer })).json<{ id: string }[]>().map(({ id }) => id)).toContain(projectId);

    const categoryId = category.json<{ id: string }>().id;
    const moved = await call({
      method: 'POST', url: `/secrets/${secret.id}/move`, bearer: alice.bearer,
      payload: { expectedVersion: 1, targetProjectId: projectId, targetCategoryId: categoryId },
    });
    expect(moved.statusCode).toBe(200);
    expect(moved.json()).toMatchObject({ projectId, categoryId, version: 2 });

    expect((await call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: bob.bearer })).statusCode).toBe(403);
    await call({
      method: 'POST', url: '/grants', bearer: alice.bearer,
      payload: { targetType: 'project', targetId: projectId, principalType: 'project_role', principalId: `${projectId}:dev`, level: 'read' },
    });
    expect((await call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: bob.bearer })).statusCode).toBe(200);
    expect((await call({ method: 'DELETE', url: `/secrets/${secret.id}?expectedVersion=2`, bearer: bob.bearer })).statusCode).toBe(403);
    expect((await call({ method: 'DELETE', url: `/secrets/${secret.id}`, bearer: alice.bearer })).statusCode).toBe(400);
    expect((await call({ method: 'DELETE', url: `/secrets/${secret.id}?expectedVersion=2`, bearer: alice.bearer })).statusCode).toBe(204);
    expect((await call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: alice.bearer })).statusCode).toBe(404);
  }, 30_000);
});

describe('rate limiting', () => {
  it('returns 429 with Retry-After for login and reveal', async () => {
    const { call, root, onboard, personalProject, createSecret } = await setup({
      loginLimit: { max: 3, windowMs: 60_000 }, revealLimit: { max: 2, windowMs: 60_000 },
    });
    const user = await onboard(await root(), 'ivan');
    const attempts = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      attempts.push(await call({ method: 'POST', url: '/auth/login', payload: { email: 'victim@example.test', password: 'guess' } }));
    }
    expect(attempts.map(({ statusCode }) => statusCode)).toEqual([401, 401, 401, 429]);
    expect(Number(attempts[3]?.headers['retry-after'])).toBeGreaterThan(0);

    const secret = await createSecret(user, await personalProject(user));
    const reveals = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      reveals.push((await call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: user.bearer })).statusCode);
    }
    expect(reveals).toEqual([200, 200, 429]);
  }, 30_000);

  it('blocks per-IP email spraying across distinct addresses before scrypt/DB exhaustion', async () => {
    const { call } = await setup({
      loginLimit: { max: 10, windowMs: 60_000 },
      loginIpLimit: { max: 3, windowMs: 60_000 },
    });
    const attempts = [];
    for (let i = 0; i < 4; i += 1) {
      attempts.push(await call({
        method: 'POST', url: '/auth/login', payload: { email: `spray-${i}@example.test`, password: 'guess' },
      }));
    }
    expect(attempts.map(({ statusCode }) => statusCode)).toEqual([401, 401, 401, 429]);
    expect(Number(attempts[3]?.headers['retry-after'])).toBeGreaterThan(0);
  }, 30_000);

  it('invalidates pre-disable sessions and connect codes permanently across disable -> enable via revocationEpoch', async () => {
    const { call, root, onboard } = await setup();
    const admin = await root();
    const bob = await onboard(admin, 'bob');

    const codeRes = await call({ method: 'POST', url: '/auth/connect-codes', cookie: bob.cookie, payload: { password: PASSWORD } });
    expect(codeRes.statusCode).toBe(201);
    const { code } = codeRes.json<{ code: string }>();

    // Disable then immediately re-enable bob.
    expect((await call({
      method: 'PATCH', url: `/admin/users/${bob.userId}/status`, cookie: admin.cookie, payload: { status: 'disabled' },
    })).statusCode).toBe(200);
    expect((await call({
      method: 'PATCH', url: `/admin/users/${bob.userId}/status`, cookie: admin.cookie, payload: { status: 'active' },
    })).statusCode).toBe(200);

    // Pre-disable bearer, refresh, and connect code must remain permanently invalid after re-enable.
    expect((await call({ method: 'GET', url: '/me', bearer: bob.bearer })).statusCode).toBe(401);
    expect((await call({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: bob.refreshToken } })).statusCode).toBe(401);
    expect((await call({ method: 'POST', url: '/auth/connect-codes/exchange', payload: { code } })).statusCode).toBe(401);
  }, 30_000);
});

describe('request log', () => {
  it('keeps the path and drops the query, which names the site looked up', async () => {
    let log = '';
    const { call, root } = await setup({}, undefined, { stream: { write: (line: string) => { log += line; } } });
    const admin = await root();
    expect((await call({ method: 'GET', url: '/secrets?domain=private-host.example', bearer: admin.bearer })).statusCode).toBe(200);
    await call({ method: 'GET', url: '/no-such-page?domain=private-host.example' });
    expect(log).toContain('"url":"/secrets"');
    expect(log).toContain('"url":"/no-such-page"');
    expect(log).toContain('"remoteAddress"');
    expect(log).not.toContain('private-host');
  });
});
