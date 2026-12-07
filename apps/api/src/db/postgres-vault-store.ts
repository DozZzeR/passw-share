import { AsyncLocalStorage } from 'node:async_hooks';
import { DomainError, makeAuditEvent } from '@passw-share/core';
import type {
  AccessGrant, AuditEvent, Category, Group, Id, Project, ProjectMember, Secret, SecretDirectory, SecretSummary, User, VaultChange,
  VaultLock, VaultSnapshot, VaultStore, Workspace,
} from '@passw-share/core';
import type { Pool, PoolClient } from 'pg';
import type { AuditReader } from '../services/audit-service.js';

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  system_role: User['systemRole'];
  status: User['status'];
  revocation_epoch: number;
}

interface WorkspaceRow {
  id: string;
  kind: Workspace['kind'];
  name: string;
  owner_user_id: string | null;
}

interface ProjectRow {
  id: string;
  workspace_id: string;
  name: string;
  created_by: string;
  is_personal: boolean;
}

interface CategoryRow {
  id: string;
  project_id: string;
  name: string;
  slug: string;
}

interface SecretRow {
  id: string;
  project_id: string;
  category_id: string | null;
  title: string;
  url: string | null;
  domain: string | null;
  username: string | null;
  ciphertext: Buffer;
  iv: Buffer;
  auth_tag: Buffer;
  wrapped_dek: Buffer;
  dek_iv: Buffer;
  dek_auth_tag: Buffer;
  kek_version: number;
  created_by: string;
  updated_by: string;
  version: number;
  envelope_revision: number;
}

interface GroupRow {
  id: string;
  name: string;
}

interface GroupMemberRow {
  group_id: string;
  user_id: string;
}

interface ProjectMemberRow {
  project_id: string;
  user_id: string;
  role: ProjectMember['role'];
}

interface GrantRow {
  id: string;
  target_type: AccessGrant['targetType'];
  target_id: string;
  principal_type: AccessGrant['principalType'];
  principal_id: string;
  level: AccessGrant['level'];
  granted_by: string;
  created_at: Date;
  revoked_at: Date | null;
}

interface AuditRow {
  id: string;
  occurred_at: Date;
  actor_id: string | null;
  action: AuditEvent['action'];
  target_type: AuditEvent['targetType'];
  target_id: string;
  meta: Record<string, unknown>;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toUser(row: UserRow): User {
  return {
    id: row.id, email: row.email, name: row.name, passwordHash: row.password_hash,
    systemRole: row.system_role, status: row.status, revocationEpoch: row.revocation_epoch,
  };
}

async function readRelations(client: PoolClient) {
  // Single PoolClient executes queries sequentially on one connection (pg@9 deprecates concurrent client.query calls).
  const workspacesRes = await client.query<WorkspaceRow>('SELECT id, kind, name, owner_user_id FROM workspaces');
  const projectsRes = await client.query<ProjectRow>('SELECT id, workspace_id, name, created_by, is_personal FROM projects');
  const categoriesRes = await client.query<CategoryRow>('SELECT id, project_id, name, slug FROM categories');
  const groupsRes = await client.query<GroupRow>('SELECT id, name FROM groups');
  const groupMembersRes = await client.query<GroupMemberRow>('SELECT group_id, user_id FROM group_members ORDER BY group_id, user_id');
  const membersRes = await client.query<ProjectMemberRow>('SELECT project_id, user_id, role FROM project_members');
  const grantsRes = await client.query<GrantRow>(`
    SELECT id, target_type, target_id, principal_type, principal_id, level, granted_by, created_at, revoked_at
    FROM access_grants
  `);

  const workspaces = new Map<Id, Workspace>(workspacesRes.rows.map((row) => [row.id, {
    id: row.id, kind: row.kind, name: row.name, ...(row.owner_user_id ? { ownerUserId: row.owner_user_id } : {}),
  }]));
  const projects = new Map<Id, Project>(projectsRes.rows.map((row) => [row.id, {
    id: row.id, workspaceId: row.workspace_id, name: row.name, createdBy: row.created_by, isPersonal: row.is_personal,
  }]));
  const categories = new Map<Id, Category>(categoriesRes.rows.map((row) => [row.id, {
    id: row.id, projectId: row.project_id, name: row.name, slug: row.slug,
  }]));
  const membersByGroup = new Map<Id, Id[]>();
  for (const row of groupMembersRes.rows) {
    const list = membersByGroup.get(row.group_id) ?? [];
    list.push(row.user_id);
    membersByGroup.set(row.group_id, list);
  }
  const groups = new Map<Id, Group>(groupsRes.rows.map((row) => [row.id, {
    id: row.id, name: row.name, memberUserIds: membersByGroup.get(row.id) ?? [],
  }]));
  const projectMembers: ProjectMember[] = membersRes.rows.map((row) => ({
    projectId: row.project_id, userId: row.user_id, role: row.role,
  }));
  const grants = new Map<Id, AccessGrant>(grantsRes.rows.map((row) => [row.id, {
    id: row.id, targetType: row.target_type, targetId: row.target_id, principalType: row.principal_type,
    principalId: row.principal_id, level: row.level, grantedBy: row.granted_by,
    createdAt: toIso(row.created_at), revokedAt: row.revoked_at ? toIso(row.revoked_at) : null,
  }]));

  return { workspaces, projects, categories, groups, projectMembers, grants };
}

function toSecret(row: SecretRow): Secret {
  return {
    id: row.id, projectId: row.project_id, ...(row.category_id ? { categoryId: row.category_id } : {}),
    title: row.title, ...(row.url !== null ? { url: row.url } : {}),
    ...(row.domain !== null ? { domain: row.domain } : {}),
    ...(row.username !== null ? { username: row.username } : {}),
    envelope: {
      ciphertext: Buffer.from(row.ciphertext), iv: Buffer.from(row.iv), authTag: Buffer.from(row.auth_tag),
      wrappedDek: Buffer.from(row.wrapped_dek), dekIv: Buffer.from(row.dek_iv), dekAuthTag: Buffer.from(row.dek_auth_tag),
      kekVersion: row.kek_version,
    },
    createdBy: row.created_by, updatedBy: row.updated_by, version: row.version, envelopeRevision: row.envelope_revision,
  };
}

async function readSnapshot(client: PoolClient): Promise<VaultSnapshot> {
  const usersRes = await client.query<UserRow>(
    'SELECT id, email, name, password_hash, system_role, status, revocation_epoch FROM users',
  );
  const secretsRes = await client.query<SecretRow>(`
    SELECT id, project_id, category_id, title, url, domain, username,
           ciphertext, iv, auth_tag, wrapped_dek, dek_iv, dek_auth_tag,
           kek_version, created_by, updated_by, version, envelope_revision
    FROM secrets
  `);
  const users = new Map<Id, User>(usersRes.rows.map((row) => [row.id, toUser(row)]));
  const secrets = new Map(secretsRes.rows.map((row) => [row.id, toSecret(row)]));
  return { ...await readRelations(client), users, secrets };
}

async function applyChange(client: PoolClient, change: VaultChange, audit: readonly AuditEvent[]): Promise<void> {
  for (const user of change.users ?? []) {
    await client.query(`
      INSERT INTO users (id, email, name, password_hash, system_role, status, revocation_epoch)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (id) DO UPDATE SET
        email = EXCLUDED.email, name = EXCLUDED.name, password_hash = EXCLUDED.password_hash,
        system_role = EXCLUDED.system_role, status = EXCLUDED.status,
        revocation_epoch = GREATEST(users.revocation_epoch, EXCLUDED.revocation_epoch)
    `, [user.id, user.email, user.name, user.passwordHash, user.systemRole, user.status, user.revocationEpoch ?? 0]);
  }
  for (const workspace of change.workspaces ?? []) {
    await client.query(`
      INSERT INTO workspaces (id, kind, name, owner_user_id)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (id) DO UPDATE SET kind = EXCLUDED.kind, name = EXCLUDED.name, owner_user_id = EXCLUDED.owner_user_id
    `, [workspace.id, workspace.kind, workspace.name, workspace.ownerUserId ?? null]);
  }
  for (const project of change.projects ?? []) {
    await client.query(`
      INSERT INTO projects (id, workspace_id, name, created_by, is_personal)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (id) DO UPDATE SET workspace_id = EXCLUDED.workspace_id, name = EXCLUDED.name
    `, [project.id, project.workspaceId, project.name, project.createdBy, project.isPersonal]);
  }
  for (const category of change.categories ?? []) {
    await client.query(`
      INSERT INTO categories (id, project_id, name, slug)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, slug = EXCLUDED.slug
    `, [category.id, category.projectId, category.name, category.slug]);
  }
  for (const group of change.groups ?? []) {
    await client.query(`
      INSERT INTO groups (id, name) VALUES ($1, $2)
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name
    `, [group.id, group.name]);
    await client.query('DELETE FROM group_members WHERE group_id = $1', [group.id]);
    for (const userId of group.memberUserIds) {
      await client.query('INSERT INTO group_members (group_id, user_id) VALUES ($1, $2)', [group.id, userId]);
    }
  }
  for (const key of change.removedProjectMembers ?? []) {
    await client.query('DELETE FROM project_members WHERE project_id = $1 AND user_id = $2', [key.projectId, key.userId]);
  }
  for (const member of change.projectMembers ?? []) {
    await client.query(`
      INSERT INTO project_members (project_id, user_id, role)
      VALUES ($1, $2, $3)
      ON CONFLICT (project_id, user_id) DO UPDATE SET role = EXCLUDED.role
    `, [member.projectId, member.userId, member.role]);
  }
  if (change.secret) {
    const { id, expected, value } = change.secret;
    if (value && value.id !== id) throw new DomainError('INVALID_INPUT');
    if (expected === null) {
      if (!value) throw new DomainError('VERSION_CONFLICT');
      const result = await client.query(`
        INSERT INTO secrets (
          id, project_id, category_id, title, url, domain, username,
          ciphertext, iv, auth_tag, wrapped_dek, dek_iv, dek_auth_tag,
          kek_version, created_by, updated_by, version, envelope_revision
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
        ON CONFLICT (id) DO NOTHING
      `, [
        value.id, value.projectId, value.categoryId ?? null, value.title, value.url ?? null, value.domain ?? null,
        value.username ?? null, value.envelope.ciphertext, value.envelope.iv, value.envelope.authTag,
        value.envelope.wrappedDek, value.envelope.dekIv, value.envelope.dekAuthTag, value.envelope.kekVersion,
        value.createdBy, value.updatedBy, value.version, value.envelopeRevision,
      ]);
      if (result.rowCount !== 1) throw new DomainError('VERSION_CONFLICT');
    } else if (value) {
      const result = await client.query(`
        UPDATE secrets SET
          project_id = $2, category_id = $3, title = $4, url = $5, domain = $6, username = $7,
          ciphertext = $8, iv = $9, auth_tag = $10, wrapped_dek = $11, dek_iv = $12, dek_auth_tag = $13,
          kek_version = $14, updated_by = $15, version = $16, envelope_revision = $17
        WHERE id = $1 AND version = $18 AND envelope_revision = $19
      `, [
        id, value.projectId, value.categoryId ?? null, value.title, value.url ?? null, value.domain ?? null,
        value.username ?? null, value.envelope.ciphertext, value.envelope.iv, value.envelope.authTag,
        value.envelope.wrappedDek, value.envelope.dekIv, value.envelope.dekAuthTag, value.envelope.kekVersion,
        value.updatedBy, value.version, value.envelopeRevision, expected.version, expected.envelopeRevision,
      ]);
      if (result.rowCount !== 1) throw new DomainError('VERSION_CONFLICT');
    } else {
      const result = await client.query(
        'DELETE FROM secrets WHERE id = $1 AND version = $2 AND envelope_revision = $3',
        [id, expected.version, expected.envelopeRevision],
      );
      if (result.rowCount !== 1) throw new DomainError('VERSION_CONFLICT');
    }
  }
  for (const grant of change.grants ?? []) {
    await client.query(`
      INSERT INTO access_grants (
        id, target_type, target_id, principal_type, principal_id, level, granted_by, created_at, revoked_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT (id) DO UPDATE SET revoked_at = EXCLUDED.revoked_at
    `, [
      grant.id, grant.targetType, grant.targetId, grant.principalType, grant.principalId, grant.level,
      grant.grantedBy, grant.createdAt, grant.revokedAt ?? null,
    ]);
  }
  for (const event of audit) {
    await client.query(`
      INSERT INTO audit_logs (id, occurred_at, actor_id, action, target_type, target_id, meta)
      VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
    `, [event.id, event.occurredAt, event.actorId, event.action, event.targetType, event.targetId, JSON.stringify(event.meta)]);
  }
}

interface ActiveTx {
  client: PoolClient;
  heldLocks: ReadonlySet<VaultLock>;
}

/**
 * PostgreSQL implementation of VaultStore + AuditReader.
 * Acquires session-level advisory locks in canonical order BEFORE starting a REPEATABLE READ
 * transaction so every read() inside withLocks sees a single post-lock snapshot.
 */
export class PostgresVaultStore implements VaultStore, AuditReader {
  readonly #tx = new AsyncLocalStorage<ActiveTx>();

  constructor(private readonly pool: Pool) {}

  /** Returns the checked-out client when running inside withLocks (for co-transactional DB stores). */
  activeClient(): PoolClient | undefined {
    return this.#tx.getStore()?.client;
  }

  /** Indexed primary-key lookup avoiding full-vault snapshot reads on every authenticated request. */
  async findUserById(id: Id): Promise<User | undefined> {
    const executor = this.#tx.getStore()?.client ?? this.pool;
    const res = await executor.query<UserRow>(
      'SELECT id, email, name, password_hash, system_role, status, revocation_epoch FROM users WHERE id = $1',
      [id],
    );
    return res.rows[0] ? toUser(res.rows[0]) : undefined;
  }

  /** Indexed case-insensitive email lookup avoiding full-vault snapshot reads on login/invite. */
  async findUserByEmail(email: string): Promise<User | undefined> {
    const executor = this.#tx.getStore()?.client ?? this.pool;
    const res = await executor.query<UserRow>(
      'SELECT id, email, name, password_hash, system_role, status, revocation_epoch FROM users WHERE lower(email) = $1',
      [email.trim().toLowerCase()],
    );
    return res.rows[0] ? toUser(res.rows[0]) : undefined;
  }

  read(): Promise<VaultSnapshot> {
    return this.readConsistently(readSnapshot);
  }

  readSecretDirectory(actorId: Id, projectId?: Id, domain?: string): Promise<SecretDirectory> {
    return this.readConsistently(async (client) => {
      const actors = await client.query<Pick<User, 'id' | 'status' | 'systemRole'>>(
        'SELECT id, status, system_role AS "systemRole" FROM users WHERE id = $1', [actorId],
      );
      const rows = await client.query<Pick<SecretRow, 'id' | 'project_id' | 'category_id' | 'title' | 'domain' | 'username' | 'version'>>(`
        SELECT id, project_id, category_id, title, domain, username, version FROM secrets
        WHERE ($1::text IS NULL OR project_id = $1) AND ($2::text IS NULL OR lower(trim(domain)) = $2)
      `, [projectId ?? null, domain ?? null]);
      const secrets = new Map<Id, SecretSummary>(rows.rows.map((row) => [row.id, {
        id: row.id, projectId: row.project_id, title: row.title, version: row.version,
        ...(row.category_id !== null ? { categoryId: row.category_id } : {}),
        ...(row.username !== null ? { username: row.username } : {}),
        ...(row.domain !== null ? { domain: row.domain } : {}),
      }]));
      return { ...await readRelations(client), users: new Map(actors.rows.map((user) => [user.id, user])), secrets };
    });
  }

  async *secretIds(): AsyncGenerator<Id> {
    let after = '';
    for (;;) {
      const batch = await this.pool.query<{ id: string }>(
        'SELECT id FROM secrets WHERE id > $1 ORDER BY id LIMIT 256', [after],
      );
      if (batch.rows.length === 0) return;
      for (const row of batch.rows) yield row.id;
      after = batch.rows[batch.rows.length - 1]!.id;
    }
  }

  async findSecret(id: Id): Promise<Secret | undefined> {
    const client = this.activeClient() ?? this.pool;
    const result = await client.query<SecretRow>(`
      SELECT id, project_id, category_id, title, url, domain, username,
             ciphertext, iv, auth_tag, wrapped_dek, dek_iv, dek_auth_tag,
             kek_version, created_by, updated_by, version, envelope_revision
      FROM secrets WHERE id = $1
    `, [id]);
    return result.rows[0] && toSecret(result.rows[0]);
  }

  async referencedKekVersions(): Promise<number[]> {
    const result = await this.pool.query<{ kek_version: number }>('SELECT DISTINCT kek_version FROM secrets ORDER BY kek_version');
    return result.rows.map((row) => row.kek_version);
  }

  private async readConsistently<T>(load: (client: PoolClient) => Promise<T>): Promise<T> {
    const active = this.#tx.getStore();
    if (active) return load(active.client);

    const client = await this.pool.connect();
    let broken = false;
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const snapshot = await load(client);
      await client.query('COMMIT');
      return snapshot;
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

  async withLocks<T>(keys: readonly VaultLock[], operation: () => Promise<T>): Promise<T> {
    const active = this.#tx.getStore();
    if (active) {
      // Allow participating in an outer transaction only when all required locks are already held.
      if (keys.every((key) => active.heldLocks.has(key))) return operation();
      throw new DomainError('STORAGE_FAILURE');
    }

    const sorted = [...new Set(keys)].sort();
    const heldLocks = new Set<VaultLock>(sorted);
    const client = await this.pool.connect();
    let broken = false;
    let inTx = false;
    try {
      for (const key of sorted) {
        await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [key]);
      }
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      inTx = true;
      const result = await this.#tx.run({ client, heldLocks }, operation);
      await client.query('COMMIT');
      inTx = false;
      return result;
    } catch (error) {
      if (inTx) {
        try {
          await client.query('ROLLBACK');
        } catch {
          broken = true;
        }
      }
      throw error;
    } finally {
      if (!broken) {
        try {
          await client.query('SELECT pg_advisory_unlock_all()');
        } catch {
          broken = true;
        }
      }
      client.release(broken);
    }
  }

  async commit(change: VaultChange): Promise<void> {
    const audit = change.audit.map(makeAuditEvent);
    const active = this.#tx.getStore();
    if (active) {
      try {
        await applyChange(active.client, change, audit);
      } catch (error) {
        if ((error as { code?: string } | null)?.code === '40001') throw new DomainError('VERSION_CONFLICT');
        throw error;
      }
      return;
    }

    const client = await this.pool.connect();
    let broken = false;
    try {
      await client.query('BEGIN');
      await applyChange(client, change, audit);
      await client.query('COMMIT');
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        broken = true;
      }
      if ((error as { code?: string } | null)?.code === '40001') throw new DomainError('VERSION_CONFLICT');
      throw error;
    } finally {
      client.release(broken);
    }
  }

  async readAudit(limit = 500): Promise<readonly AuditEvent[]> {
    const capped = Math.min(Math.max(1, Math.trunc(limit)), 1000);
    const result = await this.pool.query<AuditRow>(`
      SELECT id, occurred_at, actor_id, action, target_type, target_id, meta
      FROM audit_logs
      ORDER BY seq DESC
      LIMIT $1
    `, [capped]);
    return result.rows.reverse().map((row) => makeAuditEvent({
      id: row.id, occurredAt: toIso(row.occurred_at), actorId: row.actor_id,
      action: row.action, targetId: row.target_id, meta: row.meta,
    }));
  }

  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }
}
