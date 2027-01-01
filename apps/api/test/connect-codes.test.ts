import { InMemoryVaultStore, KeyRing, createVaultCrypto } from '@passw-share/core';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { hashPassword, totpCode } from '../src/security/auth-crypto.js';
import { FOREIGN, ORIGIN, PASSWORD, ROOT, cookieFrom, setup, statuses } from './helpers.js';

describe('Client connect codes (one-time 60s handoff)', () => {
  it('issues a 60s code with no-store, exchanges once without Set-Cookie, and rejects replay', async () => {
    const t = await setup({ loginLimit: { max: 50, windowMs: 60_000 } });
    const root = await t.login(ROOT.email, ROOT.password);
    const alice = await t.onboard(root, 'alice');

    // Foreign Origin on cookie-authed issuance is rejected by CSRF.
    const csrfBlocked = await t.call({
      method: 'POST', url: '/auth/connect-codes', cookie: alice.cookie, origin: FOREIGN,
    });
    expect(csrfBlocked.statusCode).toBe(403);

    const issued = await t.call({ method: 'POST', url: '/auth/connect-codes', cookie: alice.cookie, payload: { password: PASSWORD } });
    expect(issued.statusCode).toBe(201);
    expect(issued.headers['cache-control']).toBe('no-store');
    expect(issued.headers['set-cookie']).toBeUndefined();
    const { code, expiresAt } = issued.json<{ code: string; expiresAt: string }>();
    expect(code.length).toBeGreaterThanOrEqual(32);
    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());

    // 8 parallel exchanges: strictly one 200, seven 401.
    const replies = await Promise.all(
      Array.from({ length: 8 }, () => t.call({
        method: 'POST', url: '/auth/connect-codes/exchange', payload: { code },
      })),
    );
    expect(statuses(replies)).toEqual([200, 401, 401, 401, 401, 401, 401, 401]);

    const winner = replies.find((r) => r.statusCode === 200)!;
    expect(winner.headers['cache-control']).toBe('no-store');
    expect(winner.headers['set-cookie']).toBeUndefined();
    const body = winner.json<{ user: { id: string; email: string }; accessToken: string; refreshToken: string }>();
    expect(body.user.id).toBe(alice.userId);

    // Returned Bearer token works on /me and refresh token rotates cleanly.
    const me = await t.call({ method: 'GET', url: '/me', bearer: body.accessToken });
    expect(me.statusCode).toBe(200);
    const refreshed = await t.call({
      method: 'POST', url: '/auth/refresh', payload: { refreshToken: body.refreshToken },
    });
    expect(refreshed.statusCode).toBe(200);

    // Audit log recorded login/failed attempts without leaking the raw code.
    const audit = await t.call({ method: 'GET', url: '/audit-logs', cookie: root.cookie });
    const rawAudit = audit.body;
    expect(rawAudit).toContain('auth.login');
    expect(rawAudit).toContain('auth.login_failed');
    expect(rawAudit).not.toContain(code);
  }, 15_000);

  it('rejects codes at exact TTL boundary (expiresAt === now) and after disable -> enable', async () => {
    let clock = 1_700_000_000_000;
    const store = new InMemoryVaultStore({
      users: [{
        id: ROOT.id, email: ROOT.email, name: 'Root', passwordHash: await hashPassword(ROOT.password),
        systemRole: 'super_admin', status: 'active',
      }],
    });
    const crypto = createVaultCrypto(new KeyRing({ 1: Buffer.alloc(32, 7) }, 1));
    const app = buildApp({
      store, crypto, now: () => clock,
      config: { allowedOrigins: [ORIGIN], secureCookies: false, connectCodeTtlMs: 60_000 },
    });

    const rootLogin = await app.inject({
      method: 'POST', url: '/auth/login',
      payload: { email: ROOT.email, password: ROOT.password, clientType: 'web' },
    });
    const rootCookie = cookieFrom(rootLogin);
    const invite = (await app.inject({
      method: 'POST', url: '/auth/invitations',
      headers: { cookie: rootCookie, origin: ORIGIN },
      payload: { email: 'bob@example.test' },
    })).json<{ inviteToken: string }>().inviteToken;
    const bobId = (await app.inject({
      method: 'POST', url: '/auth/register',
      payload: { inviteToken: invite, name: 'Bob', password: PASSWORD },
    })).json<{ userId: string }>().userId;
    const bobLogin = await app.inject({
      method: 'POST', url: '/auth/login',
      payload: { email: 'bob@example.test', password: PASSWORD, clientType: 'web' },
    });
    const bobCookie = cookieFrom(bobLogin);

    // 1. Exact boundary: expiresAt === now must fail.
    const c1 = (await app.inject({
      method: 'POST', url: '/auth/connect-codes',
      headers: { cookie: bobCookie, origin: ORIGIN }, payload: { password: PASSWORD },
    })).json<{ code: string }>().code;
    clock += 60_000;
    const expired = await app.inject({
      method: 'POST', url: '/auth/connect-codes/exchange', payload: { code: c1 },
    });
    expect(expired.statusCode).toBe(401);

    // 2. Disable -> enable must not resurrect a previously issued connect code.
    const c2 = (await app.inject({
      method: 'POST', url: '/auth/connect-codes',
      headers: { cookie: bobCookie, origin: ORIGIN }, payload: { password: PASSWORD },
    })).json<{ code: string }>().code;
    await app.inject({
      method: 'PATCH', url: `/admin/users/${bobId}/status`,
      headers: { cookie: rootCookie, origin: ORIGIN },
      payload: { status: 'disabled' },
    });
    await app.inject({
      method: 'PATCH', url: `/admin/users/${bobId}/status`,
      headers: { cookie: rootCookie, origin: ORIGIN },
      payload: { status: 'active' },
    });
    const afterReenable = await app.inject({
      method: 'POST', url: '/auth/connect-codes/exchange', payload: { code: c2 },
    });
    expect(afterReenable.statusCode).toBe(401);
  }, 15_000);

  it('needs the password and, when it is on, a two-factor code: a stolen session is not enough', async () => {
    let time = 1_800_000_000_000;
    const t = await setup({}, () => time);
    const me = await t.root();
    const post = (url: string, payload?: unknown) => t.call({ method: 'POST', url, cookie: me.cookie, payload });
    expect((await post('/auth/connect-codes')).statusCode).toBe(400);
    expect((await post('/auth/connect-codes', { password: 'wrong' })).json()).toEqual({ error: 'FORBIDDEN' });

    const { secret } = (await post('/me/totp/setup', { password: ROOT.password })).json<{ secret: string }>();
    const code = () => totpCode(secret, Math.floor(time / 30_000));
    expect((await post('/me/totp/enable', { code: code() })).statusCode).toBe(200);
    time += 30_000;
    expect((await post('/auth/connect-codes', { password: ROOT.password })).json()).toEqual({ error: 'TOTP_REQUIRED' });
    expect((await post('/auth/connect-codes', { password: ROOT.password, code: code() })).statusCode).toBe(201);
  }, 15_000);

  it('rate-limits connect code guessing with 429 and Retry-After', async () => {
    const t = await setup({ loginLimit: { max: 3, windowMs: 60_000 } });
    for (let i = 0; i < 3; i += 1) {
      const res = await t.call({
        method: 'POST', url: '/auth/connect-codes/exchange', payload: { code: `guess-${i}-${'x'.repeat(24)}` },
      });
      expect(res.statusCode).toBe(401);
    }
    const blocked = await t.call({
      method: 'POST', url: '/auth/connect-codes/exchange', payload: { code: `guess-final-${'x'.repeat(20)}` },
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
  });
});
