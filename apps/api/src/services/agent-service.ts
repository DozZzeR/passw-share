import { DomainError, makeAuditEvent } from '@passw-share/core';
import type { Id, ManagedUserStatus, User, VaultService } from '@passw-share/core';
import { hashPassword, hashToken, newId, newToken } from '../security/auth-crypto.js';
import type { AgentAccountRecord, AgentKeyRecord, AgentStore } from './agent-stores.js';
import { toPublicUser } from './auth-service.js';
import type { PublicUser } from './auth-service.js';

export const AGENT_KEY_PREFIX = 'pws_ag_';
export const AGENT_EMAIL_DOMAIN = '@agents.passwshare.local';
const DAY_MS = 24 * 60 * 60 * 1000;

export interface PublicAgent {
  id: Id;
  userId: Id;
  name: string;
  description: string;
  status: User['status'];
  createdBy: Id;
  createdAt: string;
}

export interface PublicAgentKey {
  id: Id;
  agentId: Id;
  label: string;
  prefix: string;
  expiresAt: string;
  createdAt: string;
  revokedAt: string | null;
}

export interface AgentAuthContext {
  agentId: Id;
  keyId: Id;
  userId: Id;
  user: PublicUser;
}

function isAdmin(user: User | undefined): user is User {
  return user?.status === 'active' && (user.systemRole === 'admin' || user.systemRole === 'super_admin');
}

function toPublicKey(k: AgentKeyRecord): PublicAgentKey {
  return {
    id: k.id,
    agentId: k.agentId,
    label: k.label,
    prefix: k.prefix,
    expiresAt: new Date(k.expiresAt).toISOString(),
    createdAt: new Date(k.createdAt).toISOString(),
    revokedAt: k.revokedAt !== null ? new Date(k.revokedAt).toISOString() : null,
  };
}

/**
 * Manages AI agent service accounts and their scoped, revocable SHA-256 hashed API keys.
 * Agents authenticate strictly with `pws_ag_...` Bearer keys and can never log in with passwords.
 */
export class AgentService {
  constructor(
    private readonly vault: VaultService,
    private readonly now: () => number,
    private readonly store: AgentStore,
  ) {}

  async isAgentUser(userId: Id): Promise<boolean> {
    return (await this.store.getAgentByUserId(userId)) !== null;
  }

  async createAgent(
    actorId: Id,
    input: { name: string; description?: string },
  ): Promise<PublicAgent> {
    if (!isAdmin(await this.vault.getUser(actorId))) throw new DomainError('FORBIDDEN');
    const agentId = newId();
    const syntheticEmail = `agent+${agentId}${AGENT_EMAIL_DOMAIN}`;
    // Unusable random password; agent accounts are also explicitly blocked in AuthService.login.
    const unusableHash = await hashPassword(newToken() + newToken());
    const { userId } = await this.vault.registerUser({
      email: syntheticEmail,
      name: input.name.trim(),
      passwordHash: unusableHash,
    });
    const record: AgentAccountRecord = {
      id: agentId,
      userId,
      name: input.name.trim(),
      description: input.description?.trim() ?? '',
      createdBy: actorId,
      createdAt: this.now(),
    };
    try {
      await this.store.saveAgent(record);
    } catch (error) {
      await this.vault.setUserStatus(actorId, userId, 'disabled').catch(() => undefined);
      throw error;
    }
    await this.vault.recordAuditEvent({ actorId, action: 'agent.created', targetId: agentId, meta: { userId } });
    return this.#toPublicAgent(record, 'active');
  }

  async listAgents(actorId: Id): Promise<PublicAgent[]> {
    if (!isAdmin(await this.vault.getUser(actorId))) throw new DomainError('FORBIDDEN');
    const records = await this.store.listAgents();
    const out: PublicAgent[] = [];
    for (const record of records) {
      const user = await this.vault.getUser(record.userId);
      out.push(this.#toPublicAgent(record, user?.status ?? 'disabled'));
    }
    return out;
  }

  /** Minimal active agent list for project-scoped grant pickers (caller must already hold project access authority). */
  async listActiveAgentsForPicker(): Promise<{ id: Id; agentId: Id; name: string }[]> {
    const records = await this.store.listAgents();
    const out: { id: Id; agentId: Id; name: string }[] = [];
    for (const record of records) {
      const user = await this.vault.getUser(record.userId);
      if (user?.status === 'active') {
        out.push({ id: record.userId, agentId: record.id, name: record.name });
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async setAgentStatus(
    actorId: Id,
    agentId: Id,
    status: ManagedUserStatus,
  ): Promise<PublicAgent> {
    if (!isAdmin(await this.vault.getUser(actorId))) throw new DomainError('FORBIDDEN');
    const record = await this.store.getAgent(agentId);
    if (!record) throw new DomainError('NOT_FOUND');
    // Update user status and bump persistent revocationEpoch first so pre-disable keys are immediately invalid across replicas.
    const updated = await this.vault.setUserStatus(actorId, record.userId, status);
    if (updated.status !== 'active') {
      await this.revokeAllKeysForUser(record.userId, updated.revocationEpoch!);
    }
    await this.vault.recordAuditEvent({
      actorId, action: 'agent.status_changed', targetId: agentId, meta: { status: updated.status === 'active' ? 'active' : 'disabled' },
    });
    return this.#toPublicAgent(record, updated.status);
  }

  async revokeAllKeysForUser(userId: Id, beforeEpoch: number): Promise<void> {
    const agent = await this.store.getAgentByUserId(userId);
    if (!agent) return;
    await this.store.revokeAllKeysForAgent(agent.id, this.now(), beforeEpoch);
  }

  async createKey(
    actorId: Id,
    agentId: Id,
    input: { label: string; ttlDays?: number },
  ): Promise<{ key: string; record: PublicAgentKey }> {
    if (!isAdmin(await this.vault.getUser(actorId))) throw new DomainError('FORBIDDEN');
    const agent = await this.store.getAgent(agentId);
    if (!agent) throw new DomainError('NOT_FOUND');
    if (!await this.vault.canManageAgentCredentials(actorId, agent.userId)) {
      throw new DomainError('FORBIDDEN');
    }
    const user = await this.vault.getUser(agent.userId);
    if (user?.status !== 'active') throw new DomainError('CONFLICT');
    const epochBefore = user.revocationEpoch ?? 0;

    const ttlDays = Math.min(365, Math.max(1, Math.round(input.ttlDays ?? 30)));
    const rawKey = `${AGENT_KEY_PREFIX}${newToken()}`;
    const nowMs = this.now();
    const keyRecord: AgentKeyRecord = {
      id: newId(),
      agentId: agent.id,
      label: input.label.trim(),
      prefix: rawKey.slice(0, AGENT_KEY_PREFIX.length + 6),
      expiresAt: nowMs + ttlDays * DAY_MS,
      createdAt: nowMs,
      revokedAt: null,
      userRevocationEpoch: epochBefore,
    };
    const saved = await this.store.saveKeyIfActive(
      hashToken(rawKey),
      keyRecord,
      this.#keyEvent(actorId, agentId, keyRecord.id, 'agent.key_issued'),
      async () => {
        const live = await this.vault.getUser(agent.userId);
        return live?.status === 'active' && (live.revocationEpoch ?? 0) === epochBefore;
      },
      epochBefore,
    );
    if (!saved) throw new DomainError('CONFLICT');

    // Re-check persistent revocation epoch, live status, and actor privilege dominance to close concurrent races.
    const live = await this.vault.getUser(agent.userId);
    if (live?.status !== 'active' || (live.revocationEpoch ?? 0) !== epochBefore) {
      await this.#revokeKey(actorId, agent.id, keyRecord.id);
      throw new DomainError('CONFLICT');
    }
    if (!await this.vault.canManageAgentCredentials(actorId, agent.userId)) {
      await this.#revokeKey(actorId, agent.id, keyRecord.id);
      throw new DomainError('FORBIDDEN');
    }

    const publicKey = toPublicKey(keyRecord);
    await this.vault.recordAuditEvent({
      actorId, action: 'agent.key_created', targetId: agent.id,
      meta: { keyId: keyRecord.id, expiresAt: publicKey.expiresAt },
    });
    return { key: rawKey, record: publicKey };
  }

  async listKeys(actorId: Id, agentId: Id): Promise<PublicAgentKey[]> {
    if (!isAdmin(await this.vault.getUser(actorId))) throw new DomainError('FORBIDDEN');
    const agent = await this.store.getAgent(agentId);
    if (!agent) throw new DomainError('NOT_FOUND');
    return (await this.store.listKeys(agentId)).map(toPublicKey);
  }

  async revokeKey(actorId: Id, agentId: Id, keyId: Id): Promise<{ revoked: boolean }> {
    if (!isAdmin(await this.vault.getUser(actorId))) throw new DomainError('FORBIDDEN');
    const agent = await this.store.getAgent(agentId);
    if (!agent) throw new DomainError('NOT_FOUND');
    const revoked = await this.#revokeKey(actorId, agentId, keyId);
    if (revoked) await this.vault.recordAuditEvent({ actorId, action: 'agent.key_revoked', targetId: agentId, meta: { keyId } });
    return { revoked };
  }

  /** Resolves an `pws_ag_...` API key on every request and re-checks live user status and revocation epoch. */
  async authenticateKey(rawKey: string): Promise<AgentAuthContext | null> {
    if (!rawKey.startsWith(AGENT_KEY_PREFIX)) return null;
    const found = await this.store.findKeyByHash(hashToken(rawKey));
    if (!found || found.revokedAt !== null || found.expiresAt <= this.now()) return null;
    const user = await this.vault.getUser(found.userId);
    if (user?.status !== 'active' || (user.revocationEpoch ?? 0) !== found.userRevocationEpoch) return null;
    return {
      agentId: found.agentId,
      keyId: found.id,
      userId: user.id,
      user: toPublicUser(user),
    };
  }

  #keyEvent(actorId: Id, agentId: Id, keyId: Id, action: 'agent.key_issued' | 'agent.key_revoked') {
    return makeAuditEvent({
      id: newId(), occurredAt: new Date(this.now()).toISOString(), actorId, action, targetId: keyId, meta: { agentId },
    });
  }

  #revokeKey(actorId: Id, agentId: Id, keyId: Id) {
    return this.store.revokeKey(agentId, keyId, this.now(), this.#keyEvent(actorId, agentId, keyId, 'agent.key_revoked'));
  }

  #toPublicAgent(record: AgentAccountRecord, status: User['status']): PublicAgent {
    return {
      id: record.id,
      userId: record.userId,
      name: record.name,
      description: record.description,
      status,
      createdBy: record.createdBy,
      createdAt: new Date(record.createdAt).toISOString(),
    };
  }
}
