import { DomainError } from '@passw-share/core';
import type { Id, ManagedUserStatus, User, VaultService } from '@passw-share/core';
import type { ApiConfig } from '../config.js';
import { decoyPasswordHash, hashPassword, hashToken, newId, newToken, verifyPassword } from '../security/auth-crypto.js';
import { AGENT_EMAIL_DOMAIN } from './agent-service.js';
import { InMemoryConnectCodeStore, InMemoryInviteStore } from './auth-stores.js';
import type {
  ClientType, ConnectCodeRecord, ConnectCodeStore, CredentialKind, InviteRecord, InviteStore, IssuedTokens,
  SessionInfo, SessionStore,
} from './auth-stores.js';
import type { RequestLimiter } from './rate-limiter.js';

export interface PublicUser {
  id: Id;
  email: string;
  name: string;
  systemRole: User['systemRole'];
  status: User['status'];
}

export interface AuthContext extends SessionInfo {
  user: PublicUser;
}

export function toPublicUser({ id, email, name, systemRole, status }: User): PublicUser {
  return { id, email, name, systemRole, status };
}

function isAdmin(user: User | undefined): user is User {
  return user?.status === 'active' && (user.systemRole === 'admin' || user.systemRole === 'super_admin');
}

function unauthenticated(): never {
  throw new DomainError('AUTHENTICATION_FAILED');
}

export class AuthService {
  readonly #invites: InviteStore;
  readonly #connectCodes: ConnectCodeStore;
  readonly #isAgentUser: (userId: Id) => Promise<boolean>;
  readonly #onUserDisabled: (userId: Id, beforeEpoch: number) => Promise<void>;

  constructor(
    private readonly vault: VaultService,
    private readonly sessions: SessionStore,
    private readonly limiter: RequestLimiter,
    private readonly config: ApiConfig,
    private readonly now: () => number = Date.now,
    invites?: InviteStore,
    connectCodes?: ConnectCodeStore,
    hooks?: {
      isAgentUser?: (userId: Id) => Promise<boolean>;
      onUserDisabled?: (userId: Id, beforeEpoch: number) => Promise<void>;
    },
  ) {
    this.#invites = invites ?? new InMemoryInviteStore();
    this.#connectCodes = connectCodes ?? new InMemoryConnectCodeStore();
    this.#isAgentUser = hooks?.isAgentUser ?? (async () => false);
    this.#onUserDisabled = hooks?.onUserDisabled ?? (async () => undefined);
  }

  async invite(actorId: Id, email: string): Promise<{ inviteToken: string; expiresAt: string }> {
    approve(isAdmin(await this.vault.getUser(actorId)));
    if (await this.vault.getUserByEmail(email)) throw new DomainError('DUPLICATE_EMAIL');
    const inviteToken = newToken();
    const invite: InviteRecord = {
      id: newId(), email: email.trim().toLowerCase(), expiresAt: this.now() + this.config.inviteTtlMs,
    };
    await this.#invites.save(hashToken(inviteToken), invite);
    await this.vault.recordAuditEvent({ actorId, action: 'user.invited', targetId: invite.id });
    return { inviteToken, expiresAt: new Date(invite.expiresAt).toISOString() };
  }

  async register(input: { inviteToken: string; name: string; password: string }): Promise<{ userId: Id }> {
    const digest = hashToken(input.inviteToken);
    if (!await this.#invites.peek(digest, this.now())) throw new DomainError('INVALID_INPUT');
    const passwordHash = await hashPassword(input.password);
    return this.#invites.consumeAndRun(digest, this.now(), async (invite) => {
      const { userId } = await this.vault.registerUser({ email: invite.email, name: input.name, passwordHash });
      return { userId };
    });
  }

  async login(
    input: { email: string; password: string; clientType: ClientType }, clientIp: string,
  ): Promise<IssuedTokens & { user: PublicUser }> {
    const email = input.email.trim().toLowerCase();
    // Enforce independent per-IP, per-(IP,email), and distributed per-email limits before any DB lookup or scrypt work.
    await this.limiter.consume(`login:ip:${clientIp}`, this.config.loginIpLimit);
    await this.limiter.consume(`login:${clientIp}:${email}`, this.config.loginLimit);
    await this.limiter.consume(`login:email:${email}`, this.config.loginEmailLimit);
    const user = await this.vault.getUserByEmail(email);
    const epochBefore = user?.revocationEpoch ?? 0;
    const valid = await verifyPassword(input.password, user?.passwordHash ?? await decoyPasswordHash());
    const agentAccount = email.endsWith(AGENT_EMAIL_DOMAIN) || (user ? await this.#isAgentUser(user.id) : false);
    if (!user || !valid || user.status !== 'active' || agentAccount) {
      await this.vault.recordAuditEvent({ actorId: null, action: 'auth.login_failed', targetId: user?.id ?? 'unknown' });
      unauthenticated();
    }
    const issued = await this.sessions.create(user.id, input.clientType, epochBefore);
    if (!issued) {
      await this.vault.recordAuditEvent({ actorId: null, action: 'auth.login_failed', targetId: user.id });
      unauthenticated();
    }
    const live = await this.vault.getUser(user.id);
    if (live?.status !== 'active' || (live.revocationEpoch ?? 0) !== epochBefore) {
      await this.sessions.revoke(issued.sessionId);
      unauthenticated();
    }
    try {
      await this.vault.recordAuditEvent({ actorId: user.id, action: 'auth.login', targetId: user.id });
    } catch (error) {
      await this.sessions.revoke(issued.sessionId);
      throw error;
    }
    return { ...issued, user: toPublicUser(live) };
  }

  async refresh(refreshToken: string): Promise<IssuedTokens> {
    const rotated = await this.sessions.refresh(refreshToken) ?? unauthenticated();
    const user = await this.vault.getUser(rotated.userId);
    if (user?.status !== 'active' || (user.revocationEpoch ?? 0) !== rotated.userRevocationEpoch) {
      await this.sessions.revoke(rotated.sessionId);
      unauthenticated();
    }
    return { sessionId: rotated.sessionId, accessToken: rotated.accessToken, refreshToken: rotated.refreshToken };
  }

  async logout(sessionId: Id): Promise<void> {
    await this.sessions.revoke(sessionId);
  }

  /** Issues a short-lived single-use connect code for pairing an extension or desktop client. */
  async createConnectCode(actorId: Id): Promise<{ code: string; expiresAt: string }> {
    await this.limiter.consume(`connect-create:${actorId}`, this.config.loginLimit);
    const user = await this.vault.getUser(actorId);
    if (user?.status !== 'active') unauthenticated();
    const epochBefore = user.revocationEpoch ?? 0;
    const nowMs = this.now();
    const code = newToken();
    const digest = hashToken(code);
    const record: ConnectCodeRecord = {
      id: newId(),
      userId: user.id,
      expiresAt: nowMs + this.config.connectCodeTtlMs,
      userRevocationEpoch: epochBefore,
    };
    const saved = await this.#connectCodes.save(digest, record, nowMs, epochBefore);
    if (!saved) unauthenticated();
    // Re-check persistent revocation epoch and live status to block disable -> enable races during issuance.
    const live = await this.vault.getUser(user.id);
    if (live?.status !== 'active' || (live.revocationEpoch ?? 0) !== epochBefore) {
      await this.#connectCodes.deleteByHash(digest);
      unauthenticated();
    }
    return { code, expiresAt: new Date(record.expiresAt).toISOString() };
  }

  /** Exchanges a single-use connect code for an extension/client Bearer + refresh token pair. */
  async exchangeConnectCode(
    code: string,
    clientIp: string,
  ): Promise<{ user: PublicUser; accessToken: string; refreshToken: string }> {
    await this.limiter.consume(`connect:${clientIp}`, this.config.loginLimit);
    const record = await this.#connectCodes.consume(hashToken(code), this.now());
    if (!record) {
      await this.vault.recordAuditEvent({ actorId: null, action: 'auth.login_failed', targetId: 'unknown' });
      unauthenticated();
    }

    const user = await this.vault.getUser(record.userId);
    if (user?.status !== 'active' || (user.revocationEpoch ?? 0) !== record.userRevocationEpoch) {
      await this.vault.recordAuditEvent({ actorId: null, action: 'auth.login_failed', targetId: record.userId });
      unauthenticated();
    }

    const issued = await this.sessions.create(user.id, 'extension', record.userRevocationEpoch);
    if (!issued) {
      await this.vault.recordAuditEvent({ actorId: null, action: 'auth.login_failed', targetId: user.id });
      unauthenticated();
    }
    if (!issued.accessToken || !issued.refreshToken) {
      await this.sessions.revoke(issued.sessionId);
      throw new DomainError('STORAGE_FAILURE');
    }

    // Re-check persistent revocation epoch and live status after creating the session to block disable -> enable races.
    const live = await this.vault.getUser(user.id);
    if (live?.status !== 'active' || (live.revocationEpoch ?? 0) !== record.userRevocationEpoch) {
      await this.sessions.revoke(issued.sessionId);
      unauthenticated();
    }

    try {
      await this.vault.recordAuditEvent({ actorId: user.id, action: 'auth.login', targetId: user.id });
    } catch (error) {
      await this.sessions.revoke(issued.sessionId);
      throw error;
    }

    return { user: toPublicUser(live), accessToken: issued.accessToken, refreshToken: issued.refreshToken };
  }

  /** Resolves a credential and re-checks the user's live status and revocation epoch on every request. */
  async authenticate(token: string, kind: CredentialKind): Promise<AuthContext | null> {
    const session = await this.sessions.authenticate(token, kind);
    if (!session) return null;
    const user = await this.vault.getUser(session.userId);
    if (user?.status !== 'active' || (user.revocationEpoch ?? 0) !== session.userRevocationEpoch) {
      await this.sessions.revoke(session.sessionId);
      return null;
    }
    return { ...session, user: toPublicUser(user) };
  }

  async listUsers(actorId: Id): Promise<PublicUser[]> {
    return (await this.vault.listUsers(actorId)).map(toPublicUser);
  }

  async setUserStatus(actorId: Id, userId: Id, status: ManagedUserStatus): Promise<PublicUser> {
    // Authorize and atomically advance persistent revocationEpoch BEFORE triggering any revocations.
    const updated = await this.vault.setUserStatus(actorId, userId, status);
    if (updated.status !== 'active') {
      const epoch = updated.revocationEpoch!;
      await this.#onUserDisabled(userId, epoch);
      await this.#connectCodes.revokeUser(userId, epoch);
      await this.sessions.revokeUser(userId, epoch);
    }
    return toPublicUser(updated);
  }
}

function approve(allowed: boolean): void {
  if (!allowed) throw new DomainError('FORBIDDEN');
}
