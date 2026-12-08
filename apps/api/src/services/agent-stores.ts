import type { AuditEvent, Id } from '@passw-share/core';

export interface AgentAccountRecord {
  id: Id;
  userId: Id;
  name: string;
  description: string;
  createdBy: Id;
  createdAt: number;
}

export interface AgentKeyRecord {
  id: Id;
  agentId: Id;
  label: string;
  prefix: string;
  expiresAt: number;
  createdAt: number;
  revokedAt: number | null;
  userRevocationEpoch: number;
}

export interface AgentKeyLookup extends AgentKeyRecord {
  userId: Id;
}

export interface AgentStore {
  saveAgent(agent: AgentAccountRecord): Promise<void>;
  getAgent(agentId: Id): Promise<AgentAccountRecord | null>;
  getAgentByUserId(userId: Id): Promise<AgentAccountRecord | null>;
  listAgents(): Promise<AgentAccountRecord[]>;
  saveKeyIfActive(
    keyHash: string,
    key: AgentKeyRecord,
    event: AuditEvent,
    isUserActive: () => Promise<boolean>,
    expectedEpoch?: number,
  ): Promise<boolean>;
  findKeyByHash(keyHash: string): Promise<AgentKeyLookup | null>;
  listKeys(agentId: Id): Promise<AgentKeyRecord[]>;
  revokeKey(agentId: Id, keyId: Id, revokedAt: number, event: AuditEvent): Promise<boolean>;
  revokeAllKeysForAgent(agentId: Id, revokedAt: number, beforeEpoch: number): Promise<void>;
}

/** In-memory store for AI agent accounts and SHA-256 hashed API keys. */
export class InMemoryAgentStore implements AgentStore {
  constructor(private readonly appendAudit: (event: AuditEvent) => Promise<void>) {}

  readonly #agents = new Map<Id, AgentAccountRecord>();
  readonly #byUserId = new Map<Id, AgentAccountRecord>();
  readonly #keys = new Map<string, AgentKeyRecord>();

  async saveAgent(agent: AgentAccountRecord): Promise<void> {
    this.#agents.set(agent.id, { ...agent });
    this.#byUserId.set(agent.userId, { ...agent });
  }

  async getAgent(agentId: Id): Promise<AgentAccountRecord | null> {
    const found = this.#agents.get(agentId);
    return found ? { ...found } : null;
  }

  async getAgentByUserId(userId: Id): Promise<AgentAccountRecord | null> {
    const found = this.#byUserId.get(userId);
    return found ? { ...found } : null;
  }

  async listAgents(): Promise<AgentAccountRecord[]> {
    return [...this.#agents.values()]
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((a) => ({ ...a }));
  }

  async saveKeyIfActive(keyHash: string, key: AgentKeyRecord, event: AuditEvent, isUserActive: () => Promise<boolean>): Promise<boolean> {
    if (!await isUserActive()) return false;
    await this.appendAudit(event);
    this.#keys.set(keyHash, { ...key });
    return true;
  }

  async findKeyByHash(keyHash: string): Promise<AgentKeyLookup | null> {
    const key = this.#keys.get(keyHash);
    if (!key) return null;
    const agent = this.#agents.get(key.agentId);
    if (!agent) return null;
    return { ...key, userId: agent.userId };
  }

  async listKeys(agentId: Id): Promise<AgentKeyRecord[]> {
    return [...this.#keys.values()]
      .filter((k) => k.agentId === agentId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((k) => ({ ...k }));
  }

  async revokeKey(agentId: Id, keyId: Id, revokedAt: number, event: AuditEvent): Promise<boolean> {
    for (const key of this.#keys.values()) {
      if (key.agentId === agentId && key.id === keyId && key.revokedAt === null) {
        key.revokedAt = revokedAt;
        try {
          await this.appendAudit(event);
        } catch (error) {
          key.revokedAt = null;
          throw error;
        }
        return true;
      }
    }
    return false;
  }

  async revokeAllKeysForAgent(agentId: Id, revokedAt: number, beforeEpoch: number): Promise<void> {
    for (const key of this.#keys.values()) {
      if (key.agentId === agentId && key.revokedAt === null && key.userRevocationEpoch < beforeEpoch) {
        key.revokedAt = revokedAt;
      }
    }
  }
}
