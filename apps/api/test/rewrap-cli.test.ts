import { InMemoryVaultStore, KeyRing, createVaultCrypto } from '@passw-share/core';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { formatRewrapSummary, parseRewrapArgs } from '../src/cli/rewrap-all-deks.js';
import { parseServerEnv, toFastifyTrustProxy } from '../src/env.js';
import { randomKekHex } from './helpers.js';

describe('rewrap-all-deks CLI & trustProxy hardening', () => {
  it('parses CLI args and env defaults without enabling migrations by default', () => {
    expect(parseRewrapArgs(['--actor-email', 'admin@example.test'])).toEqual({
      actorId: undefined,
      actorEmail: 'admin@example.test',
      runMigrations: false,
    });
    expect(parseRewrapArgs(['--actor-id', 'u1', '--migrate'])).toEqual({
      actorId: 'u1',
      actorEmail: undefined,
      runMigrations: true,
    });
    expect(parseRewrapArgs([], { ROTATE_ACTOR_EMAIL: 'ops@example.test' })).toEqual({
      actorId: undefined,
      actorEmail: 'ops@example.test',
      runMigrations: false,
    });
    expect(() => parseRewrapArgs([])).toThrow(/actor-email/i);
    expect(() => parseRewrapArgs(['--actor-id', 'u1', '--actor-email', 'a@b.test'])).toThrow(/only one/i);
  });

  it('formats rotation reports safely with counts, error codes and referenced KEK versions', () => {
    expect(formatRewrapSummary(2, {
      rotated: ['s1', 's2'],
      skipped: ['s3'],
      failures: [{ secretId: 's4', code: 'KEK_UNAVAILABLE' }],
      referencedKekVersions: [1, 2],
    })).toEqual({
      activeKekVersion: 2,
      rotatedCount: 2,
      skippedCount: 1,
      failureCount: 1,
      failures: [{ secretId: 's4', code: 'KEK_UNAVAILABLE' }],
      referencedKekVersions: [1, 2],
      totpRotatedCount: 0,
    });
  });

  it('parses TRUST_PROXY and ignores blank optional Docker env vars', () => {
    const parsed = parseServerEnv({
      DATABASE_URL: 'postgresql://u:p@postgres:5432/passwshare',
      KEK_V1: randomKekHex(),
      KEK_V2: '',
      KEK_ACTIVE_VERSION: '1',
      TRUST_PROXY: '1',
      BOOTSTRAP_ADMIN_EMAIL: '',
      BOOTSTRAP_ADMIN_NAME: '',
      BOOTSTRAP_ADMIN_PASSWORD: '',
    });
    expect(parsed.trustProxy).toBe(1);
    expect(parsed.bootstrapAdmin).toBeUndefined();
  });

  it('ignores spoofed X-Forwarded-For headers for login rate limiting when trustProxy is false', async () => {
    const store = new InMemoryVaultStore();
    const crypto = createVaultCrypto(new KeyRing({ 1: Buffer.alloc(32, 5) }, 1));
    const app = buildApp({
      store, crypto, trustProxy: false,
      config: { loginLimit: { max: 2, windowMs: 60_000 } },
    });

    const attempt = (spoofIp: string) => app.inject({
      method: 'POST', url: '/auth/login',
      headers: { 'x-forwarded-for': spoofIp },
      payload: { email: 'victim@example.test', password: 'wrong-password' },
    });

    expect((await attempt('198.51.100.1')).statusCode).toBe(401);
    expect((await attempt('198.51.100.2')).statusCode).toBe(401);
    // Different spoofed IP must still hit the 429 rate limit on the direct peer IP.
    expect((await attempt('198.51.100.3')).statusCode).toBe(429);
  });

  it('with TRUST_PROXY=1 trusts only the immediate proxy hop (hop 0) and ignores spoofed left-hand XFF entries', async () => {
    const store = new InMemoryVaultStore();
    const crypto = createVaultCrypto(new KeyRing({ 1: Buffer.alloc(32, 5) }, 1));
    const app = buildApp({
      store, crypto, trustProxy: toFastifyTrustProxy(1),
      config: { loginLimit: { max: 2, windowMs: 60_000 } },
    });

    const attempt = (xff: string) => app.inject({
      method: 'POST', url: '/auth/login',
      headers: { 'x-forwarded-for': xff },
      payload: { email: 'victim@example.test', password: 'wrong-password' },
    });

    // Attacker rotates the spoofed left-hand IP while Caddy appends the real client IP (203.0.113.10).
    expect((await attempt('198.51.100.1, 203.0.113.10')).statusCode).toBe(401);
    expect((await attempt('198.51.100.2, 203.0.113.10')).statusCode).toBe(401);
    expect((await attempt('198.51.100.3, 203.0.113.10')).statusCode).toBe(429);

    // A genuinely different client IP observed by Caddy gets its own bucket.
    expect((await attempt('198.51.100.9, 203.0.113.20')).statusCode).toBe(401);
  });
});
