import { createVaultCrypto, KeyRing, VaultService } from '@passw-share/core';
import { describe, expect, it } from 'vitest';
import { disableTotp, parseDisableArgs } from '../src/cli/disable-totp.js';
import { rewrapTotpSecrets } from '../src/cli/rewrap-all-deks.js';
import { defaultConfig } from '../src/config.js';
import { base32Encode, matchTotpStep, totpCode } from '../src/security/auth-crypto.js';
import { RateLimiter } from '../src/services/rate-limiter.js';
import { totpEnvelopeId, TotpService } from '../src/services/totp-service.js';
import { ROOT, setup } from './helpers.js';

const NEXT = 'another-long-password';
const login = (code?: string) => ({
  method: 'POST' as const, url: '/auth/login',
  payload: { email: ROOT.email, password: ROOT.password, ...(code === undefined ? {} : { code }) },
});

/** A signed-in root with two-factor on and a clock the test moves one code at a time. */
async function enrolled() {
  let time = 1_800_000_000_000;
  const t = await setup({ loginLimit: { max: 100, windowMs: 60_000 } }, () => time);
  const me = await t.root();
  const post = (url: string, payload: unknown) => t.call({ method: 'POST', url, cookie: me.cookie, payload });
  const { secret, otpauthUri } = (await post('/me/totp/setup', { password: ROOT.password }))
    .json<{ secret: string; otpauthUri: string }>();
  const code = () => totpCode(secret, Math.floor(time / 30_000));
  const tick = (ms = 30_000) => { time += ms; };
  const enable = await post('/me/totp/enable', { code: code() });
  expect(enable.statusCode).toBe(200);
  const { recoveryCodes } = enable.json<{ recoveryCodes: string[] }>();
  return { ...t, me, post, secret, otpauthUri, code, tick, recoveryCodes, now: () => time };
}

describe('TOTP codes', () => {
  // RFC 6238 appendix B, SHA-1, truncated to the last six digits.
  const secret = base32Encode(Buffer.from('12345678901234567890'));

  it.each([
    [59, '287082'], [1111111109, '081804'], [1111111111, '050471'],
    [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130'],
  ])('matches the RFC vector at %i', (seconds, expected) => {
    expect(totpCode(secret, Math.floor(seconds / 30))).toBe(expected);
  });

  it('allows one step of clock drift and no more', () => {
    const at = (offset: number) => matchTotpStep(secret, totpCode(secret, 100 + offset), 100 * 30_000);
    expect([at(-2), at(-1), at(0), at(1), at(2)]).toEqual([null, 99, 100, 101, null]);
  });
});

describe('two-factor authentication', () => {
  it('asks for a code only after the right password and never takes it twice', async () => {
    const t = await enrolled();
    expect(t.otpauthUri).toContain(`secret=${t.secret}`);
    expect(t.recoveryCodes).toHaveLength(10);
    t.tick();

    const wrongPassword = await t.call({ method: 'POST', url: '/auth/login', payload: { email: ROOT.email, password: 'nope' } });
    expect(wrongPassword.statusCode).toBe(401);
    const missing = await t.call(login());
    expect([missing.statusCode, missing.json()]).toEqual([403, { error: 'TOTP_REQUIRED' }]);
    expect(missing.headers['set-cookie']).toBeUndefined();

    const code = t.code();
    expect((await t.call(login(code))).statusCode).toBe(200);
    const replay = await t.call(login(code));
    expect([replay.statusCode, replay.json()]).toEqual([403, { error: 'TOTP_INVALID' }]);
  });

  it('accepts each recovery code once', async () => {
    const t = await enrolled();
    const [first = ''] = t.recoveryCodes;
    expect((await t.call(login(first.toUpperCase().replace(/-/g, ' ')))).statusCode).toBe(200);
    expect((await t.call(login(first))).statusCode).toBe(403);
    const status = await t.call({ method: 'GET', url: '/me/totp', cookie: t.me.cookie });
    expect(status.json()).toEqual({ enabled: true, recoveryCodesLeft: 9 });
  });

  it('stops guessing after five attempts in five minutes', async () => {
    const t = await enrolled();
    t.tick(5 * 60_000);
    for (let i = 0; i < 5; i += 1) expect((await t.call(login('aaaa-aaaa'))).statusCode).toBe(403);
    expect((await t.call(login(t.code()))).statusCode).toBe(429);
    t.tick(5 * 60_000);
    expect((await t.call(login(t.code()))).statusCode).toBe(200);
  });

  it('is required to change the password', async () => {
    const t = await enrolled();
    t.tick();
    const change = { currentPassword: ROOT.password, newPassword: NEXT };
    expect((await t.post('/me/password', change)).json()).toEqual({ error: 'TOTP_REQUIRED' });
    expect((await t.post('/me/password', { ...change, code: t.code() })).statusCode).toBe(204);
  });

  it('is turned off only with both the password and a code', async () => {
    const t = await enrolled();
    t.tick();
    expect((await t.post('/me/totp/setup', { password: ROOT.password })).statusCode).toBe(409);
    expect((await t.post('/me/totp/disable', { password: 'wrong', code: t.code() })).statusCode).toBe(403);
    expect((await t.post('/me/totp/disable', { password: ROOT.password })).statusCode).toBe(403);
    expect((await t.post('/me/totp/disable', { password: ROOT.password, code: t.code() })).statusCode).toBe(204);
    expect((await t.call(login())).statusCode).toBe(200);
  });

  it('stays off until a code proves the authenticator', async () => {
    const t = await setup();
    const me = await t.root();
    const post = (url: string, payload: unknown) => t.call({ method: 'POST', url, cookie: me.cookie, payload });
    expect((await post('/me/totp/setup', { password: 'wrong' })).statusCode).toBe(403);
    expect((await post('/me/totp/setup', { password: ROOT.password })).statusCode).toBe(200);
    expect((await post('/me/totp/enable', { code: 'abcdef' })).statusCode).toBe(403);
    expect((await t.call(login())).statusCode).toBe(200);
    expect((await t.call({ method: 'POST', url: '/me/totp/setup', payload: { password: ROOT.password } })).statusCode).toBe(401);
  });

  it('keeps the secret readable after the KEK is rotated, and lets the operator turn it off', async () => {
    const t = await enrolled();
    const rotated = createVaultCrypto(new KeyRing({ 1: Buffer.alloc(32, 7), 2: Buffer.alloc(32, 8) }, 2));
    expect(await rewrapTotpSecrets(t.totpStore, rotated)).toEqual({ rotated: 1, failures: [], referencedKekVersions: [2] });

    const newOnly = createVaultCrypto(new KeyRing({ 2: Buffer.alloc(32, 8) }, 2));
    const record = (await t.totpStore.get(ROOT.id))!;
    expect(newOnly.decryptSecret(totpEnvelopeId(ROOT.id), record.envelope).password).toBe(t.secret);

    const vault = new VaultService(t.store, newOnly);
    const service = new TotpService(vault, t.totpStore, newOnly, new RateLimiter(), defaultConfig);
    await disableTotp(vault, service, ROOT.email);
    expect(await t.totpStore.get(ROOT.id)).toBeNull();
    expect(() => parseDisableArgs(['--email'])).toThrow(/Usage/);
  });
});
