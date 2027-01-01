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
  /** The one project it belongs to; null once that project is deleted. */
  projectId: Id | null;
  projectName?: string;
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
  /** False once revoked, expired, or voided by disabling the agent or handing the project over. */
  usable: boolean;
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

function toPublicKey(k: AgentKeyRecord, agent: User, now: number): PublicAgentKey {
  return {
    id: k.id,
    agentId: k.agentId,
    label: k.label,
    prefix: k.prefix,
    expiresAt: new Date(k.expiresAt).toISOString(),
    createdAt: new Date(k.createdAt).toISOString(),
    revokedAt: k.revokedAt !== null ? new Date(k.revokedAt).toISOString() : null,
    usable: k.revokedAt === null && k.expiresAt > now && agent.status === 'active' &&
      k.userRevocationEpoch === (agent.revocationEpoch ?? 0),
  };
}

/**
 * Manages AI agent service accounts and their scoped, revocable SHA-256 hashed API keys.
 * An agent belongs to one project, and only that project's admin creates it and issues its keys;
 * server admins see the list and can switch an agent off.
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

  async createAgent(actorId: Id, projectId: Id, input: { name: string; description?: string }): Promise<PublicAgent> {
    await this.#requireProjectAdmin(actorId, projectId);
    const agentId = newId();
    // Unusable random password; agent accounts are also explicitly blocked in AuthService.login.
    const unusableHash = await hashPassword(newToken() + newToken());
    const user = await this.vault.registerAgent(actorId, projectId, {
      email: `agent+${agentId}${AGENT_EMAIL_DOMAIN}`, name: input.name.trim(), passwordHash: unusableHash,
    });
    const record: AgentAccountRecord = {
      id: agentId,
      userId: user.id,
      name: input.name.trim(),
      description: input.description?.trim() ?? '',
      createdBy: actorId,
      createdAt: this.now(),
    };
    try {
      await this.store.saveAgent(record);
    } catch (error) {
      await this.vault.setUserStatus(actorId, user.id, 'disabled').catch(() => undefined);
      throw error;
    }
    await this.vault.recordAuditEvent({ actorId, action: 'agent.created', targetId: agentId, meta: { userId: user.id } });
    return this.#toPublicAgent(record, user);
  }

  /** Every agent on the server, for its admins: names and projects, never what an agent may read. */
  async listAgents(actorId: Id): Promise<PublicAgent[]> {
    if (!isAdmin(await this.vault.getUser(actorId))) throw new DomainError('FORBIDDEN');
    const names = new Map((await this.vault.listManagedProjects(actorId)).map((project) => [project.id, project.name]));
    return (await this.#agents()).map((agent) => {
      const projectName = agent.projectId === null ? undefined : names.get(agent.projectId);
      return projectName === undefined ? agent : { ...agent, projectName };
    });
  }

  async listProjectAgents(actorId: Id, projectId: Id): Promise<PublicAgent[]> {
    await this.#requireProjectAdmin(actorId, projectId);
    return (await this.#agents()).filter((agent) => agent.projectId === projectId);
  }

  /** Names of a project's agents for its grant list (caller must already hold project access authority). */
  async listActiveAgents(projectId: Id): Promise<{ id: Id; agentId: Id; name: string }[]> {
    return (await this.#agents())
      .filter((agent) => agent.projectId === projectId && agent.status === 'active')
      .map(({ id, userId, name }) => ({ id: userId, agentId: id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The project's admin switches its agent on and off; without `projectId` a server admin may only disable. */
  async setAgentStatus(actorId: Id, agentId: Id, status: ManagedUserStatus, projectId?: Id): Promise<PublicAgent> {
    let record: AgentAccountRecord | null;
    if (projectId === undefined) {
      if (!isAdmin(await this.vault.getUser(actorId)) || status !== 'disabled') throw new DomainError('FORBIDDEN');
      record = await this.store.getAgent(agentId);
      if (!record) throw new DomainError('NOT_FOUND');
    } else {
      record = (await this.#projectAgent(actorId, projectId, agentId)).agent;
    }
    // Update user status and bump persistent revocationEpoch first so pre-disable keys are immediately invalid across replicas.
    const updated = await this.vault.setUserStatus(actorId, record.userId, status);
    if (updated.status !== 'active') {
      await this.revokeAllKeysForUser(record.userId, updated.revocationEpoch!);
    }
    await this.vault.recordAuditEvent({
      actorId, action: 'agent.status_changed', targetId: agentId, meta: { status: updated.status === 'active' ? 'active' : 'disabled' },
    });
    return this.#toPublicAgent(record, updated);
  }

  async revokeAllKeysForUser(userId: Id, beforeEpoch: number): Promise<void> {
    const agent = await this.store.getAgentByUserId(userId);
    if (!agent) return;
    await this.store.revokeAllKeysForAgent(agent.id, this.now(), beforeEpoch);
  }

  async createKey(
    actorId: Id,
    projectId: Id,
    agentId: Id,
    input: { label: string; ttlDays?: number },
  ): Promise<{ key: string; record: PublicAgentKey }> {
    const { agent, user } = await this.#projectAgent(actorId, projectId, agentId);
    if (user.status !== 'active') throw new DomainError('CONFLICT');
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

    // Re-check persistent revocation epoch, live status, and the actor's role to close concurrent races.
    const live = await this.vault.getUser(agent.userId);
    if (live?.status !== 'active' || (live.revocationEpoch ?? 0) !== epochBefore) {
      await this.#revokeKey(actorId, agent.id, keyRecord.id);
      throw new DomainError('CONFLICT');
    }
    if (!await this.vault.canManageAgents(actorId, projectId)) {
      await this.#revokeKey(actorId, agent.id, keyRecord.id);
      throw new DomainError('FORBIDDEN');
    }

    const publicKey = toPublicKey(keyRecord, live, this.now());
    await this.vault.recordAuditEvent({
      actorId, action: 'agent.key_created', targetId: agent.id,
      meta: { keyId: keyRecord.id, expiresAt: publicKey.expiresAt },
    });
    return { key: rawKey, record: publicKey };
  }

  async listKeys(actorId: Id, projectId: Id, agentId: Id): Promise<PublicAgentKey[]> {
    const { user } = await this.#projectAgent(actorId, projectId, agentId);
    return (await this.store.listKeys(agentId)).map((key) => toPublicKey(key, user, this.now()));
  }

  async revokeKey(actorId: Id, projectId: Id, agentId: Id, keyId: Id): Promise<{ revoked: boolean }> {
    await this.#projectAgent(actorId, projectId, agentId);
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

  async #requireProjectAdmin(actorId: Id, projectId: Id): Promise<void> {
    if (!await this.vault.canManageAgents(actorId, projectId)) throw new DomainError('FORBIDDEN');
  }

  /** One of the project's own agents, for its admin; an agent of another project is not found. */
  async #projectAgent(actorId: Id, projectId: Id, agentId: Id): Promise<{ agent: AgentAccountRecord; user: User }> {
    await this.#requireProjectAdmin(actorId, projectId);
    const agent = await this.store.getAgent(agentId);
    const user = agent && await this.vault.getUser(agent.userId);
    if (!agent || !user || user.agentProjectId !== projectId) throw new DomainError('NOT_FOUND');
    return { agent, user };
  }

  async #agents(): Promise<PublicAgent[]> {
    const out: PublicAgent[] = [];
    for (const record of await this.store.listAgents()) {
      out.push(this.#toPublicAgent(record, await this.vault.getUser(record.userId)));
    }
    return out;
  }

  #keyEvent(actorId: Id, agentId: Id, keyId: Id, action: 'agent.key_issued' | 'agent.key_revoked') {
    return makeAuditEvent({
      id: newId(), occurredAt: new Date(this.now()).toISOString(), actorId, action, targetId: keyId, meta: { agentId },
    });
  }

  #revokeKey(actorId: Id, agentId: Id, keyId: Id) {
    return this.store.revokeKey(agentId, keyId, this.now(), this.#keyEvent(actorId, agentId, keyId, 'agent.key_revoked'));
  }

  #toPublicAgent(record: AgentAccountRecord, user: User | undefined): PublicAgent {
    return {
      id: record.id,
      userId: record.userId,
      name: record.name,
      description: record.description,
      status: user?.status ?? 'disabled',
      projectId: user?.agentProjectId ?? null,
      createdBy: record.createdBy,
      createdAt: new Date(record.createdAt).toISOString(),
    };
  }
}
