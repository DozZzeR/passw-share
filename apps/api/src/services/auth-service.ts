import { DomainError } from '@passw-share/core';
import type { Id, ManagedUserStatus, User, VaultService } from '@passw-share/core';
import type { ApiConfig } from '../config.js';
import { decoyPasswordHash, hashPassword, hashToken, newId, newToken, verifyPassword } from '../security/auth-crypto.js';
import type { RateLimiter } from './rate-limiter.js';
import type { ClientType, CredentialKind, IssuedTokens, SessionInfo, SessionService } from './session-service.js';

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

interface Invite {
  id: Id;
  email: string;
  expiresAt: number;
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
  /** Invite digest → invite; plaintext invite tokens are never stored. */
  readonly #invites = new Map<string, Invite>();

  constructor(
    private readonly vault: VaultService,
    private readonly sessions: SessionService,
    private readonly limiter: RateLimiter,
    private readonly config: ApiConfig,
    private readonly now: () => number = Date.now,
  ) {}

  async invite(actorId: Id, email: string): Promise<{ inviteToken: string; expiresAt: string }> {
    approve(isAdmin(await this.vault.getUser(actorId)));
    if (await this.vault.getUserByEmail(email)) throw new DomainError('DUPLICATE_EMAIL');
    const inviteToken = newToken();
    const invite: Invite = {
      id: newId(), email: email.trim().toLowerCase(), expiresAt: this.now() + this.config.inviteTtlMs,
    };
    this.#invites.set(hashToken(inviteToken), invite);
    await this.vault.recordAuditEvent({ actorId, action: 'user.invited', targetId: invite.id });
    return { inviteToken, expiresAt: new Date(invite.expiresAt).toISOString() };
  }

  async register(input: { inviteToken: string; name: string; password: string }): Promise<{ userId: Id }> {
    const digest = hashToken(input.inviteToken);
    const invite = this.#claimInvite(digest);
    try {
      const passwordHash = await hashPassword(input.password);
      const { userId } = await this.vault.registerUser({ email: invite.email, name: input.name, passwordHash });
      return { userId };
    } catch (error) {
      // Registration did not happen, so the single-use invite stays usable.
      const dup = error instanceof DomainError && error.code === 'DUPLICATE_EMAIL';
      if (!dup && invite.expiresAt > this.now()) this.#invites.set(digest, invite);
      throw error;
    }
  }

  async login(
    input: { email: string; password: string; clientType: ClientType }, clientIp: string,
  ): Promise<IssuedTokens & { user: PublicUser }> {
    const email = input.email.trim().toLowerCase();
    this.limiter.consume(`login:${clientIp}:${email}`, this.config.loginLimit);
    const user = await this.vault.getUserByEmail(email);
    const valid = await verifyPassword(input.password, user?.passwordHash ?? await decoyPasswordHash());
    if (!user || !valid || user.status !== 'active') {
      await this.vault.recordAuditEvent({ actorId: null, action: 'auth.login_failed', targetId: user?.id ?? 'unknown' });
      unauthenticated();
    }
    await this.vault.recordAuditEvent({ actorId: user.id, action: 'auth.login', targetId: user.id });
    return { ...this.sessions.create(user.id, input.clientType), user: toPublicUser(user) };
  }

  async refresh(refreshToken: string): Promise<IssuedTokens> {
    const rotated = this.sessions.refresh(refreshToken) ?? unauthenticated();
    const user = await this.vault.getUser(rotated.userId);
    if (user?.status !== 'active') {
      this.sessions.revoke(rotated.sessionId);
      unauthenticated();
    }
    return { sessionId: rotated.sessionId, accessToken: rotated.accessToken, refreshToken: rotated.refreshToken };
  }

  logout(sessionId: Id): void {
    this.sessions.revoke(sessionId);
  }

  /** Resolves a credential and re-checks the user's live status on every request. */
  async authenticate(token: string, kind: CredentialKind): Promise<AuthContext | null> {
    const session = this.sessions.authenticate(token, kind);
    if (!session) return null;
    const user = await this.vault.getUser(session.userId);
    if (user?.status !== 'active') {
      this.sessions.revoke(session.sessionId);
      return null;
    }
    return { ...session, user: toPublicUser(user) };
  }

  async setUserStatus(actorId: Id, userId: Id, status: ManagedUserStatus): Promise<PublicUser> {
    const updated = await this.vault.setUserStatus(actorId, userId, status);
    if (updated.status !== 'active') this.sessions.revokeUser(userId);
    return toPublicUser(updated);
  }

  /** Synchronous check-and-delete: two concurrent registrations can never both claim it. */
  #claimInvite(digest: string): Invite {
    const invite = this.#invites.get(digest);
    this.#invites.delete(digest);
    if (!invite || invite.expiresAt <= this.now()) throw new DomainError('INVALID_INPUT');
    return invite;
  }
}

function approve(allowed: boolean): void {
  if (!allowed) throw new DomainError('FORBIDDEN');
}
