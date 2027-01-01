import { DomainError } from '@passw-share/core';
import type { Id } from '@passw-share/core';

export type ClientType = 'web' | 'extension';
export type CredentialKind = 'cookie' | 'access';

export interface IssuedTokens {
  sessionId: Id;
  cookieToken?: string;
  accessToken?: string;
  refreshToken?: string;
}

export interface SessionInfo {
  sessionId: Id;
  userId: Id;
  userRevocationEpoch: number;
}

/** A refresh either rotates, detects reuse of a retired token (theft signal), or fails. */
export type RefreshResult =
  | ({ kind: 'rotated' } & IssuedTokens & SessionInfo)
  | { kind: 'replayed'; userId: Id };

export interface SessionStore {
  create(userId: Id, clientType: ClientType, expectedEpoch?: number): Promise<IssuedTokens | null>;
  authenticate(token: string, kind: CredentialKind): Promise<SessionInfo | null>;
  refresh(refreshToken: string): Promise<RefreshResult | null>;
  revoke(sessionId: Id): Promise<void>;
  revokeUser(userId: Id, beforeEpoch: number): Promise<void>;
}

export interface InviteRecord {
  id: Id;
  email: string;
  expiresAt: number;
  /** Unset on invitations made before the server kept this. */
  invitedBy?: Id;
  invitedAt?: string;
}

export interface InviteStore {
  save(tokenHash: string, invite: InviteRecord): Promise<void>;
  /** Read-only validity check before running expensive password hashing. */
  peek(tokenHash: string, nowMs: number): Promise<InviteRecord | null>;
  /**
   * Atomically consumes a single-use invite and runs the registration callback.
   * Throws DomainError('INVALID_INPUT') if the invite is absent or expired.
   */
  consumeAndRun<T>(tokenHash: string, nowMs: number, run: (invite: InviteRecord) => Promise<T>): Promise<T>;
  listActive(nowMs: number): Promise<InviteRecord[]>;
  /** Removes one invitation; null when it was already used or gone. */
  remove(id: Id): Promise<InviteRecord | null>;
  /** Removes every invitation this person made. */
  removeByInviter(userId: Id): Promise<InviteRecord[]>;
}

/** In-memory invite store; check-and-delete runs synchronously before any await. */
export class InMemoryInviteStore implements InviteStore {
  readonly #invites = new Map<string, InviteRecord>();

  async save(tokenHash: string, invite: InviteRecord): Promise<void> {
    this.#invites.set(tokenHash, invite);
  }

  async peek(tokenHash: string, nowMs: number): Promise<InviteRecord | null> {
    const invite = this.#invites.get(tokenHash);
    return invite && invite.expiresAt > nowMs ? invite : null;
  }

  async consumeAndRun<T>(tokenHash: string, nowMs: number, run: (invite: InviteRecord) => Promise<T>): Promise<T> {
    const invite = this.#invites.get(tokenHash);
    this.#invites.delete(tokenHash);
    if (!invite || invite.expiresAt <= nowMs) throw new DomainError('INVALID_INPUT');
    try {
      return await run(invite);
    } catch (error) {
      const dup = error instanceof DomainError && error.code === 'DUPLICATE_EMAIL';
      if (!dup && invite.expiresAt > nowMs) this.#invites.set(tokenHash, invite);
      throw error;
    }
  }

  async listActive(nowMs: number): Promise<InviteRecord[]> {
    return [...this.#invites.values()].filter((invite) => invite.expiresAt > nowMs);
  }

  async remove(id: Id): Promise<InviteRecord | null> {
    return this.#take((invite) => invite.id === id)[0] ?? null;
  }

  async removeByInviter(userId: Id): Promise<InviteRecord[]> {
    return this.#take((invite) => invite.invitedBy === userId);
  }

  #take(wanted: (invite: InviteRecord) => boolean): InviteRecord[] {
    const taken = [...this.#invites].filter(([, invite]) => wanted(invite));
    for (const [hash] of taken) this.#invites.delete(hash);
    return taken.map(([, invite]) => invite);
  }
}

export interface ConnectCodeRecord {
  id: Id;
  userId: Id;
  expiresAt: number;
  userRevocationEpoch: number;
}

export interface ConnectCodeStore {
  save(codeHash: string, record: ConnectCodeRecord, nowMs: number, expectedEpoch?: number): Promise<boolean>;
  /** Atomically consumes a single-use connect code strictly when expiresAt > nowMs. */
  consume(codeHash: string, nowMs: number): Promise<ConnectCodeRecord | null>;
  deleteByHash(codeHash: string): Promise<void>;
  revokeUser(userId: Id, beforeEpoch: number): Promise<void>;
}

/** In-memory single-use connect code store; check-and-delete runs synchronously before any await. */
export class InMemoryConnectCodeStore implements ConnectCodeStore {
  readonly #codes = new Map<string, ConnectCodeRecord>();

  async save(codeHash: string, record: ConnectCodeRecord, nowMs: number): Promise<boolean> {
    for (const [hash, existing] of this.#codes) {
      if (existing.expiresAt <= nowMs) this.#codes.delete(hash);
    }
    this.#codes.set(codeHash, record);
    return true;
  }

  async consume(codeHash: string, nowMs: number): Promise<ConnectCodeRecord | null> {
    const record = this.#codes.get(codeHash);
    this.#codes.delete(codeHash);
    if (!record || record.expiresAt <= nowMs) return null;
    return record;
  }

  async deleteByHash(codeHash: string): Promise<void> {
    this.#codes.delete(codeHash);
  }

  async revokeUser(userId: Id, beforeEpoch: number): Promise<void> {
    for (const [hash, record] of this.#codes) {
      if (record.userId === userId && record.userRevocationEpoch < beforeEpoch) this.#codes.delete(hash);
    }
  }
}
