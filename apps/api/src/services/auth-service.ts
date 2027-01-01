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
import type { LoginGuard } from './login-guard.js';
import type { RequestLimiter } from './rate-limiter.js';
import type { TotpService } from './totp-service.js';

export interface PublicUser {
  id: Id;
  email: string;
  name: string;
  systemRole: User['systemRole'];
  status: User['status'];
  canCreateProjects: boolean;
}

export interface PendingInvitation {
  id: Id;
  email: string;
  expiresAt: string;
  invitedByName?: string;
}

export interface AuthContext extends SessionInfo {
  user: PublicUser;
}

export function toPublicUser({ id, email, name, systemRole, status, canCreateProjects }: User): PublicUser {
  return { id, email, name, systemRole, status, canCreateProjects: systemRole !== 'user' || canCreateProjects === true };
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
    private readonly totp: TotpService,
    private readonly guard: LoginGuard,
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
    // The agent mail domain marks service accounts: core lets those skip the project-membership check,
    // so a human account must never be created on it.
    if (email.trim().toLowerCase().endsWith(AGENT_EMAIL_DOMAIN)) throw new DomainError('INVALID_INPUT');
    if (await this.vault.getUserByEmail(email)) throw new DomainError('DUPLICATE_EMAIL');
    const inviteToken = newToken();
    const invite: InviteRecord = {
      id: newId(), email: email.trim().toLowerCase(), expiresAt: this.now() + this.config.inviteTtlMs,
      invitedBy: actorId, invitedAt: new Date(this.now()).toISOString(),
    };
    await this.#invites.save(hashToken(inviteToken), invite);
    await this.vault.recordAuditEvent({
      actorId, action: 'user.invited', targetId: invite.id, meta: { email: invite.email },
    });
    return { inviteToken, expiresAt: new Date(invite.expiresAt).toISOString() };
  }

  async listInvitations(actorId: Id): Promise<PendingInvitation[]> {
    approve(isAdmin(await this.vault.getUser(actorId)));
    const invites = await this.#invites.listActive(this.now());
    const names = new Map((await this.vault.listUsers(actorId)).map((user) => [user.id, user.name]));
    return invites.map(({ id, email, expiresAt, invitedBy }) => {
      const invitedByName = invitedBy === undefined ? undefined : names.get(invitedBy);
      return { id, email, expiresAt: new Date(expiresAt).toISOString(), ...(invitedByName ? { invitedByName } : {}) };
    });
  }

  async revokeInvitation(actorId: Id, id: Id): Promise<void> {
    approve(isAdmin(await this.vault.getUser(actorId)));
    const invite = await this.#invites.remove(id);
    if (!invite) throw new DomainError('NOT_FOUND');
    await this.#invitationRevoked(actorId, invite);
  }

  /** Someone who is no longer a server admin must not bring people in with links made earlier. */
  async #revokeInvitationsOf(actorId: Id, userId: Id): Promise<void> {
    for (const invite of await this.#invites.removeByInviter(userId)) await this.#invitationRevoked(actorId, invite);
  }

  #invitationRevoked(actorId: Id, { id, email }: InviteRecord): Promise<void> {
    return this.vault.recordAuditEvent({ actorId, action: 'user.invitation_revoked', targetId: id, meta: { email } });
  }

  async register(input: { inviteToken: string; name: string; password: string }): Promise<{ userId: Id }> {
    const digest = hashToken(input.inviteToken);
    if (!await this.#invites.peek(digest, this.now())) throw new DomainError('INVALID_INPUT');
    const passwordHash = await hashPassword(input.password);
    return this.#invites.consumeAndRun(digest, this.now(), async (invite) => {
      // Covers an invitation saved while its author was being disabled.
      if (invite.invitedBy !== undefined && !isAdmin(await this.vault.getUser(invite.invitedBy))) {
        throw new DomainError('INVALID_INPUT');
      }
      const { userId } = await this.vault.registerUser({
        email: invite.email, name: input.name, passwordHash, canCreateProjects: this.config.newUsersCanCreateProjects,
        invitedBy: invite.invitedBy, invitedAt: invite.invitedAt,
      });
      return { userId };
    });
  }

  async login(
    input: { email: string; password: string; clientType: ClientType; code?: string }, clientIp: string,
  ): Promise<IssuedTokens & { user: PublicUser }> {
    const email = input.email.trim().toLowerCase();
    // Enforce per-IP and per-(IP,email) limits and the account lock before any user lookup or scrypt work.
    await this.limiter.consume(`login:ip:${clientIp}`, this.config.loginIpLimit);
    await this.limiter.consume(`login:${clientIp}:${email}`, this.config.loginLimit);
    const attempt = await this.guard.begin(email, clientIp);
    const meta = auditIp(clientIp, input.clientType);
    const user = await this.vault.getUserByEmail(email);
    const epochBefore = user?.revocationEpoch ?? 0;
    const valid = await verifyPassword(input.password, user?.passwordHash ?? await decoyPasswordHash());
    const agentAccount = email.endsWith(AGENT_EMAIL_DOMAIN) || (user ? await this.#isAgentUser(user.id) : false);
    if (!user || !valid || user.status !== 'active' || agentAccount) {
      await this.vault.recordAuditEvent({
        actorId: null, action: 'auth.login_failed', targetId: user?.id ?? 'unknown', meta,
      });
      await attempt.fail(user?.status === 'active' && !agentAccount ? user.id : undefined);
      unauthenticated();
    }
    // Only after the password: a stranger cannot learn who uses two-factor or burn their attempts.
    try {
      await this.totp.verify(user.id, input.code);
    } catch (error) {
      // The password was right; wrong codes have a limit of their own.
      await attempt.release();
      if (error instanceof DomainError && error.code === 'TOTP_INVALID') {
        await this.vault.recordAuditEvent({ actorId: null, action: 'auth.login_failed', targetId: user.id, meta });
      } else if (error instanceof DomainError && error.code === 'TOTP_REQUIRED') {
        // Without a later sign-in this means that someone else knows the password.
        await this.vault.recordAuditEvent({ actorId: null, action: 'auth.password_accepted', targetId: user.id, meta });
      }
      throw error;
    }
    const issued = await this.sessions.create(user.id, input.clientType, epochBefore);
    if (!issued) {
      await this.vault.recordAuditEvent({ actorId: null, action: 'auth.login_failed', targetId: user.id, meta });
      unauthenticated();
    }
    const live = await this.vault.getUser(user.id);
    if (live?.status !== 'active' || (live.revocationEpoch ?? 0) !== epochBefore) {
      await this.sessions.revoke(issued.sessionId);
      unauthenticated();
    }
    try {
      await this.vault.recordAuditEvent({ actorId: user.id, action: 'auth.login', targetId: user.id, meta });
    } catch (error) {
      await this.sessions.revoke(issued.sessionId);
      throw error;
    }
    await attempt.succeed();
    return { ...issued, user: toPublicUser(live) };
  }

  /**
   * Every session and connect code of the user ends. A web caller gets a fresh cookie so the tab that
   * changed the password stays signed in; bearer clients sign in again. Agent keys are not affected.
   */
  async changePassword(
    session: { userId: Id; via: 'cookie' | 'bearer' },
    input: { currentPassword: string; newPassword: string; code?: string },
  ): Promise<{ cookieToken?: string }> {
    await this.limiter.consume(`password:${session.userId}`, this.config.loginLimit);
    const user = await this.vault.getUser(session.userId);
    if (user?.status !== 'active') unauthenticated();
    // FORBIDDEN, not 401: the session is fine and clients must not drop it over a typo.
    if (!await verifyPassword(input.currentPassword, user.passwordHash)) throw new DomainError('FORBIDDEN');
    if (input.newPassword === input.currentPassword) throw new DomainError('INVALID_INPUT');
    await this.totp.verify(user.id, input.code);
    const { revocationEpoch } = await this.vault.changePasswordHash(
      user.id, await hashPassword(input.newPassword), { via: 'self', expectedHash: user.passwordHash },
    );
    await this.#connectCodes.revokeUser(user.id, revocationEpoch);
    await this.sessions.revokeUser(user.id, revocationEpoch);
    if (session.via !== 'cookie') return {};
    const issued = await this.sessions.create(user.id, 'web', revocationEpoch);
    return { cookieToken: issued?.cookieToken };
  }

  async refresh(refreshToken: string): Promise<IssuedTokens> {
    const result = await this.sessions.refresh(refreshToken) ?? unauthenticated();
    if (result.kind === 'replayed') {
      // A retired refresh token came back: someone holds a copy. The store already killed the session.
      await this.vault.recordAuditEvent({ actorId: null, action: 'auth.refresh_replayed', targetId: result.userId });
      unauthenticated();
    }
    const rotated = result;
    const user = await this.vault.getUser(rotated.userId);
    if (user?.status !== 'active' || (user.revocationEpoch ?? 0) !== rotated.userRevocationEpoch) {
      await this.sessions.revoke(rotated.sessionId);
      unauthenticated();
    }
    return { sessionId: rotated.sessionId, accessToken: rotated.accessToken, refreshToken: rotated.refreshToken };
  }

  async logout(session: { sessionId: Id; userId: Id }): Promise<void> {
    await this.sessions.revoke(session.sessionId);
    await this.vault.recordAuditEvent({ actorId: session.userId, action: 'auth.logout', targetId: session.userId });
  }

  /**
   * Issues a short-lived single-use connect code for pairing an extension or the phone app. It starts a
   * full session of its own, so it needs what a sign-in needs: a stolen session alone must not outlive
   * its sign-out or its maximum age this way.
   */
  async createConnectCode(actorId: Id, input: { password: string; code?: string }): Promise<{ code: string; expiresAt: string }> {
    await this.limiter.consume(`password:${actorId}`, this.config.loginLimit);
    const user = await this.vault.getUser(actorId);
    if (user?.status !== 'active') unauthenticated();
    if (!await verifyPassword(input.password, user.passwordHash)) throw new DomainError('FORBIDDEN');
    await this.totp.verify(user.id, input.code);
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
    await this.vault.recordAuditEvent({ actorId: user.id, action: 'auth.connect_code_issued', targetId: user.id });
    return { code, expiresAt: new Date(record.expiresAt).toISOString() };
  }

  /** Exchanges a single-use connect code for an extension/client Bearer + refresh token pair. */
  async exchangeConnectCode(
    code: string,
    clientIp: string,
  ): Promise<{ user: PublicUser; accessToken: string; refreshToken: string }> {
    await this.limiter.consume(`connect:${clientIp}`, this.config.loginLimit);
    const meta = auditIp(clientIp, 'connect_code');
    const record = await this.#connectCodes.consume(hashToken(code), this.now());
    if (!record) {
      await this.vault.recordAuditEvent({ actorId: null, action: 'auth.login_failed', targetId: 'unknown', meta });
      unauthenticated();
    }

    const user = await this.vault.getUser(record.userId);
    if (user?.status !== 'active' || (user.revocationEpoch ?? 0) !== record.userRevocationEpoch) {
      await this.vault.recordAuditEvent({ actorId: null, action: 'auth.login_failed', targetId: record.userId, meta });
      unauthenticated();
    }

    const issued = await this.sessions.create(user.id, 'extension', record.userRevocationEpoch);
    if (!issued) {
      await this.vault.recordAuditEvent({ actorId: null, action: 'auth.login_failed', targetId: user.id, meta });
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
      await this.vault.recordAuditEvent({ actorId: user.id, action: 'auth.login', targetId: user.id, meta });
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
      await this.#revokeInvitationsOf(actorId, userId);
      await this.#connectCodes.revokeUser(userId, epoch);
      await this.sessions.revokeUser(userId, epoch);
    }
    return toPublicUser(updated);
  }

  async setUserPermissions(actorId: Id, userId: Id, input: { canCreateProjects: boolean }): Promise<PublicUser> {
    return toPublicUser(await this.vault.setUserPermissions(actorId, userId, input));
  }

  async setUserRole(actorId: Id, userId: Id, systemRole: 'admin' | 'user'): Promise<PublicUser> {
    const updated = await this.vault.setUserRole(actorId, userId, systemRole);
    if (systemRole === 'user') await this.#revokeInvitationsOf(actorId, userId);
    return toPublicUser(updated);
  }

  /** Destroys the personal vault and memberships, then cuts every credential the user still holds. */
  async deleteUser(actorId: Id, userId: Id): Promise<void> {
    await this.vault.deleteUser(actorId, userId);
    const epoch = (await this.vault.getUser(userId))?.revocationEpoch ?? 2147483647;
    await this.#onUserDisabled(userId, epoch);
    await this.#revokeInvitationsOf(actorId, userId);
    await this.#connectCodes.revokeUser(userId, epoch);
    await this.sessions.revokeUser(userId, epoch);
    await this.totp.forget(userId);
  }
}

/** Only a well-formed IP reaches the journal; anything else (unit tests, odd proxies) is dropped. */
function auditIp(
  clientIp: string, clientType: 'web' | 'extension' | 'connect_code',
): { ip?: string; clientType: 'web' | 'extension' | 'connect_code' } {
  return /^[0-9A-Fa-f.:]{2,45}$/.test(clientIp) ? { ip: clientIp, clientType } : { clientType };
}

function approve(allowed: boolean): void {
  if (!allowed) throw new DomainError('FORBIDDEN');
}
