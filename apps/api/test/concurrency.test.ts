import { describe, expect, it } from 'vitest';
import { PASSWORD, setup, statuses } from './helpers.js';

describe('parallel HTTP races', () => {
  it('8 concurrent PATCHes with the same expectedVersion: exactly one 200, seven 409', async () => {
    const { call, root, onboard, personalProject, createSecret } = await setup();
    const user = await onboard(await root(), 'pat');
    const secret = await createSecret(user, await personalProject(user));

    const responses = await Promise.all(Array.from({ length: 8 }, (_, index) => call({
      method: 'PATCH', url: `/secrets/${secret.id}`, bearer: user.bearer,
      payload: { expectedVersion: secret.version, title: `Edit ${index}`, payload: { password: `v${index}` } },
    })));
    expect(statuses(responses)).toEqual([200, ...Array<number>(7).fill(409)]);
    const [listed] = (await call({ method: 'GET', url: '/secrets', bearer: user.bearer })).json<{ version: number }[]>();
    expect(listed?.version).toBe(2);
  }, 30_000);

  it('concurrent refreshes with one token: at most one 200', async () => {
    const { call, root, onboard } = await setup();
    const user = await onboard(await root(), 'ray');
    const responses = await Promise.all(Array.from({ length: 6 }, () =>
      call({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: user.refreshToken } })));
    const codes = statuses(responses);
    expect(codes.filter((code) => code === 200).length).toBeLessThanOrEqual(1);
    expect(codes.every((code) => code === 200 || code === 401)).toBe(true);
  }, 30_000);

  it('concurrent registrations with one invite: exactly one 201', async () => {
    const { call, root, invite } = await setup();
    const inviteToken = await invite(await root(), 'race@example.test');
    const responses = await Promise.all(Array.from({ length: 6 }, (_, index) => call({
      method: 'POST', url: '/auth/register', payload: { inviteToken, name: `Racer ${index}`, password: PASSWORD },
    })));
    const codes = statuses(responses);
    expect(codes.filter((code) => code === 201)).toHaveLength(1);
    expect(codes.filter((code) => code !== 201).every((code) => code === 400)).toBe(true);
  }, 30_000);

  it('blocks direct grants on personal vaults under project-only sharing', async () => {
    const { call, root, onboard, personalProject, createSecret } = await setup();
    const admin = await root();
    const owner = await onboard(admin, 'oleg');
    const reader = await onboard(admin, 'raya');
    const secret = await createSecret(owner, await personalProject(owner));
    expect((await call({
      method: 'POST', url: '/grants', bearer: owner.bearer,
      payload: { targetType: 'secret', targetId: secret.id, principalType: 'user', principalId: reader.userId, level: 'read' },
    })).statusCode).toBe(403);
  }, 30_000);

  it('revoking a grant while reveals are in flight never leaves access behind', async () => {
    const { call, root, onboard, createSecret } = await setup();
    const admin = await root();
    const owner = await onboard(admin, 'olga');
    const reader = await onboard(admin, 'rita');
    await call({ method: 'PATCH', url: `/admin/users/${owner.userId}/permissions`, bearer: admin.bearer, payload: { canCreateProjects: true } });
    const proj = (await call({ method: 'POST', url: '/projects', bearer: owner.bearer, payload: { name: 'Race' } })).json<{ id: string }>();
    await call({ method: 'POST', url: `/projects/${proj.id}/members`, bearer: owner.bearer, payload: { userId: reader.userId, role: 'viewer' } });
    const secret = await createSecret(owner, proj.id);
    const grant = await call({
      method: 'POST', url: '/grants', bearer: owner.bearer,
      payload: { targetType: 'secret', targetId: secret.id, projectId: proj.id, principalType: 'user', principalId: reader.userId, level: 'read' },
    });
    const grantId = grant.json<{ id: string }>().id;

    const reveal = () => call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: reader.bearer });
    const [revoked, ...reveals] = await Promise.all([
      call({ method: 'DELETE', url: `/grants/${grantId}`, bearer: owner.bearer }),
      ...Array.from({ length: 6 }, reveal),
    ]);
    expect(revoked?.statusCode).toBe(200);
    expect(revoked?.json()).toEqual({ revoked: true });
    expect(reveals.every(({ statusCode }) => statusCode === 200 || statusCode === 403)).toBe(true);
    expect((await reveal()).statusCode).toBe(403);

    const audit = (await call({ method: 'GET', url: '/audit-logs', bearer: admin.bearer }))
      .json<{ action: string; actorId: string }[]>();
    const revealedByReader = audit.filter(({ action, actorId }) => action === 'secret.revealed' && actorId === reader.userId);
    expect(revealedByReader).toHaveLength(reveals.filter(({ statusCode }) => statusCode === 200).length);
    const repeat = await call({ method: 'DELETE', url: `/grants/${grantId}`, bearer: owner.bearer });
    expect(repeat.json()).toEqual({ revoked: false });
  }, 30_000);
});
