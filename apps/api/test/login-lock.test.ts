import { describe, expect, it } from 'vitest';
import { totpCode } from '../src/security/auth-crypto.js';
import { forgetLoginFailures, networkOf } from '../src/services/login-guard.js';
import { PASSWORD, ROOT, setup } from './helpers.js';
import type { Client } from './helpers.js';

const HOUR = 60 * 60 * 1000;
const HOME = '203.0.113.7';
const STRANGER = '198.51.100.9';

/** Limits by address are out of the way, so that only the account lock answers. */
async function world() {
  let time = 1_800_000_000_000;
  const many = { max: 10_000, windowMs: 60_000 };
  const t = await setup({ loginLimit: many, loginIpLimit: many }, () => time);
  const attempt = (email: string, password: string, remoteAddress: string, code?: string) => t.app.inject({
    method: 'POST', url: '/auth/login', remoteAddress, payload: { email, password, ...(code ? { code } : {}) },
  });
  const wrong = async (email: string, from: string, times: number) => {
    const codes = [];
    for (let i = 0; i < times; i += 1) codes.push((await attempt(email, 'wrong', from)).statusCode);
    return codes;
  };
  const audit = async (client: Client) =>
    (await t.call({ method: 'GET', url: '/audit-logs', cookie: client.cookie })).json<{ action: string; targetId: string }[]>();
  const locks = async (client: Client) =>
    (await t.call({ method: 'GET', url: '/me/login-locks', cookie: client.cookie })).json<{ userId: string; lockedAt: string; lockedUntil: string }[]>();
  return { ...t, attempt, wrong, audit, locks, tick: (ms: number) => { time += ms; }, now: () => time };
}

describe('sign-in lock after wrong passwords', () => {
  it('closes sign-in for an hour after five, then for a day after each next five', async () => {
    const t = await world();
    const email = (await t.onboard(await t.root(), 'bob'), 'bob@example.test');
    const refused = async () => {
      const response = await t.attempt(email, PASSWORD, STRANGER);
      return [response.statusCode, Number(response.headers['retry-after'])];
    };

    expect(await t.wrong(email, STRANGER, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(await refused()).toEqual([429, 3600]);
    t.tick(HOUR);
    expect(await t.wrong(email, STRANGER, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(await refused()).toEqual([429, 24 * 3600]);
    t.tick(24 * HOUR);
    expect(await t.wrong(email, STRANGER, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(await refused()).toEqual([429, 24 * 3600]);
    // A quiet day after the lock starts the count again.
    t.tick(48 * HOUR);
    await t.wrong(email, STRANGER, 5);
    expect(await refused()).toEqual([429, 3600]);
  }, 60_000);

  it('a stranger cannot lock the owner out of an address they use, and a sign-in clears the count', async () => {
    const t = await world();
    await t.onboard(await t.root(), 'bob');
    const email = 'bob@example.test';
    expect((await t.attempt(email, PASSWORD, HOME)).statusCode).toBe(200);
    await t.wrong(email, STRANGER, 5);
    expect((await t.attempt(email, PASSWORD, '192.0.2.50')).statusCode).toBe(429);
    expect((await t.attempt(email, PASSWORD, HOME)).statusCode).toBe(200);

    expect(await t.wrong(email, HOME, 4)).toEqual([401, 401, 401, 401]);
    expect((await t.attempt(email, PASSWORD, HOME)).statusCode).toBe(200);
    expect(await t.wrong(email, HOME, 5)).toEqual([401, 401, 401, 401, 401]);
    expect((await t.attempt(email, PASSWORD, HOME)).statusCode).toBe(429);
  }, 60_000);

  it('lets no more than five parallel guesses through, and answers the same for an unknown email', async () => {
    const t = await world();
    for (const email of [ROOT.email, 'nobody@example.test']) {
      const replies = await Promise.all(Array.from({ length: 12 }, () => t.attempt(email, 'wrong', STRANGER)));
      expect(replies.filter((reply) => reply.statusCode === 401)).toHaveLength(5);
      expect(replies.filter((reply) => reply.statusCode === 429)).toHaveLength(7);
    }
  }, 60_000);

  it('tells server admins, the project admin and the person, and nobody else', async () => {
    const t = await world();
    const root = await t.root();
    const [olga, dan, eve] = [await t.onboard(root, 'olga'), await t.onboard(root, 'dan'), await t.onboard(root, 'eve')];
    await t.call({ method: 'PATCH', url: `/admin/users/${olga.userId}/permissions`, cookie: root.cookie, payload: { canCreateProjects: true } });
    const project = (await t.call({ method: 'POST', url: '/projects', cookie: olga.cookie, payload: { name: 'Infra' } })).json<{ id: string }>();
    for (const email of ['dan@example.test', 'eve@example.test']) {
      const added = await t.call({
        method: 'POST', url: `/projects/${project.id}/members`, cookie: olga.cookie, payload: { email, role: 'dev' },
      });
      expect(added.statusCode).toBe(201);
    }

    await t.wrong('dan@example.test', STRANGER, 5);
    const expected = [expect.objectContaining({
      userId: dan.userId, email: 'dan@example.test', lockedUntil: new Date(t.now() + HOUR).toISOString(),
    })];
    expect(await t.locks(root)).toEqual(expected);
    expect(await t.locks(olga)).toEqual(expected);
    expect(await t.locks(dan)).toEqual(expected);
    expect(await t.locks(eve)).toEqual([]);

    // One person's dismissal hides it from nobody else, and a later lock is news again.
    const [{ lockedAt } = { lockedAt: '' }] = await t.locks(olga);
    const seen = await t.call({ method: 'POST', url: '/me/login-locks/seen', cookie: olga.cookie, payload: { lockedAt } });
    expect(seen.statusCode).toBe(204);
    expect(await t.locks(olga)).toEqual([]);
    expect(await t.locks(dan)).toEqual(expected);
    expect((await t.audit(root)).filter((event) => event.action === 'auth.login_locked')).toEqual([
      expect.objectContaining({ targetId: dan.userId }),
    ]);
  }, 60_000);

  it('records a right password without a code, and does not count it as a wrong attempt', async () => {
    const t = await world();
    const root = await t.root();
    const post = (url: string, payload: unknown) => t.call({ method: 'POST', url, cookie: root.cookie, payload });
    const { secret } = (await post('/me/totp/setup', { password: ROOT.password })).json<{ secret: string }>();
    const code = () => totpCode(secret, Math.floor(t.now() / 30_000));
    expect((await post('/me/totp/enable', { code: code() })).statusCode).toBe(200);
    t.tick(30_000);

    for (let i = 0; i < 7; i += 1) {
      expect((await t.attempt(ROOT.email, ROOT.password, STRANGER)).json()).toEqual({ error: 'TOTP_REQUIRED' });
    }
    expect((await t.audit(root)).filter((event) => event.action === 'auth.password_accepted')).toHaveLength(7);
    expect((await t.attempt(ROOT.email, ROOT.password, STRANGER, code())).statusCode).toBe(200);
  }, 60_000);

  it("the operator's password reset opens sign-in again", async () => {
    const t = await world();
    await t.wrong(ROOT.email, STRANGER, 5);
    expect((await t.attempt(ROOT.email, ROOT.password, STRANGER)).statusCode).toBe(429);
    await forgetLoginFailures(t.loginGuard, ROOT.email);
    expect((await t.attempt(ROOT.email, ROOT.password, STRANGER)).statusCode).toBe(200);
  }, 60_000);

  it('treats one IPv6 network as one address', () => {
    expect(networkOf('2001:db8:1:2:aaaa::1')).toBe(networkOf('2001:0db8:0001:0002:bbbb:cccc:dddd:eeee'));
    expect(networkOf('2001:db8:1:3::1')).not.toBe(networkOf('2001:db8:1:2::1'));
    expect(networkOf('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(networkOf('::ffff:203.0.113.7')).toBe('203.0.113.7');
  });
});

describe('invitations', () => {
  const register = (t: Awaited<ReturnType<typeof setup>>, inviteToken: string) =>
    t.call({ method: 'POST', url: '/auth/register', payload: { inviteToken, name: 'New', password: PASSWORD } });

  it('are listed for server admins and can be revoked', async () => {
    const t = await setup();
    const root = await t.root();
    const bob = await t.onboard(root, 'bob');
    const token = await t.invite(root, 'new@example.test');
    expect((await t.call({ method: 'GET', url: '/auth/invitations', cookie: bob.cookie })).statusCode).toBe(403);
    const response = await t.call({ method: 'GET', url: '/auth/invitations', cookie: root.cookie });
    const [invitation] = response.json<{ id: string; email: string; invitedByName: string }[]>();
    expect(invitation).toMatchObject({ email: 'new@example.test', invitedByName: 'Root' });
    expect(response.body).not.toContain(token);

    const revoke = (cookie: string) => t.call({ method: 'DELETE', url: `/auth/invitations/${invitation!.id}`, cookie });
    expect((await revoke(bob.cookie)).statusCode).toBe(403);
    expect((await revoke(root.cookie)).statusCode).toBe(204);
    expect((await revoke(root.cookie)).statusCode).toBe(404);
    expect((await register(t, token)).statusCode).toBe(400);
  }, 30_000);

  it.each(['disabled', 'demoted', 'deleted'] as const)('stop working once their author is %s', async (how) => {
    const t = await setup();
    const root = await t.root();
    const ada = await t.onboard(root, 'ada');
    const role = (systemRole: string) => t.call({
      method: 'PATCH', url: `/admin/users/${ada.userId}/role`, cookie: root.cookie, payload: { systemRole },
    });
    const status = (value: string) => t.call({
      method: 'PATCH', url: `/admin/users/${ada.userId}/status`, cookie: root.cookie, payload: { status: value },
    });
    expect((await role('admin')).statusCode).toBe(200);
    const token = await t.invite(ada, 'new@example.test');
    const kept = await t.invite(root, 'kept@example.test');

    if (how === 'disabled') {
      expect((await status('disabled')).statusCode).toBe(200);
      expect((await status('active')).statusCode).toBe(200);
    } else if (how === 'demoted') {
      expect((await role('user')).statusCode).toBe(200);
      expect((await role('admin')).statusCode).toBe(200);
    } else {
      expect((await t.call({ method: 'DELETE', url: `/admin/users/${ada.userId}`, cookie: root.cookie })).statusCode).toBe(204);
    }
    expect((await register(t, token)).statusCode).toBe(400);
    expect((await register(t, kept)).statusCode).toBe(201);
  }, 30_000);
});
