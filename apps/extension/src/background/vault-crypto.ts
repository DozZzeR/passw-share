import type { Id, PublicUser } from '../shared/types.js';

const PBKDF2_ITERATIONS = 210_000;
const VAULT_AAD = 'passwshare-ext-vault-v1';

export interface EncryptedTokenVault {
  v: 1;
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
}

/**
 * Only refresh tokens (never access tokens) are persisted inside the master-password encrypted vault.
 * Upon unlock, each profile exchanges its refresh token via `/auth/refresh` or falls back to re-login.
 */
export interface PersistedRefreshEntry {
  profileId: Id;
  apiBaseUrl: string;
  refreshToken: string;
  user: PublicUser;
}

export interface PersistedTokenBundle {
  entries: PersistedRefreshEntry[];
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function deriveVaultKey(masterPassword: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('CRYPTO_UNAVAILABLE');
  const encoded = new TextEncoder().encode(masterPassword);
  const baseKey = await subtle.importKey('raw', encoded, 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    // Extractable only so the background can park the raw key in RAM-only `chrome.storage.session`
    // (next to the plaintext session tokens it protects) and survive idle service-worker restarts.
    true,
    ['encrypt', 'decrypt'],
  );
}

/** Serializes a vault key for RAM-only session storage. */
export async function exportVaultKey(key: CryptoKey, salt: Uint8Array): Promise<{ keyB64: string; saltB64: string }> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('CRYPTO_UNAVAILABLE');
  const raw = new Uint8Array(await subtle.exportKey('raw', key));
  return { keyB64: toBase64(raw), saltB64: toBase64(salt) };
}

/** Restores a vault key parked by `exportVaultKey`; the restored key is not extractable again. */
export async function importVaultKey(stored: { keyB64: string; saltB64: string }): Promise<{ key: CryptoKey; salt: Uint8Array<ArrayBuffer> }> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('CRYPTO_UNAVAILABLE');
  const key = await subtle.importKey('raw', fromBase64(stored.keyB64), { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']);
  return { key, salt: fromBase64(stored.saltB64) };
}

export async function encryptWithKey(
  key: CryptoKey,
  salt: Uint8Array<ArrayBuffer>,
  bundle: PersistedTokenBundle,
): Promise<EncryptedTokenVault> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('CRYPTO_UNAVAILABLE');
  const iv = new Uint8Array(new ArrayBuffer(12));
  globalThis.crypto.getRandomValues(iv);
  const plaintext = new TextEncoder().encode(JSON.stringify(bundle));
  const aad = new TextEncoder().encode(VAULT_AAD);
  const ciphertext = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plaintext));
  return {
    v: 1,
    saltB64: toBase64(salt),
    ivB64: toBase64(iv),
    ciphertextB64: toBase64(ciphertext),
  };
}

export async function encryptTokenBundle(
  masterPassword: string,
  bundle: PersistedTokenBundle,
): Promise<{ vault: EncryptedTokenVault; key: CryptoKey; salt: Uint8Array<ArrayBuffer> }> {
  if (masterPassword.length < 8) throw new Error('WEAK_MASTER_PASSWORD');
  const salt = new Uint8Array(new ArrayBuffer(16));
  globalThis.crypto.getRandomValues(salt);
  const key = await deriveVaultKey(masterPassword, salt);
  const vault = await encryptWithKey(key, salt, bundle);
  return { vault, key, salt };
}

export async function decryptTokenBundle(
  masterPassword: string,
  vault: EncryptedTokenVault,
): Promise<{ bundle: PersistedTokenBundle; key: CryptoKey; salt: Uint8Array<ArrayBuffer> }> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('CRYPTO_UNAVAILABLE');
  try {
    const salt = fromBase64(vault.saltB64);
    const iv = fromBase64(vault.ivB64);
    const ciphertext = fromBase64(vault.ciphertextB64);
    const key = await deriveVaultKey(masterPassword, salt);
    const aad = new TextEncoder().encode(VAULT_AAD);
    const plainBuf = await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, ciphertext);
    const parsed = JSON.parse(new TextDecoder().decode(plainBuf)) as Partial<PersistedTokenBundle>;
    if (!parsed || !Array.isArray(parsed.entries)) throw new Error('INVALID_MASTER_PASSWORD');
    return { bundle: { entries: parsed.entries }, key, salt };
  } catch {
    throw new Error('INVALID_MASTER_PASSWORD');
  }
}

export function isEncryptedTokenVault(value: unknown): value is EncryptedTokenVault {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return v.v === 1 &&
    typeof v.saltB64 === 'string' &&
    typeof v.ivB64 === 'string' &&
    typeof v.ciphertextB64 === 'string';
}
