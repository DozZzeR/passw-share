import { createVaultCrypto, InMemoryVaultStore, KeyRing, VaultService } from '@passw-share/core';
import { describe, expect, it } from 'vitest';
import { resetPassword, parseResetArgs } from '../src/cli/reset-password.js';
import { hashPassword, verifyPassword } from '../src/security/auth-crypto.js';
import { cookieFrom, PASSWORD, ROOT, setup } from './helpers.js';

const NEXT = 'another-long-password';
const change = (currentPassword: string, newPassword: string) => ({ currentPassword, newPassword });

describe('password change', () => {
  it('replaces the password, ends other sessions and keeps the calling web tab signed in', async () => {
    const t = await setup();
    const tab = await t.login(ROOT.email, ROOT.password);
    const other = await t.login(ROOT.email, ROOT.password);
    const code = (await t.call({ method: 'POST', url: '/auth/connect-codes', cookie: tab.cookie, payload: { password: ROOT.password } })).json<{ code: string }>().code;

    const response = await t.call({
      method: 'POST', url: '/me/password', cookie: tab.cookie, payload: change(ROOT.password, NEXT),
    });
    expect(response.statusCode).toBe(204);

    const fresh = cookieFrom(response);
    expect((await t.call({ method: 'GET', url: '/me', cookie: fresh })).statusCode).toBe(200);
    for (const dead of [{ cookie: tab.cookie }, { cookie: other.cookie }, { bearer: other.bearer }]) {
      expect((await t.call({ method: 'GET', url: '/me', ...dead })).statusCode).toBe(401);
    }
    const refresh = await t.call({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: other.refreshToken } });
    expect(refresh.statusCode).toBe(401);
    const exchange = await t.call({ method: 'POST', url: '/auth/connect-codes/exchange', payload: { code } });
    expect(exchange.statusCode).toBe(401);

    const old = await t.call({ method: 'POST', url: '/auth/login', payload: { email: ROOT.email, password: ROOT.password } });
    expect(old.statusCode).toBe(401);
    await t.login(ROOT.email, NEXT);
  });

  it('refuses a wrong current password, a short or unchanged new one, and anonymous callers', async () => {
    const t = await setup();
    const me = await t.login(ROOT.email, ROOT.password);
    const attempt = (payload: unknown, cookie: string | undefined = me.cookie) =>
      t.call({ method: 'POST', url: '/me/password', cookie, payload });

    expect((await attempt(change(PASSWORD, NEXT))).statusCode).toBe(403);
    expect((await attempt(change(ROOT.password, 'short'))).statusCode).toBe(400);
    expect((await attempt(change(ROOT.password, ROOT.password))).statusCode).toBe(400);
    expect((await t.call({ method: 'POST', url: '/me/password', payload: change(ROOT.password, NEXT) })).statusCode).toBe(401);
    expect((await t.call({ method: 'GET', url: '/me', cookie: me.cookie })).statusCode).toBe(200);
  });

  it('limits guessing of the current password', async () => {
    const t = await setup();
    const me = await t.login(ROOT.email, ROOT.password);
    const attempt = () => t.call({ method: 'POST', url: '/me/password', cookie: me.cookie, payload: change(PASSWORD, NEXT) });
    for (let i = 0; i < 10; i += 1) expect((await attempt()).statusCode).toBe(403);
    expect((await attempt()).statusCode).toBe(429);
  });
});

describe('reset-password command', () => {
  const user = async () => ({
    id: 'u', email: 'a@example.test', name: 'A', passwordHash: await hashPassword(PASSWORD),
    systemRole: 'super_admin' as const, status: 'active' as const, revocationEpoch: 0,
  });

  it('sets a new password and advances the revocation epoch', async () => {
    const vault = new VaultService(new InMemoryVaultStore({ users: [await user()] }),
      createVaultCrypto(new KeyRing({ 1: Buffer.alloc(32, 7) }, 1)));
    await resetPassword(vault, 'A@example.test', NEXT);
    const updated = await vault.getUser('u');
    expect(updated?.revocationEpoch).toBe(1);
    expect(await verifyPassword(NEXT, updated!.passwordHash)).toBe(true);
    await expect(resetPassword(vault, 'nobody@example.test', NEXT)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(resetPassword(vault, 'a@example.test', 'short')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('never takes the password from the command line', () => {
    expect(parseResetArgs(['--email', 'a@example.test'])).toEqual({ email: 'a@example.test' });
    expect(() => parseResetArgs(['--email', 'a@example.test', 'secret-password'])).toThrow(/Usage/);
  });
});
