import type { Id } from '@passw-share/core';
import type { ApiConfig } from '../config.js';
import { hashToken, newId, newToken } from '../security/auth-crypto.js';

export type ClientType = 'web' | 'extension';
export type CredentialKind = 'cookie' | 'access';

interface TokenEntry {
  sessionId: Id;
  kind: CredentialKind | 'refresh';
  expiresAt: number;
}

interface Session {
  id: Id;
  userId: Id;
  expiresAt: number;
  /** Digests of every token ever issued for this session, current or retired. */
  issued: Set<string>;
}

export interface IssuedTokens {
  sessionId: Id;
  cookieToken?: string;
  accessToken?: string;
  refreshToken?: string;
}

export interface SessionInfo {
  sessionId: Id;
  userId: Id;
}

/**
 * In-memory session registry that stores only SHA-256 digests of tokens. Every mutation is
 * synchronous (no await between check and write), which makes refresh rotation race-free.
 */
export class SessionService {
  readonly #sessions = new Map<Id, Session>();
  readonly #tokens = new Map<string, TokenEntry>();
  /** Retired refresh digests → session, used for replay detection. */
  readonly #retired = new Map<string, Id>();

  constructor(private readonly config: ApiConfig, private readonly now: () => number = Date.now) {}

  create(userId: Id, clientType: ClientType): IssuedTokens {
    const ttl = clientType === 'extension' ? this.config.refreshTokenTtlMs : this.config.sessionTtlMs;
    const session: Session = { id: newId(), userId, expiresAt: this.now() + ttl, issued: new Set() };
    this.#sessions.set(session.id, session);
    const tokens: IssuedTokens = { sessionId: session.id };
    tokens.cookieToken = this.#issue(session, 'cookie', this.config.sessionTtlMs);
    if (clientType === 'extension') Object.assign(tokens, this.#issuePair(session));
    return tokens;
  }

  authenticate(token: string, kind: CredentialKind): SessionInfo | null {
    const entry = this.#tokens.get(hashToken(token));
    const session = entry && this.#sessions.get(entry.sessionId);
    if (!entry || !session || entry.kind !== kind) return null;
    if (entry.expiresAt <= this.now() || session.expiresAt <= this.now()) return null;
    return { sessionId: session.id, userId: session.userId };
  }

  /** Single-use rotation. Reusing a retired refresh token revokes the whole session. */
  refresh(refreshToken: string): (IssuedTokens & SessionInfo) | null {
    const digest = hashToken(refreshToken);
    const replayed = this.#retired.get(digest);
    if (replayed !== undefined) {
      this.revoke(replayed);
      return null;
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
    return { ...this.#issuePair(session), sessionId: session.id, userId: session.userId };
  }

  revoke(sessionId: Id): void {
    const session = this.#sessions.get(sessionId);
    if (!session) return;
    this.#sessions.delete(sessionId);
    for (const digest of session.issued) {
      this.#tokens.delete(digest);
      this.#retired.delete(digest);
    }
  }

  revokeUser(userId: Id): void {
    for (const session of [...this.#sessions.values()]) {
      if (session.userId === userId) this.revoke(session.id);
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
