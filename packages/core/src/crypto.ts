import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import type { VaultCrypto } from './ports.js';
import { DomainError } from './types.js';
import type { EncryptedEnvelope, Id, SecretPayload } from './types.js';

const keySize = 32;
const ivSize = 12;
const tagSize = 16;
const algorithm = 'aes-256-gcm';
const ringKeys = new WeakMap<KeyRing, ReadonlyMap<number, Buffer>>();

function validVersion(version: number): boolean {
  return Number.isSafeInteger(version) && version > 0;
}

export class KeyRing {
  constructor(keys: Readonly<Record<number, Buffer>>, public readonly activeVersion: number) {
    if (!validVersion(activeVersion) || keys === null || typeof keys !== 'object') {
      throw new DomainError('INVALID_KEY_RING');
    }
    const entries = Object.entries(keys).map(([name, key]) => {
      const version = Number(name);
      if (!validVersion(version) || String(version) !== name ||
          !Buffer.isBuffer(key) || key.length !== keySize) {
        throw new DomainError('INVALID_KEY_RING');
      }
      return [version, key] as const;
    });
    if (!entries.some(([version]) => version === activeVersion)) {
      throw new DomainError('INVALID_KEY_RING');
    }
    ringKeys.set(this, new Map(entries.map(([version, key]) => [version, Buffer.from(key)])));
    Object.freeze(this);
  }
}

export function createVaultCrypto(keyRing: KeyRing): VaultCrypto {
  return Object.freeze({
    generateId: randomUUID,
    encryptSecret: (id: Id, payload: SecretPayload) => encryptSecret(id, payload, keyRing),
    decryptSecret: (id: Id, envelope: EncryptedEnvelope) => decryptSecret(id, envelope, keyRing),
    rewrapDek: (id: Id, envelope: EncryptedEnvelope) => rewrapDek(id, envelope, keyRing),
  });
}

function getKey(ring: KeyRing, version: number): Buffer {
  const key = ringKeys.get(ring)?.get(version);
  if (!key) throw new DomainError('KEK_UNAVAILABLE');
  return key;
}

function payloadAad(id: Id): Buffer {
  if (typeof id !== 'string' || id.length === 0 || Buffer.from(id, 'utf8').toString('utf8') !== id) {
    throw new DomainError('INVALID_INPUT');
  }
  return Buffer.from('passwshare:v1:secret:' + id, 'utf8');
}

function wrappingAad(id: Id, version: number): Buffer {
  return Buffer.from('passwshare:v1:dek:' + id + ':' + version, 'utf8');
}

function objectRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null &&
    (Object.getPrototypeOf(input) === Object.prototype || Object.getPrototypeOf(input) === null);
}

function validatePayload(input: unknown): SecretPayload {
  if (!objectRecord(input) || !Object.hasOwn(input, 'password') || typeof input.password !== 'string' ||
      Object.keys(input).some((key) => !['password', 'notes', 'fields'].includes(key))) {
    throw new DomainError('INVALID_PAYLOAD');
  }
  const payload: SecretPayload = { password: input.password };
  if (Object.hasOwn(input, 'notes') && input.notes !== undefined) {
    if (typeof input.notes !== 'string') throw new DomainError('INVALID_PAYLOAD');
    payload.notes = input.notes;
  }
  if (Object.hasOwn(input, 'fields') && input.fields !== undefined) {
    if (!objectRecord(input.fields)) throw new DomainError('INVALID_PAYLOAD');
    payload.fields = Object.fromEntries(Object.entries(input.fields).map(([name, value]) => {
      if (typeof value !== 'string') throw new DomainError('INVALID_PAYLOAD');
      return [name, value] as const;
    }));
  }
  return payload;
}

function isBuffer(value: unknown, size?: number): boolean {
  return Buffer.isBuffer(value) && (size === undefined ? value.length > 0 : value.length === size);
}

function validateEnvelope(envelope: EncryptedEnvelope): void {
  if (!envelope || !validVersion(envelope.kekVersion) || !isBuffer(envelope.ciphertext) ||
      !isBuffer(envelope.iv, ivSize) || !isBuffer(envelope.authTag, tagSize) ||
      !isBuffer(envelope.wrappedDek, keySize) || !isBuffer(envelope.dekIv, ivSize) ||
      !isBuffer(envelope.dekAuthTag, tagSize)) {
    throw new DomainError('INVALID_ENVELOPE');
  }
}

function seal(key: Buffer, input: Buffer, aad: Buffer) {
  const iv = randomBytes(ivSize);
  const cipher = createCipheriv(algorithm, key, iv, { authTagLength: tagSize });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(input), cipher.final()]);
  return { ciphertext, iv, authTag: cipher.getAuthTag() };
}

function open(key: Buffer, input: Buffer, aad: Buffer, iv: Buffer, tag: Buffer): Buffer {
  let chunk: Buffer | undefined;
  let tail: Buffer | undefined;
  try {
    const decipher = createDecipheriv(algorithm, key, iv, { authTagLength: tagSize });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    chunk = decipher.update(input);
    tail = decipher.final();
    return Buffer.concat([chunk, tail]);
  } catch {
    throw new DomainError('AUTHENTICATION_FAILED');
  } finally {
    // update() can produce plaintext before final() verifies authentication.
    chunk?.fill(0);
    tail?.fill(0);
  }
}

function wrap(id: Id, dek: Buffer, ring: KeyRing) {
  const version = ring.activeVersion;
  const sealed = seal(getKey(ring, version), dek, wrappingAad(id, version));
  return {
    kekVersion: version, wrappedDek: sealed.ciphertext, dekIv: sealed.iv, dekAuthTag: sealed.authTag,
  };
}

function unwrap(id: Id, envelope: EncryptedEnvelope, ring: KeyRing): Buffer {
  const key = getKey(ring, envelope.kekVersion);
  return open(key, envelope.wrappedDek, wrappingAad(id, envelope.kekVersion),
    envelope.dekIv, envelope.dekAuthTag);
}

export function encryptSecret(id: Id, payload: SecretPayload, ring: KeyRing): EncryptedEnvelope {
  const aad = payloadAad(id);
  const plaintext = Buffer.from(JSON.stringify(validatePayload(payload)), 'utf8');
  let dek: Buffer | undefined;
  try {
    dek = randomBytes(keySize);
    return { ...seal(dek, plaintext, aad), ...wrap(id, dek, ring) };
  } finally {
    dek?.fill(0);
    plaintext.fill(0);
  }
}

export function decryptSecret(id: Id, envelope: EncryptedEnvelope, ring: KeyRing): SecretPayload {
  validateEnvelope(envelope);
  const aad = payloadAad(id);
  const dek = unwrap(id, envelope, ring);
  let plaintext: Buffer | undefined;
  try {
    plaintext = open(dek, envelope.ciphertext, aad, envelope.iv, envelope.authTag);
    try {
      const decoded: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
      return validatePayload(decoded);
    } catch {
      throw new DomainError('INVALID_PAYLOAD');
    }
  } finally {
    dek.fill(0);
    plaintext?.fill(0);
  }
}

export function rewrapDek(id: Id, envelope: EncryptedEnvelope, ring: KeyRing): EncryptedEnvelope {
  validateEnvelope(envelope);
  payloadAad(id);
  const dek = unwrap(id, envelope, ring);
  try {
    return envelope.kekVersion === ring.activeVersion ? envelope : { ...envelope, ...wrap(id, dek, ring) };
  } finally {
    dek.fill(0);
  }
}
