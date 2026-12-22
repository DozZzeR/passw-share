import type { EncryptedEnvelope, Id } from '@passw-share/core';

export interface TotpRecord {
  userId: Id;
  /** The base32 secret, sealed with the KEK like any vault secret. */
  envelope: EncryptedEnvelope;
  /** Absent while enrollment is pending: the user has not proven the authenticator yet. */
  enabledAt?: number;
  /** Time step of the last accepted code; a code is never accepted twice. */
  lastStep: number;
  recoveryHashes: readonly string[];
}

/** Every mutation is a single conditional write, so concurrent requests cannot both win. */
export interface TotpStore {
  get(userId: Id): Promise<TotpRecord | null>;
  list(): Promise<TotpRecord[]>;
  /** Starts or restarts enrollment. False when two-factor is already enabled. */
  savePending(userId: Id, envelope: EncryptedEnvelope): Promise<boolean>;
  /** Activates exactly the pending secret that was verified. */
  enable(userId: Id, envelope: EncryptedEnvelope, step: number, recoveryHashes: readonly string[], nowMs: number): Promise<boolean>;
  /** Claims a time step; false if it (or a later one) was already used. */
  useStep(userId: Id, step: number): Promise<boolean>;
  /** Consumes one recovery code; returns how many remain, or null if it does not match. */
  useRecoveryCode(userId: Id, hash: string): Promise<number | null>;
  /** KEK rotation: stores the rewrapped envelope unless the secret changed meanwhile. */
  replaceEnvelope(userId: Id, expected: EncryptedEnvelope, next: EncryptedEnvelope): Promise<boolean>;
  delete(userId: Id): Promise<void>;
}

export class MemoryTotpStore implements TotpStore {
  readonly #records = new Map<Id, TotpRecord>();

  async get(userId: Id): Promise<TotpRecord | null> {
    return this.#records.get(userId) ?? null;
  }

  async list(): Promise<TotpRecord[]> {
    return [...this.#records.values()];
  }

  async savePending(userId: Id, envelope: EncryptedEnvelope): Promise<boolean> {
    if (this.#records.get(userId)?.enabledAt !== undefined) return false;
    this.#records.set(userId, { userId, envelope, lastStep: 0, recoveryHashes: [] });
    return true;
  }

  async enable(userId: Id, envelope: EncryptedEnvelope, step: number, recoveryHashes: readonly string[], nowMs: number): Promise<boolean> {
    const record = this.#records.get(userId);
    if (!record || record.enabledAt !== undefined || !record.envelope.ciphertext.equals(envelope.ciphertext)) return false;
    this.#records.set(userId, { ...record, enabledAt: nowMs, lastStep: step, recoveryHashes: [...recoveryHashes] });
    return true;
  }

  async useStep(userId: Id, step: number): Promise<boolean> {
    const record = this.#records.get(userId);
    if (!record || record.lastStep >= step) return false;
    this.#records.set(userId, { ...record, lastStep: step });
    return true;
  }

  async useRecoveryCode(userId: Id, hash: string): Promise<number | null> {
    const record = this.#records.get(userId);
    if (!record?.recoveryHashes.includes(hash)) return null;
    const recoveryHashes = record.recoveryHashes.filter((candidate) => candidate !== hash);
    this.#records.set(userId, { ...record, recoveryHashes });
    return recoveryHashes.length;
  }

  async replaceEnvelope(userId: Id, expected: EncryptedEnvelope, next: EncryptedEnvelope): Promise<boolean> {
    const record = this.#records.get(userId);
    if (!record || !record.envelope.ciphertext.equals(expected.ciphertext)) return false;
    this.#records.set(userId, { ...record, envelope: next });
    return true;
  }

  async delete(userId: Id): Promise<void> {
    this.#records.delete(userId);
  }
}
