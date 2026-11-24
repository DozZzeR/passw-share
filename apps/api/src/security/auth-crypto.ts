/**
 * The only module in apps/api allowed to touch node:crypto (see .critic.json).
 * Secret encryption stays in packages/core/src/crypto.ts; this covers auth material only.
 */
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';

const saltBytes = 16;
const keyBytes = 64;
const scheme = 'scrypt';

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, keyBytes, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(saltBytes);
  const key = await derive(password, salt);
  return [scheme, salt.toString('base64url'), key.toString('base64url')].join('$');
}

/** Constant-time comparison; malformed hashes simply fail verification. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [name, salt, hash] = stored.split('$');
  if (name !== scheme || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = await derive(password, Buffer.from(salt, 'base64url'));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** A precomputed hash so unknown accounts cost the same scrypt work as real ones. */
let decoy: Promise<string> | undefined;
export function decoyPasswordHash(): Promise<string> {
  decoy ??= hashPassword(randomBytes(16).toString('hex'));
  return decoy;
}

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function newId(): string {
  return randomUUID();
}

/** Tokens are stored only as SHA-256 digests. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
