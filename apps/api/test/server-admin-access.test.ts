import { expect, it } from 'vitest';
import { PASSWORD, setup } from './helpers.js';

/**
 * Security audit 2026-12-28, finding 1: server admins must not reach the secrets of a shared project
 * they were not let into, neither directly nor through an account or an agent key they control.
 */
it('gives server admins no way into a foreign project', async () => {
  const { call, root, onboard, login, createSecret, app } = await setup({ newUsersCanCreateProjects: true });
  try {
    const superAdmin = await root();
    const owner = await onboard(superAdmin, 'olga');
    const plain = await onboard(superAdmin, 'pavel');
    expect((await call({ method: 'PATCH', url: `/admin/users/${plain.userId}/role`, cookie: superAdmin.cookie,
      payload: { systemRole: 'admin' } })).statusCode).toBe(200);
    const admin = await login('pavel@example.test', PASSWORD);
    const puppet = await onboard(admin, 'puppet');
    const project = (await call({ method: 'POST', url: '/projects', cookie: owner.cookie, payload: { name: 'Infra' } }))
      .json<{ id: string }>().id;
    const secret = await createSecret(owner, project, 'foreign-password');

    for (const actor of [superAdmin, admin]) {
      for (const userId of [actor.userId, puppet.userId]) {
        expect((await call({ method: 'POST', url: `/admin/projects/${project}/transfer`, cookie: actor.cookie,
          payload: { userId } })).statusCode).toBeGreaterThanOrEqual(400);
        for (const role of ['project_admin', 'viewer']) {
          expect((await call({ method: 'POST', url: `/projects/${project}/members`, cookie: actor.cookie,
            payload: { userId, role } })).statusCode).toBe(403);
        }
      }
      expect((await call({ method: 'PATCH', url: `/projects/${project}`, cookie: actor.cookie,
        payload: { name: 'Mine' } })).statusCode).toBe(403);
    }

    // An agent trusted with the secret: no server admin may mint a key that opens it.
    const agent = (await call({ method: 'POST', url: `/projects/${project}/agents`, cookie: owner.cookie, payload: { name: 'bot' } }))
      .json<{ id: string; userId: string }>();
    expect((await call({ method: 'POST', url: '/grants', cookie: owner.cookie, payload: {
      targetType: 'secret', targetId: secret.id, principalType: 'user', principalId: agent.userId, level: 'read',
    } })).statusCode).toBe(201);
    for (const actor of [superAdmin, admin]) {
      expect((await call({ method: 'POST', url: `/projects/${project}/agents/${agent.id}/keys`, cookie: actor.cookie,
        payload: { label: 'late' } })).statusCode).toBe(403);
    }

    for (const actor of [superAdmin, admin, puppet]) {
      expect((await call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, cookie: actor.cookie })).statusCode).toBe(403);
    }
  } finally {
    await app.close();
  }
}, 30_000);

it('lets a member manager neither add members nor rename the project', async () => {
  const { call, root, onboard, app } = await setup({ newUsersCanCreateProjects: true });
  try {
    const admin = await root();
    const owner = await onboard(admin, 'olga');
    const manager = await onboard(admin, 'maks');
    const project = (await call({ method: 'POST', url: '/projects', cookie: owner.cookie, payload: { name: 'Infra' } }))
      .json<{ id: string }>().id;
    expect((await call({ method: 'POST', url: `/projects/${project}/members`, cookie: owner.cookie,
      payload: { userId: manager.userId, role: 'member_manager' } })).statusCode).toBe(201);
    expect((await call({ method: 'POST', url: `/projects/${project}/members`, cookie: manager.cookie,
      payload: { userId: admin.userId, role: 'viewer' } })).statusCode).toBe(403);
    expect((await call({ method: 'PATCH', url: `/projects/${project}`, cookie: manager.cookie,
      payload: { name: 'Renamed' } })).statusCode).toBe(403);
  } finally {
    await app.close();
  }
}, 30_000);
