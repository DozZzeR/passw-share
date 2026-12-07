import type { AuditEvent, Id } from '@passw-share/core';
import type { Pool } from 'pg';
import type {
  AgentAccountRecord, AgentKeyLookup, AgentKeyRecord, AgentStore,
} from '../services/agent-stores.js';

interface AgentRow {
  id: string;
  user_id: string;
  name: string;
  description: string;
  created_by: string;
  created_at: string;
}

interface KeyRow {
  id: string;
  agent_id: string;
  label: string;
  prefix: string;
  expires_at: string;
  created_at: string;
  revoked_at: string | null;
  user_revocation_epoch: number;
}

interface KeyLookupRow extends KeyRow {
  user_id: string;
}

function toAgent(row: AgentRow): AgentAccountRecord {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    description: row.description,
    createdBy: row.created_by,
    createdAt: Number(row.created_at),
  };
}

function toKey(row: KeyRow): AgentKeyRecord {
  return {
    id: row.id,
    agentId: row.agent_id,
    label: row.label,
    prefix: row.prefix,
    expiresAt: Number(row.expires_at),
    createdAt: Number(row.created_at),
    revokedAt: row.revoked_at !== null ? Number(row.revoked_at) : null,
    userRevocationEpoch: row.user_revocation_epoch,
  };
}

/** PostgreSQL store for AI agent accounts and SHA-256 hashed API keys. */
export class PostgresAgentStore implements AgentStore {
  constructor(private readonly pool: Pool) {}

  async saveAgent(agent: AgentAccountRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO agent_accounts (id, user_id, name, description, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [agent.id, agent.userId, agent.name, agent.description, agent.createdBy, agent.createdAt],
    );
  }

  async getAgent(agentId: Id): Promise<AgentAccountRecord | null> {
    const res = await this.pool.query<AgentRow>(
      'SELECT id, user_id, name, description, created_by, created_at FROM agent_accounts WHERE id = $1',
      [agentId],
    );
    return res.rows[0] ? toAgent(res.rows[0]) : null;
  }

  async getAgentByUserId(userId: Id): Promise<AgentAccountRecord | null> {
    const res = await this.pool.query<AgentRow>(
      'SELECT id, user_id, name, description, created_by, created_at FROM agent_accounts WHERE user_id = $1',
      [userId],
    );
    return res.rows[0] ? toAgent(res.rows[0]) : null;
  }

  async listAgents(): Promise<AgentAccountRecord[]> {
    const res = await this.pool.query<AgentRow>(
      'SELECT id, user_id, name, description, created_by, created_at FROM agent_accounts ORDER BY created_at ASC',
    );
    return res.rows.map(toAgent);
  }

  async saveKeyIfActive(
    keyHash: string,
    key: AgentKeyRecord,
    event: AuditEvent,
    _isUserActive?: () => Promise<boolean>,
    expectedEpoch?: number,
  ): Promise<boolean> {
    const client = await this.pool.connect();
    let broken = false;
    try {
      await client.query('BEGIN');
      // Lock the agent and user rows so concurrent disable/enable strictly serializes with key issuance across replicas.
      const found = await client.query<{ status: string; revocation_epoch: number }>(
        `SELECT u.status, u.revocation_epoch
         FROM agent_accounts a
         JOIN users u ON u.id = a.user_id
         WHERE a.id = $1
         FOR UPDATE OF a, u`,
        [key.agentId],
      );
      const userRow = found.rows[0];
      if (!userRow || userRow.status !== 'active' ||
          (expectedEpoch !== undefined && userRow.revocation_epoch !== expectedEpoch)) {
        await client.query('ROLLBACK');
        return false;
      }
      await client.query(
        `INSERT INTO agent_keys (key_hash, id, agent_id, label, prefix, expires_at, created_at, revoked_at, user_revocation_epoch)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [keyHash, key.id, key.agentId, key.label, key.prefix, key.expiresAt, key.createdAt, key.revokedAt, userRow.revocation_epoch],
      );
      await client.query(`
        INSERT INTO audit_logs (id, occurred_at, actor_id, action, target_type, target_id, meta)
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
      `, [event.id, event.occurredAt, event.actorId, event.action, event.targetType, event.targetId, JSON.stringify(event.meta)]);
      await client.query('COMMIT');
      return true;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        broken = true;
      }
      throw error;
    } finally {
      client.release(broken);
    }
  }

  async findKeyByHash(keyHash: string): Promise<AgentKeyLookup | null> {
    const res = await this.pool.query<KeyLookupRow>(
      `SELECT k.id, k.agent_id, k.label, k.prefix, k.expires_at, k.created_at, k.revoked_at,
              k.user_revocation_epoch, a.user_id
       FROM agent_keys k
       JOIN agent_accounts a ON a.id = k.agent_id
       WHERE k.key_hash = $1`,
      [keyHash],
    );
    const row = res.rows[0];
    return row ? { ...toKey(row), userId: row.user_id } : null;
  }

  async listKeys(agentId: Id): Promise<AgentKeyRecord[]> {
    const res = await this.pool.query<KeyRow>(
      `SELECT id, agent_id, label, prefix, expires_at, created_at, revoked_at, user_revocation_epoch
       FROM agent_keys WHERE agent_id = $1 ORDER BY created_at DESC`,
      [agentId],
    );
    return res.rows.map(toKey);
  }

  async revokeKey(agentId: Id, keyId: Id, revokedAt: number, event: AuditEvent): Promise<boolean> {
    const res = await this.pool.query(
      `WITH revoked AS (
        UPDATE agent_keys SET revoked_at = $3 WHERE agent_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING id
      )
      INSERT INTO audit_logs (id, occurred_at, actor_id, action, target_type, target_id, meta)
      SELECT $4, $5, $6, $7, $8, revoked.id, $9::jsonb FROM revoked`,
      [agentId, keyId, revokedAt, event.id, event.occurredAt, event.actorId, event.action, event.targetType, JSON.stringify(event.meta)],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async revokeAllKeysForAgent(agentId: Id, revokedAt: number, beforeEpoch: number): Promise<void> {
    const client = await this.pool.connect();
    let broken = false;
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT a.id FROM agent_accounts a JOIN users u ON u.id = a.user_id
         WHERE a.id = $1 FOR UPDATE OF a, u`,
        [agentId],
      );
      await client.query(
        'UPDATE agent_keys SET revoked_at = $2 WHERE agent_id = $1 AND revoked_at IS NULL AND user_revocation_epoch < $3',
        [agentId, revokedAt, beforeEpoch],
      );
      await client.query('COMMIT');
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        broken = true;
      }
      throw error;
    } finally {
      client.release(broken);
    }
  }
}
