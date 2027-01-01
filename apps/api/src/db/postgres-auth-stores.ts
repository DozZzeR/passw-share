import { DomainError } from '@passw-share/core';
import type { Id } from '@passw-share/core';
import type { Pool, PoolClient } from 'pg';
import type { ApiConfig } from '../config.js';
import { hashToken, newId, newToken } from '../security/auth-crypto.js';
import type {
  ClientType, ConnectCodeRecord, ConnectCodeStore, CredentialKind, InviteRecord, InviteStore, IssuedTokens,
  RefreshResult, SessionInfo, SessionStore,
} from '../services/auth-stores.js';
import type { PostgresVaultStore } from './postgres-vault-store.js';

interface InviteRow {
  id: string;
  email: string;
  expires_at: string;
  invited_by: string | null;
  invited_at: Date | null;
}

interface SessionAuthRow {
  session_id: string;
  user_id: string;
  user_revocation_epoch: number;
  token_expires_at: string;
}

interface RefreshRow {
  session_id: string;
  user_id: string;
  user_revocation_epoch: number;
  kind: CredentialKind | 'refresh';
  token_expires_at: string;
  session_expires_at: string;
  retired_at: string | null;
}

function toInvite(row: InviteRow): InviteRecord {
  return {
    id: row.id, email: row.email, expiresAt: Number(row.expires_at),
    ...(row.invited_by && row.invited_at ? { invitedBy: row.invited_by, invitedAt: row.invited_at.toISOString() } : {}),
  };
}

/**
 * PostgreSQL single-use invitation store.
 * Consumes the invitation inside the exact same REPEATABLE READ transaction as user creation,
 * so a process crash before commit rolls back the invite deletion automatically.
 */
export class PostgresInviteStore implements InviteStore {
  constructor(private readonly pool: Pool, private readonly vaultStore: PostgresVaultStore) {}

  async save(tokenHash: string, invite: InviteRecord): Promise<void> {
    await this.pool.query(
      'INSERT INTO invitations (token_hash, id, email, expires_at, invited_by, invited_at) VALUES ($1, $2, $3, $4, $5, $6)',
      [tokenHash, invite.id, invite.email, invite.expiresAt, invite.invitedBy ?? null, invite.invitedAt ?? null],
    );
  }

  async peek(tokenHash: string, nowMs: number): Promise<InviteRecord | null> {
    const result = await this.pool.query<InviteRow>(
      'SELECT id, email, expires_at, invited_by, invited_at FROM invitations WHERE token_hash = $1 AND expires_at > $2',
      [tokenHash, nowMs],
    );
    const row = result.rows[0];
    return row ? toInvite(row) : null;
  }

  async consumeAndRun<T>(tokenHash: string, nowMs: number, run: (invite: InviteRecord) => Promise<T>): Promise<T> {
    const preview = await this.peek(tokenHash, nowMs);
    if (!preview) throw new DomainError('INVALID_INPUT');
    const normalizedEmail = preview.email.trim().toLowerCase();
    return this.vaultStore.withLocks(['system:bootstrap', `email:${normalizedEmail}`], async () => {
      const client = this.vaultStore.activeClient();
      if (!client) throw new DomainError('STORAGE_FAILURE');
      const result = await client.query<InviteRow>(
        'DELETE FROM invitations WHERE token_hash = $1 RETURNING id, email, expires_at, invited_by, invited_at',
        [tokenHash],
      );
      const row = result.rows[0];
      if (!row || Number(row.expires_at) <= nowMs) throw new DomainError('INVALID_INPUT');
      return run(toInvite(row));
    });
  }

  async listActive(nowMs: number): Promise<InviteRecord[]> {
    const { rows } = await this.pool.query<InviteRow>(
      'SELECT id, email, expires_at, invited_by, invited_at FROM invitations WHERE expires_at > $1 ORDER BY expires_at', [nowMs],
    );
    return rows.map(toInvite);
  }

  async remove(id: Id): Promise<InviteRecord | null> {
    return (await this.#delete('id', id))[0] ?? null;
  }

  async removeByInviter(userId: Id): Promise<InviteRecord[]> {
    return this.#delete('invited_by', userId);
  }

  async #delete(column: 'id' | 'invited_by', value: string): Promise<InviteRecord[]> {
    const { rows } = await this.pool.query<InviteRow>(
      `DELETE FROM invitations WHERE ${column} = $1 RETURNING id, email, expires_at, invited_by, invited_at`, [value],
    );
    return rows.map(toInvite);
  }
}

const SLIDE_STEP_MS = 60 * 1000;

/**
 * PostgreSQL session store storing only SHA-256 token digests.
 * Refresh rotation locks the token and session rows (FOR UPDATE) so concurrent refreshes
 * serialize and replay of any retired token immediately revokes the whole session.
 */
export class PostgresSessionStore implements SessionStore {
  constructor(
    private readonly pool: Pool,
    private readonly config: ApiConfig,
    private readonly now: () => number = Date.now,
  ) {}

  async create(userId: Id, clientType: ClientType, expectedEpoch?: number): Promise<IssuedTokens | null> {
    const nowMs = this.now();
    const sessionId = newId();
    const client = await this.pool.connect();
    let broken = false;
    try {
      await client.query('BEGIN');
      // Lock the user row so concurrent disable/enable strictly serializes with session creation across replicas.
      const userRes = await client.query<{ status: string; revocation_epoch: number }>(
        'SELECT status, revocation_epoch FROM users WHERE id = $1 FOR UPDATE',
        [userId],
      );
      const userRow = userRes.rows[0];
      if (!userRow || userRow.status !== 'active' ||
          (expectedEpoch !== undefined && userRow.revocation_epoch !== expectedEpoch)) {
        await client.query('ROLLBACK');
        return null;
      }
      await client.query(
        'INSERT INTO sessions (id, user_id, expires_at, user_revocation_epoch) VALUES ($1, $2, $3, $4)',
        [sessionId, userId, nowMs + this.config.sessionMaxMs, userRow.revocation_epoch],
      );
      const tokens: IssuedTokens = { sessionId };
      if (clientType === 'web') {
        tokens.cookieToken = await this.#issue(client, sessionId, 'cookie', nowMs + this.config.sessionTtlMs);
      } else {
        tokens.accessToken = await this.#issue(client, sessionId, 'access', nowMs + this.config.accessTokenTtlMs);
        tokens.refreshToken = await this.#issue(client, sessionId, 'refresh', nowMs + this.config.refreshTokenTtlMs);
      }
      await client.query('COMMIT');
      return tokens;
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

  async authenticate(token: string, kind: CredentialKind): Promise<SessionInfo | null> {
    const nowMs = this.now();
    const result = await this.pool.query<SessionAuthRow>(`
      SELECT s.id AS session_id, s.user_id, s.user_revocation_epoch, t.expires_at AS token_expires_at
      FROM session_tokens t
      JOIN sessions s ON s.id = t.session_id
      WHERE t.token_hash = $1
        AND t.kind = $2
        AND t.retired_at IS NULL
        AND t.expires_at > $3
        AND s.expires_at > $3
    `, [hashToken(token), kind, nowMs]);
    const row = result.rows[0];
    if (!row) return null;
    // Web sessions slide. Written at most once a minute, not on every request.
    const slid = nowMs + this.config.sessionTtlMs;
    if (kind === 'cookie' && slid - Number(row.token_expires_at) >= SLIDE_STEP_MS) {
      await this.pool.query(
        'UPDATE session_tokens SET expires_at = $2 WHERE token_hash = $1 AND expires_at < $2', [hashToken(token), slid],
      );
    }
    return { sessionId: row.session_id, userId: row.user_id, userRevocationEpoch: row.user_revocation_epoch };
  }

  async refresh(refreshToken: string): Promise<RefreshResult | null> {
    const digest = hashToken(refreshToken);
    const nowMs = this.now();
    const client = await this.pool.connect();
    let broken = false;
    try {
      await client.query('BEGIN');
      const found = await client.query<RefreshRow>(`
        SELECT s.id AS session_id, s.user_id, s.user_revocation_epoch, t.kind,
               t.expires_at AS token_expires_at, s.expires_at AS session_expires_at, t.retired_at
        FROM session_tokens t
        JOIN sessions s ON s.id = t.session_id
        WHERE t.token_hash = $1
        FOR UPDATE OF t, s
      `, [digest]);
      const row = found.rows[0];
      if (!row || row.kind !== 'refresh') {
        await client.query('ROLLBACK');
        return null;
      }
      if (row.retired_at !== null) {
        // Replay detected: revoke the entire session immediately.
        await client.query('DELETE FROM sessions WHERE id = $1', [row.session_id]);
        await client.query('COMMIT');
        return { kind: 'replayed', userId: row.user_id };
      }
      if (Number(row.token_expires_at) <= nowMs || Number(row.session_expires_at) <= nowMs) {
        await client.query('ROLLBACK');
        return null;
      }

      await client.query('UPDATE session_tokens SET retired_at = $2 WHERE token_hash = $1', [digest, nowMs]);
      await client.query("DELETE FROM session_tokens WHERE session_id = $1 AND kind = 'access'", [row.session_id]);
      const accessToken = await this.#issue(client, row.session_id, 'access', nowMs + this.config.accessTokenTtlMs);
      const nextRefresh = await this.#issue(client, row.session_id, 'refresh', nowMs + this.config.refreshTokenTtlMs);
      await client.query('COMMIT');
      return {
        kind: 'rotated',
        sessionId: row.session_id,
        userId: row.user_id,
        userRevocationEpoch: row.user_revocation_epoch,
        accessToken,
        refreshToken: nextRefresh,
      };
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

  async revoke(sessionId: Id): Promise<void> {
    await this.pool.query('DELETE FROM sessions WHERE id = $1', [sessionId]);
  }

  async revokeUser(userId: Id, beforeEpoch: number): Promise<void> {
    await this.pool.query('DELETE FROM sessions WHERE user_id = $1 AND user_revocation_epoch < $2', [userId, beforeEpoch]);
  }

  async #issue(client: PoolClient, sessionId: Id, kind: CredentialKind | 'refresh', expiresAt: number): Promise<string> {
    const token = newToken();
    await client.query(
      'INSERT INTO session_tokens (token_hash, session_id, kind, expires_at) VALUES ($1, $2, $3, $4)',
      [hashToken(token), sessionId, kind, expiresAt],
    );
    return token;
  }
}

interface ConnectCodeRow {
  id: string;
  user_id: string;
  expires_at: string;
  user_revocation_epoch: number;
}

/**
 * PostgreSQL single-use short-lived client connect code store.
 * Stores only SHA-256 digests, prunes expired rows on insert, locks the user row on save to
 * prevent disable -> enable races across replicas, and consumes atomically via DELETE...RETURNING.
 */
export class PostgresConnectCodeStore implements ConnectCodeStore {
  constructor(private readonly pool: Pool) {}

  async save(codeHash: string, record: ConnectCodeRecord, nowMs: number, expectedEpoch?: number): Promise<boolean> {
    const client = await this.pool.connect();
    let broken = false;
    try {
      await client.query('BEGIN');
      const userRes = await client.query<{ status: string; revocation_epoch: number }>(
        'SELECT status, revocation_epoch FROM users WHERE id = $1 FOR UPDATE',
        [record.userId],
      );
      const userRow = userRes.rows[0];
      if (!userRow || userRow.status !== 'active' ||
          (expectedEpoch !== undefined && userRow.revocation_epoch !== expectedEpoch)) {
        await client.query('ROLLBACK');
        return false;
      }
      await client.query('DELETE FROM connect_codes WHERE expires_at <= $1', [nowMs]);
      await client.query(
        'INSERT INTO connect_codes (code_hash, id, user_id, expires_at, user_revocation_epoch) VALUES ($1, $2, $3, $4, $5)',
        [codeHash, record.id, record.userId, record.expiresAt, userRow.revocation_epoch],
      );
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

  async consume(codeHash: string, nowMs: number): Promise<ConnectCodeRecord | null> {
    const result = await this.pool.query<ConnectCodeRow>(
      'DELETE FROM connect_codes WHERE code_hash = $1 AND expires_at > $2 RETURNING id, user_id, expires_at, user_revocation_epoch',
      [codeHash, nowMs],
    );
    const row = result.rows[0];
    return row
      ? {
        id: row.id,
        userId: row.user_id,
        expiresAt: Number(row.expires_at),
        userRevocationEpoch: row.user_revocation_epoch,
      }
      : null;
  }

  async deleteByHash(codeHash: string): Promise<void> {
    await this.pool.query('DELETE FROM connect_codes WHERE code_hash = $1', [codeHash]);
  }

  async revokeUser(userId: Id, beforeEpoch: number): Promise<void> {
    await this.pool.query('DELETE FROM connect_codes WHERE user_id = $1 AND user_revocation_epoch < $2', [userId, beforeEpoch]);
  }
}
