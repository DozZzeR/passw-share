import { expect, it } from 'vitest';
import { setup } from './helpers.js';

/**
 * A member manager only proposes people: every new member is added by a project admin, directly or
 * by approving the request. Server admins have no say in it.
 */
it('makes member managers request every new member, and lets only project admins resolve requests', async () => {
  const { call, root, onboard, createSecret, app } = await setup({ newUsersCanCreateProjects: true });
  try {
    const admin = await root();
    const owner = await onboard(admin, 'olga');
    const manager = await onboard(admin, 'maks');
    const dev = await onboard(admin, 'dina');
    const viewer = await onboard(admin, 'vera');
    const project = (await call({ method: 'POST', url: '/projects', bearer: owner.bearer, payload: { name: 'Infra' } }))
      .json<{ id: string }>().id;
    const secret = await createSecret(owner, project, 'db-password-77');
    const members = `/projects/${project}/members`;
    const requests = `/projects/${project}/role-requests`;
    expect((await call({ method: 'POST', url: members, bearer: owner.bearer,
      payload: { userId: manager.userId, role: 'member_manager' } })).statusCode).toBe(201);
    // dev carries read on the whole project; qa only a secret grant; viewer nothing.
    for (const [role, targetType, targetId] of [['dev', 'project', project], ['qa', 'secret', secret.id]] as const) {
      expect((await call({ method: 'POST', url: '/grants', bearer: owner.bearer, payload: {
        targetType, targetId, ...(targetType === 'secret' ? { projectId: project } : {}),
        principalType: 'project_role', principalId: `${project}:${role}`, level: 'read',
      } })).statusCode).toBe(201);
    }

    // No direct adds, whether or not the role carries grants.
    expect((await call({ method: 'POST', url: members, bearer: manager.bearer,
      payload: { userId: viewer.userId, role: 'viewer' } })).statusCode).toBe(403);
    expect((await call({ method: 'POST', url: members, bearer: owner.bearer,
      payload: { userId: viewer.userId, role: 'viewer' } })).statusCode).toBe(201);
    expect((await call({ method: 'POST', url: members, bearer: manager.bearer,
      payload: { userId: dev.userId, role: 'dev' } })).statusCode).toBe(403);
    expect((await call({ method: 'POST', url: members, bearer: manager.bearer,
      payload: { userId: dev.userId, role: 'qa' } })).statusCode).toBe(403);

    const policy = await call({ method: 'GET', url: requests, bearer: manager.bearer });
    expect(policy.json()).toMatchObject({ canApprove: false, requests: [] });
    expect((await call({ method: 'GET', url: requests, bearer: dev.bearer })).statusCode).toBe(403);
    expect((await call({ method: 'GET', url: requests, bearer: admin.bearer })).statusCode).toBe(403);

    // The project admin sees who let a person onto the server before adding them; nobody else may ask.
    const check = (bearer: string, payload: object) => call({ method: 'POST', url: `${members}/check`, bearer, payload });
    const seen = await check(owner.bearer, { email: 'dina@example.test' });
    expect(seen.json()).toEqual({ userId: dev.userId, name: 'dina', email: 'dina@example.test', invitedByName: 'Root', invitedAt: expect.any(String) });
    for (const { bearer } of [manager, viewer, admin]) expect((await check(bearer, { userId: dev.userId })).statusCode).toBe(403);
    expect((await check(owner.bearer, { email: 'nobody@example.test' })).statusCode).toBe(400);
    expect((await check(owner.bearer, { userId: viewer.userId })).statusCode).toBe(409);

    // A request by someone who could add directly, for a privileged role, or by a non-manager is refused.
    expect((await call({ method: 'POST', url: requests, bearer: owner.bearer,
      payload: { userId: dev.userId, role: 'viewer' } })).statusCode).toBe(400);
    expect((await call({ method: 'POST', url: requests, bearer: manager.bearer,
      payload: { userId: dev.userId, role: 'project_admin' } })).statusCode).toBe(403);
    expect((await call({ method: 'POST', url: requests, bearer: viewer.bearer,
      payload: { userId: dev.userId, role: 'dev' } })).statusCode).toBe(403);
    expect((await call({ method: 'POST', url: requests, bearer: manager.bearer,
      payload: { userId: viewer.userId, role: 'dev' } })).statusCode).toBe(409);

    const created = await call({ method: 'POST', url: requests, bearer: manager.bearer,
      payload: { email: 'dina@example.test', role: 'dev' } });
    expect(created.statusCode).toBe(201);
    const requestId = created.json<{ id: string }>().id;
    expect((await call({ method: 'POST', url: requests, bearer: manager.bearer,
      payload: { userId: dev.userId, role: 'qa' } })).statusCode).toBe(409);
    // Nothing is granted until it is approved.
    expect((await call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: dev.bearer })).statusCode).toBe(403);

    const listed = await call({ method: 'GET', url: requests, bearer: owner.bearer });
    expect(listed.json()).toMatchObject({
      canApprove: true,
      requests: [{ id: requestId, userId: dev.userId, role: 'dev', name: 'dina', email: 'dina@example.test', requestedByName: 'maks' }],
    });

    // Only a project admin approves: not the requester, not a super admin.
    expect((await call({ method: 'POST', url: `${requests}/${requestId}/approve`, bearer: manager.bearer })).statusCode).toBe(403);
    expect((await call({ method: 'POST', url: `${requests}/${requestId}/approve`, bearer: admin.bearer })).statusCode).toBe(403);
    expect((await call({ method: 'POST', url: `${requests}/${requestId}/approve`, bearer: owner.bearer })).statusCode).toBe(201);
    expect((await call({ method: 'POST', url: `/secrets/${secret.id}/reveal`, bearer: dev.bearer })).statusCode).toBe(200);
    expect((await call({ method: 'GET', url: requests, bearer: owner.bearer })).json<{ requests: unknown[] }>().requests).toEqual([]);
    expect((await call({ method: 'POST', url: `${requests}/${requestId}/approve`, bearer: owner.bearer })).statusCode).toBe(404);

    // Reject by the owner, withdraw by the requester; a stranger may do neither.
    const another = await onboard(admin, 'anna');
    const second = (await call({ method: 'POST', url: requests, bearer: manager.bearer,
      payload: { userId: another.userId, role: 'qa' } })).json<{ id: string }>().id;
    expect((await call({ method: 'DELETE', url: `${requests}/${second}`, bearer: viewer.bearer })).statusCode).toBe(403);
    expect((await call({ method: 'DELETE', url: `${requests}/${second}`, bearer: manager.bearer })).statusCode).toBe(204);
    const third = (await call({ method: 'POST', url: requests, bearer: manager.bearer,
      payload: { userId: another.userId, role: 'qa' } })).json<{ id: string }>().id;
    expect((await call({ method: 'DELETE', url: `${requests}/${third}`, bearer: owner.bearer })).statusCode).toBe(204);
    expect((await call({ method: 'GET', url: members, bearer: owner.bearer })).json<{ userId: string }[]>()
      .some((m) => m.userId === another.userId)).toBe(false);

    const audit = await call({ method: 'GET', url: '/audit-logs?limit=200', bearer: admin.bearer });
    const actions = audit.json<{ action: string }[]>().map((event) => event.action);
    expect(actions.filter((a) => a === 'project.role_requested')).toHaveLength(3);
    expect(actions).toContain('project.role_request_approved');
    expect(actions.filter((a) => a === 'project.role_request_rejected')).toHaveLength(2);
  } finally {
    await app.close();
  }
}, 30_000);
