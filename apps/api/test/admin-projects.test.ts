import { describe, expect, it } from 'vitest';
import { PASSWORD, setup } from './helpers.js';

describe('server administration of shared projects and users', () => {
  it('lists, transfers and deletes shared projects without exposing secrets', async () => {
    let time = Date.now();
    const { call, root, onboard, login, createSecret, completeTransfers } =
      await setup({ newUsersCanCreateProjects: true }, () => time);
    let admin = await root();
    const alice = await onboard(admin, 'alina');
    let bob = await onboard(admin, 'boris');
    const created = await call({ method: 'POST', url: '/projects', bearer: alice.bearer, payload: { name: 'Shop' } });
    expect(created.statusCode).toBe(201);
    const projectId = created.json<{ id: string }>().id;
    const secret = await createSecret(alice, projectId, 'shop-db-marker');

    expect((await call({ method: 'GET', url: '/admin/projects', bearer: bob.bearer })).statusCode).toBe(403);
    const listed = await call({ method: 'GET', url: '/admin/projects', bearer: admin.bearer });
    expect(listed.json<{ id: string }[]>().map(({ id }) => id)).toEqual([projectId]);
    expect(listed.body).not.toContain('shop-db-marker');
    // The super admin manages the project but reads nothing in it.
    expect((await call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: admin.bearer })).statusCode).toBe(403);

    const transfer = () => call({
      method: 'POST', url: `/admin/projects/${projectId}/transfer`, bearer: admin.bearer, payload: { userId: bob.userId },
    });
    // Only a member can receive the project, and only its own admin adds members.
    expect((await transfer()).statusCode).toBe(400);
    expect((await call({ method: 'POST', url: `/projects/${projectId}/members`, bearer: alice.bearer,
      payload: { userId: bob.userId, role: 'viewer' } })).statusCode).toBe(201);
    expect((await transfer()).statusCode).toBe(202);
    expect((await transfer()).statusCode).toBe(409);
    expect((await call({ method: 'GET', url: '/admin/projects', bearer: admin.bearer })).json()[0].transfer)
      .toMatchObject({ toUserId: bob.userId });

    // Nothing changes before the three days are over.
    time += 3 * 24 * 60 * 60 * 1000 - 1;
    expect(await completeTransfers()).toBe(0);
    time += 1;
    expect(await completeTransfers()).toBe(1);
    expect(await completeTransfers()).toBe(0);
    admin = await root();
    bob = await login('boris@example.test', PASSWORD);
    expect((await call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: bob.bearer })).json())
      .toMatchObject({ password: 'shop-db-marker' });

    expect((await call({ method: 'DELETE', url: `/admin/projects/${projectId}`, bearer: bob.bearer })).statusCode).toBe(403);
    expect((await call({ method: 'DELETE', url: `/admin/projects/${projectId}`, bearer: admin.bearer })).statusCode).toBe(204);
    expect((await call({ method: 'GET', url: '/admin/projects', bearer: admin.bearer })).json()).toEqual([]);
  });

  it('deletes a user with their vault and cuts their sessions; the email can be invited again', async () => {
    const { call, root, onboard, personalProject, createSecret, login } = await setup();
    const admin = await root();
    const carol = await onboard(admin, 'carol');
    await createSecret(carol, await personalProject(carol));

    expect((await call({ method: 'DELETE', url: `/admin/users/${carol.userId}`, bearer: carol.bearer })).statusCode).toBe(403);
    expect((await call({ method: 'DELETE', url: `/admin/users/${carol.userId}`, bearer: admin.bearer })).statusCode).toBe(204);
    expect((await call({ method: 'GET', url: '/me', bearer: carol.bearer })).statusCode).toBe(401);
    expect((await call({ method: 'GET', url: '/me', cookie: carol.cookie })).statusCode).toBe(401);
    const users = await call({ method: 'GET', url: '/admin/users', bearer: admin.bearer });
    expect(users.json<{ id: string }[]>().some(({ id }) => id === carol.userId)).toBe(false);
    expect((await call({ method: 'DELETE', url: `/admin/users/${carol.userId}`, bearer: admin.bearer })).statusCode).toBe(404);

    const again = await onboard(admin, 'carol');
    expect(again.userId).not.toBe(carol.userId);
    await expect(login('carol@example.test', PASSWORD)).resolves.toMatchObject({ userId: again.userId });
  });
});
