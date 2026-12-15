import { describe, expect, it } from 'vitest';
import { FOREIGN, PASSWORD, ROOT, cookieFrom, setup } from './helpers.js';

describe('auth lifecycle', () => {
  it('runs invite → register → login → refresh → logout and never leaks credentials', async () => {
    const { call, root, invite, login } = await setup();
    const admin = await root();

    const webLogin = await call({ method: 'POST', url: '/auth/login', payload: { email: ROOT.email, password: ROOT.password } });
    expect(webLogin.statusCode).toBe(200);
    expect(webLogin.headers['set-cookie']).toMatch(/HttpOnly/);
    expect(webLogin.headers['set-cookie']).toMatch(/SameSite=Lax/);
    expect(webLogin.headers['set-cookie']).toMatch(/Path=\//);
    expect(webLogin.json()).not.toHaveProperty('accessToken');

    const me = await call({ method: 'GET', url: '/me', cookie: cookieFrom(webLogin) });
    expect(me.statusCode).toBe(200);
    expect(me.headers['cache-control']).toBe('no-store');
    expect(me.json()).toMatchObject({
      id: ROOT.id, email: ROOT.email, name: 'Root', systemRole: 'super_admin', status: 'active',
      canCreateProjects: true,
    });

    const inviteToken = await invite(admin, 'Dana@Example.test');
    const escalate = await call({
      method: 'POST', url: '/auth/register',
      payload: { inviteToken, name: 'Dana', password: PASSWORD, systemRole: 'super_admin' },
    });
    expect(escalate.statusCode).toBe(400);
    expect(escalate.body).not.toContain(PASSWORD);
    expect(escalate.body).not.toContain(inviteToken);

    const registered = await call({ method: 'POST', url: '/auth/register', payload: { inviteToken, name: 'Dana', password: PASSWORD } });
    expect(registered.statusCode).toBe(201);
    const replay = await call({ method: 'POST', url: '/auth/register', payload: { inviteToken, name: 'Eve', password: PASSWORD } });
    expect(replay.statusCode).toBe(400);

    const wrong = await call({ method: 'POST', url: '/auth/login', payload: { email: 'dana@example.test', password: 'nope' } });
    expect(wrong.statusCode).toBe(401);

    const dana = await login('dana@example.test', PASSWORD);
    const profile = await call({ method: 'GET', url: '/me', bearer: dana.bearer });
    expect(profile.json()).toMatchObject({ email: 'dana@example.test', systemRole: 'user' });
    expect(profile.body).not.toContain('passwordHash');

    const rotated = await call({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: dana.refreshToken } });
    expect(rotated.statusCode).toBe(200);
    const next = rotated.json<{ accessToken: string; refreshToken: string }>();
    expect(next.refreshToken).not.toBe(dana.refreshToken);
    expect((await call({ method: 'GET', url: '/me', bearer: dana.bearer })).statusCode).toBe(401);
    expect((await call({ method: 'GET', url: '/me', bearer: next.accessToken })).statusCode).toBe(200);

    // Replaying a retired refresh token revokes the whole session.
    const reuse = await call({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: dana.refreshToken } });
    expect(reuse.statusCode).toBe(401);
    expect((await call({ method: 'GET', url: '/me', bearer: next.accessToken })).statusCode).toBe(401);
    expect((await call({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: next.refreshToken } })).statusCode).toBe(401);

    const again = await login('dana@example.test', PASSWORD);
    const logout = await call({ method: 'POST', url: '/auth/logout', cookie: again.cookie });
    expect(logout.statusCode).toBe(204);
    expect(logout.headers['set-cookie']).toMatch(/Max-Age=0/);
    expect((await call({ method: 'GET', url: '/me', cookie: again.cookie })).statusCode).toBe(401);
    // The extension session is a separate session and is logged out on its own.
    expect((await call({ method: 'GET', url: '/me', bearer: again.bearer })).statusCode).toBe(200);
    expect((await call({ method: 'POST', url: '/auth/logout', bearer: again.bearer })).statusCode).toBe(204);
    expect((await call({ method: 'GET', url: '/me', bearer: again.bearer })).statusCode).toBe(401);

    const audit = await call({ method: 'GET', url: '/audit-logs', bearer: admin.bearer });
    const actions = audit.json<{ action: string }[]>().map(({ action }) => action);
    expect(actions).toEqual(expect.arrayContaining([
      'user.invited', 'user.registered', 'auth.login', 'auth.login_failed', 'auth.refresh_replayed', 'auth.logout',
    ]));
    for (const secret of [PASSWORD, ROOT.password, inviteToken, dana.refreshToken]) expect(audit.body).not.toContain(secret);
  }, 30_000);

  it('disabling a user kills cookie, bearer and refresh credentials immediately', async () => {
    const { call, root, onboard, login } = await setup();
    const admin = await root();
    const user = await onboard(admin, 'frank');

    const forbidden = await call({ method: 'PATCH', url: `/admin/users/${admin.userId}/status`, bearer: user.bearer, payload: { status: 'disabled' } });
    expect(forbidden.statusCode).toBe(403);
    const self = await call({ method: 'PATCH', url: `/admin/users/${admin.userId}/status`, bearer: admin.bearer, payload: { status: 'disabled' } });
    expect(self.statusCode).toBe(403);

    const disabled = await call({ method: 'PATCH', url: `/admin/users/${user.userId}/status`, cookie: admin.cookie, payload: { status: 'disabled' } });
    expect(disabled.statusCode).toBe(200);
    expect(disabled.json()).toMatchObject({ status: 'disabled' });
    expect(disabled.body).not.toContain('passwordHash');

    expect((await call({ method: 'GET', url: '/me', cookie: user.cookie })).statusCode).toBe(401);
    expect((await call({ method: 'GET', url: '/secrets', bearer: user.bearer })).statusCode).toBe(401);
    expect((await call({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: user.refreshToken } })).statusCode).toBe(401);
    const blocked = await call({ method: 'POST', url: '/auth/login', payload: { email: 'frank@example.test', password: PASSWORD } });
    expect(blocked.statusCode).toBe(401);

    await call({ method: 'PATCH', url: `/admin/users/${user.userId}/status`, bearer: admin.bearer, payload: { status: 'active' } });
    expect((await login('frank@example.test', PASSWORD)).bearer).toBeTruthy();
  }, 30_000);

  it('restricts invitations to admins and rejects malformed or unknown credentials', async () => {
    const { call, root, onboard } = await setup();
    const admin = await root();
    const user = await onboard(admin, 'gina');
    expect((await call({ method: 'POST', url: '/auth/invitations', bearer: user.bearer, payload: { email: 'x@example.test' } })).statusCode).toBe(403);
    expect((await call({ method: 'POST', url: '/auth/invitations', bearer: admin.bearer, payload: { email: 'gina@example.test' } })).statusCode).toBe(409);
    // Agent service-account domain is reserved: such accounts bypass project membership in core.
    expect((await call({ method: 'POST', url: '/auth/invitations', bearer: admin.bearer, payload: { email: 'human@agents.passwshare.local' } })).statusCode).toBe(400);
    expect((await call({ method: 'POST', url: '/auth/invitations', payload: { email: 'x@example.test' } })).statusCode).toBe(401);
    expect((await call({ method: 'GET', url: '/me', bearer: 'not-a-real-token-value' })).statusCode).toBe(401);
    // A broken Authorization header never falls back to a valid cookie.
    const mixed = await call({ method: 'GET', url: '/me', cookie: user.cookie, bearer: 'x', origin: FOREIGN });
    expect(mixed.statusCode).toBe(401);
    expect((await call({ method: 'GET', url: '/nope' })).statusCode).toBe(404);
  }, 30_000);
});
