import { describe, expect, it, vi } from 'vitest';
import { KeyRing, decryptSecret, encryptSecret, rewrapDek } from '../src/index.js';

const key = Buffer.alloc(32, 7);
const ring = new KeyRing({ 1: key }, 1);
const payload = { password: 'secret-value', notes: 'private notes', fields: { account: 'alice' } };

function flip(value: Buffer): Buffer {
  const changed = Buffer.from(value);
  changed.writeUInt8(changed.readUInt8(0) ^ 1, 0);
  return changed;
}

// Independently generated AES-256-GCM vector with known DEK, KEK, IVs, and AAD.
const fixture = {
  kekVersion: 1,
  iv: Buffer.alloc(12, 1),
  authTag: Buffer.from('ce6f0557f9ab11a0615bf381bd77c85e', 'hex'),
  ciphertext: Buffer.from('003b478cf837c5fd47ed896c5ebce5b43abe3f83', 'hex'),
  dekIv: Buffer.alloc(12, 2),
  dekAuthTag: Buffer.from('a3d4e0c54ca6592f5b56f6aaacef3854', 'hex'),
  wrappedDek: Buffer.from('1eb0ed035fefb1231e5482b3e686c87ece176cfe74b22eb0c20ef74d1e95bf77', 'hex'),
};

describe('envelope encryption', () => {
  it('round-trips and generates an independent DEK and IVs on every encryption', () => {
    const a = encryptSecret('a', payload, ring);
    const b = encryptSecret('a', payload, ring);
    expect(decryptSecret('a', a, ring)).toEqual(payload);
    expect(a.iv).not.toEqual(a.dekIv);
    expect(a.iv).not.toEqual(b.iv);
    expect(a.dekIv).not.toEqual(b.dekIv);

    expect(a.wrappedDek).toHaveLength(32);
    expect(a.wrappedDek).not.toEqual(b.wrappedDek);
    expect(a.ciphertext).not.toEqual(b.ciphertext);
    expect(a.ciphertext.includes(Buffer.from(payload.password))).toBe(false);
  });

  it('uses exactly the specified payload and wrap AAD, including the canonical version', () => {
    expect(decryptSecret('fixture', fixture, ring)).toEqual({ password: 'known' });
    expect(() => decryptSecret('swapped', fixture, ring)).toThrow(expect.objectContaining({
      code: 'AUTHENTICATION_FAILED',
    }));
    const sameKeyBothVersions = new KeyRing({ 1: key, 2: key }, 2);
    expect(() => decryptSecret('fixture', { ...fixture, kekVersion: 2 }, sameKeyBothVersions))
      .toThrow(expect.objectContaining({ code: 'AUTHENTICATION_FAILED' }));
    // This wrap is valid for "swapped" and contains the same DEK as the fixture.
    // Only the payload's AAD differs when the secret ID changes.
    const reboundWrap = {
      dekIv: Buffer.alloc(12, 6),
      dekAuthTag: Buffer.from('3468b9a1a401a3eefd126377285dd926', 'hex'),
      wrappedDek: Buffer.from('89818a148ab986e93749f26ef15911aaffd895eace487b05ae318bf37efe73c7', 'hex'),
    };
    expect(() => decryptSecret('swapped', { ...fixture, ...reboundWrap }, ring))
      .toThrow(expect.objectContaining({ code: 'AUTHENTICATION_FAILED' }));
    const other = encryptSecret('other', payload, ring);
    expect(() => decryptSecret('fixture', {
      ...fixture, ciphertext: other.ciphertext, iv: other.iv, authTag: other.authTag,
    }, ring)).toThrow(expect.objectContaining({ code: 'AUTHENTICATION_FAILED' }));
    expect(() => encryptSecret('\uD800', payload, ring)).toThrow(expect.objectContaining({
      code: 'INVALID_INPUT',
    }));
  });

  it.each(['iv', 'authTag', 'ciphertext', 'wrappedDek', 'dekIv', 'dekAuthTag'] as const)(
    'authenticates %s', (part) => {
      expect(() => decryptSecret('fixture', { ...fixture, [part]: flip(fixture[part]) }, ring))
        .toThrow(expect.objectContaining({ code: 'AUTHENTICATION_FAILED' }));
    },
  );

  it('validates decoded payloads, text encoding and envelope sizes', () => {
    const malformed = {
      ...fixture,
      iv: Buffer.alloc(12, 3),
      ciphertext: Buffer.from('b948fd044e0bcd820d5d584f365f6e', 'hex'),
      authTag: Buffer.from('ece5449d1436253e71cc06ecf4ba5882', 'hex'),
    };
    const invalidUtf8 = {
      ...fixture,
      iv: Buffer.alloc(12, 5),
      ciphertext: Buffer.from('3a', 'hex'),
      authTag: Buffer.from('079cc5621ff071151670bf6b57a93a64', 'hex'),
    };
    for (const envelope of [malformed, invalidUtf8]) {
      expect(() => decryptSecret('fixture', envelope, ring))
        .toThrow(expect.objectContaining({ code: 'INVALID_PAYLOAD' }));
    }
    expect(() => decryptSecret('fixture', { ...fixture, dekIv: Buffer.alloc(8) }, ring))
      .toThrow(expect.objectContaining({ code: 'INVALID_ENVELOPE' }));
    expect(() => encryptSecret('fixture', { ...payload, sessionToken: 'unexpected' } as typeof payload, ring))
      .toThrow(expect.objectContaining({ code: 'INVALID_PAYLOAD' }));
  });

  it('uses distinct generated DEKs and clears temporary buffers on success and authentication failure', () => {
    const originalFill = Buffer.prototype.fill;
    const deks: { before: Buffer; buffer: Buffer }[] = [];
    const fill = vi.spyOn(Buffer.prototype, 'fill').mockImplementation(function (
      this: Buffer, value: Parameters<typeof originalFill>[0],
    ) {
      if (value === 0 && this.length === 32) deks.push({ before: Buffer.from(this), buffer: this });
      return originalFill.call(this, value);
    });
    let valid: ReturnType<typeof decryptSecret>;
    let payloadError: unknown;
    let wrapError: unknown;
    const badPayload = { ...fixture, authTag: flip(fixture.authTag) };
    const badWrap = { ...fixture, dekAuthTag: flip(fixture.dekAuthTag) };
    try {
      valid = decryptSecret('fixture', fixture, ring);
      try {
        decryptSecret('fixture', badPayload, ring);
      } catch (error) {
        payloadError = error;
      }
      try {
        decryptSecret('fixture', badWrap, ring);
      } catch (error) {
        wrapError = error;
      }
      const rotating = new KeyRing({ 1: key, 2: Buffer.alloc(32, 9) }, 2);
      rewrapDek('fixture', fixture, rotating);
      encryptSecret('generated', payload, ring);
      encryptSecret('generated', payload, ring);
    } finally {
      fill.mockRestore();
    }
    expect(valid).toEqual({ password: 'known' });
    expect(payloadError).toMatchObject({ code: 'AUTHENTICATION_FAILED' });
    expect(wrapError).toMatchObject({ code: 'AUTHENTICATION_FAILED' });
    expect(deks.slice(0, 7).map(({ before }) => before))
      .toEqual(Array.from({ length: 7 }, () => Buffer.alloc(32, 4)));
    expect(deks.slice(7)).toHaveLength(2);
    expect(deks[7]?.before).not.toEqual(deks[8]?.before);
    expect(deks.every(({ buffer }) => buffer.equals(Buffer.alloc(32)))).toBe(true);
  });

  it('fails safely on missing and wrong KEKs and takes an immutable key snapshot', () => {
    const source = Buffer.alloc(32, 7);
    const keys = { 1: source };
    const snapshot = new KeyRing(keys, 1);
    keys[1].fill(0);
    keys[1] = Buffer.alloc(32, 22);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(decryptSecret('fixture', fixture, snapshot)).toEqual({ password: 'known' });
    expect(() => decryptSecret('fixture', fixture, new KeyRing({ 2: key }, 2)))
      .toThrow(expect.objectContaining({ code: 'KEK_UNAVAILABLE' }));
    expect(() => decryptSecret('fixture', fixture, new KeyRing({ 1: keys[1] }, 1)))
      .toThrow(expect.objectContaining({ code: 'AUTHENTICATION_FAILED' }));
    const invalidRings: Readonly<Record<number, Buffer>>[] = [
      { 1: Buffer.alloc(31) }, { 2: key }, { 1: key, ...{ '02': key } },
    ];
    for (const invalid of invalidRings) {
      expect(() => new KeyRing(invalid, 1)).toThrow(expect.objectContaining({ code: 'INVALID_KEY_RING' }));
    }
  });

  it('rewraps with historical keys while preserving the encrypted payload byte-for-byte', () => {
    const newKey = Buffer.alloc(32, 8);
    const rotating = new KeyRing({ 1: key, 2: newKey }, 2);
    const wrapped = rewrapDek('fixture', fixture, rotating);
    expect(wrapped).toMatchObject({
      kekVersion: 2, ciphertext: fixture.ciphertext, iv: fixture.iv, authTag: fixture.authTag,
    });
    expect(wrapped.wrappedDek).not.toEqual(fixture.wrappedDek);
    expect(decryptSecret('fixture', wrapped, new KeyRing({ 2: newKey }, 2))).toEqual({ password: 'known' });
    expect(rewrapDek('fixture', wrapped, rotating)).toEqual(wrapped);
  });
});
