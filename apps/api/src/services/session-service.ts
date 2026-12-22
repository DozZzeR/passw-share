import type { Id } from '@passw-share/core';
import type { ApiConfig } from '../config.js';
import { hashToken, newId, newToken } from '../security/auth-crypto.js';
import type {
  ClientType, CredentialKind, IssuedTokens, RefreshResult, SessionInfo, SessionStore,
} from './auth-stores.js';

export type { ClientType, CredentialKind, IssuedTokens, SessionInfo } from './auth-stores.js';

interface TokenEntry {
  sessionId: Id;
  kind: CredentialKind | 'refresh';
  expiresAt: number;
}

interface Session {
  id: Id;
  userId: Id;
  userRevocationEpoch: number;
  expiresAt: number;
  /** Digests of every token ever issued for this session, current or retired. */
  issued: Set<string>;
}

/**
 * In-memory session registry that stores only SHA-256 digests of tokens. Every mutation completes
 * synchronously before the returned promise resolves, keeping refresh rotation race-free.
 */
export class SessionService implements SessionStore {
  readonly #sessions = new Map<Id, Session>();
  readonly #tokens = new Map<string, TokenEntry>();
  /** Retired refresh digests → session, used for replay detection. */
  readonly #retired = new Map<string, Id>();

  constructor(private readonly config: ApiConfig, private readonly now: () => number = Date.now) {}

  async create(userId: Id, clientType: ClientType, expectedEpoch = 0): Promise<IssuedTokens | null> {
    const session: Session = {
      id: newId(), userId, userRevocationEpoch: expectedEpoch,
      expiresAt: this.now() + this.config.sessionMaxMs, issued: new Set(),
    };
    this.#sessions.set(session.id, session);
    const tokens: IssuedTokens = { sessionId: session.id };
    // Each client gets only its own credential kind: no idle cookie for extension sessions.
    if (clientType === 'web') tokens.cookieToken = this.#issue(session, 'cookie', this.config.sessionTtlMs);
    else Object.assign(tokens, this.#issuePair(session));
    return tokens;
  }

  async authenticate(token: string, kind: CredentialKind): Promise<SessionInfo | null> {
    const entry = this.#tokens.get(hashToken(token));
    const session = entry && this.#sessions.get(entry.sessionId);
    if (!entry || !session || entry.kind !== kind) return null;
    if (entry.expiresAt <= this.now() || session.expiresAt <= this.now()) return null;
    // Web sessions slide: each use restarts the idle timeout. Bearer clients slide through refresh.
    if (kind === 'cookie') entry.expiresAt = this.now() + this.config.sessionTtlMs;
    return { sessionId: session.id, userId: session.userId, userRevocationEpoch: session.userRevocationEpoch };
  }

  /** Single-use rotation. Reusing a retired refresh token revokes the whole session. */
  async refresh(refreshToken: string): Promise<RefreshResult | null> {
    const digest = hashToken(refreshToken);
    const replayed = this.#retired.get(digest);
    if (replayed !== undefined) {
      const userId = this.#sessions.get(replayed)?.userId;
      this.#revokeSync(replayed);
      return userId === undefined ? null : { kind: 'replayed', userId };
    }
    const entry = this.#tokens.get(digest);
    const session = entry && this.#sessions.get(entry.sessionId);
    if (!entry || !session || entry.kind !== 'refresh') return null;
    if (entry.expiresAt <= this.now() || session.expiresAt <= this.now()) return null;
    this.#tokens.delete(digest);
    this.#retired.set(digest, session.id);
    for (const [hash, other] of this.#tokens) {
      if (other.sessionId === session.id && other.kind === 'access') this.#tokens.delete(hash);
    }
    return {
      kind: 'rotated',
      ...this.#issuePair(session),
      sessionId: session.id,
      userId: session.userId,
      userRevocationEpoch: session.userRevocationEpoch,
    };
  }

  async revoke(sessionId: Id): Promise<void> {
    this.#revokeSync(sessionId);
  }

  async revokeUser(userId: Id, beforeEpoch: number): Promise<void> {
    for (const session of [...this.#sessions.values()]) {
      if (session.userId === userId && session.userRevocationEpoch < beforeEpoch) this.#revokeSync(session.id);
    }
  }

  #revokeSync(sessionId: Id): void {
    const session = this.#sessions.get(sessionId);
    if (!session) return;
    this.#sessions.delete(sessionId);
    for (const digest of session.issued) {
      this.#tokens.delete(digest);
      this.#retired.delete(digest);
    }
  }

  #issuePair(session: Session): Pick<IssuedTokens, 'accessToken' | 'refreshToken'> {
    return {
      accessToken: this.#issue(session, 'access', this.config.accessTokenTtlMs),
      refreshToken: this.#issue(session, 'refresh', this.config.refreshTokenTtlMs),
    };
  }

  #issue(session: Session, kind: TokenEntry['kind'], ttlMs: number): string {
    const token = newToken();
    const digest = hashToken(token);
    session.issued.add(digest);
    this.#tokens.set(digest, { sessionId: session.id, kind, expiresAt: this.now() + ttlMs });
    return token;
  }
}
