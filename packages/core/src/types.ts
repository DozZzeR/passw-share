export type Id = string;
export type SystemRole = 'super_admin' | 'admin' | 'user';
/** `deleted` is terminal: the account is a tombstone kept only so audit and history stay readable. */
export type UserStatus = 'invited' | 'active' | 'disabled' | 'deleted';
export type WorkspaceKind = 'personal' | 'company' | 'client';
export const projectRoles = Object.freeze(['project_admin', 'member_manager', 'lead', 'dev', 'qa', 'viewer', 'custom'] as const);
export type ProjectRole = (typeof projectRoles)[number];
export const accessLevels = Object.freeze(['none', 'see', 'read', 'write', 'share'] as const);
export type AccessLevel = (typeof accessLevels)[number];
export type GrantLevel = Exclude<AccessLevel, 'none'>;
export type TargetType = 'project' | 'category' | 'secret';
export type PrincipalType = 'user' | 'project_role';

export interface User {
  id: Id;
  email: string;
  name: string;
  passwordHash: string;
  systemRole: SystemRole;
  status: UserStatus;
  /** Monotonic counter incremented on every disable to invalidate pre-disable tokens/sessions/keys across replicas. */
  revocationEpoch?: number;
  /** Server-level right to create shared projects. Admins always have it. */
  canCreateProjects?: boolean;
  /** AI agent accounts only: the one project the agent belongs to. Unset once that project is deleted. */
  agentProjectId?: Id;
  /** Who invited this person to the server and when; unset for accounts that came without an invitation. */
  invitedBy?: Id;
  invitedAt?: string;
}

export interface Workspace {
  id: Id;
  kind: WorkspaceKind;
  name: string;
  ownerUserId?: Id;
}

export interface Project {
  id: Id;
  workspaceId: Id;
  name: string;
  createdBy: Id;
  isPersonal: boolean;
  /** Short free text shown under the project name; empty when not set. */
  description?: string;
}

export interface Category {
  id: Id;
  projectId: Id;
  name: string;
  slug: string;
}

export interface ProjectMember {
  projectId: Id;
  userId: Id;
  role: ProjectRole;
}

export interface SecretPayload {
  password: string;
  notes?: string;
  fields?: Record<string, string>;
}

/**
 * What an explicit reveal returns: the decrypted payload plus the login page URL. The URL is
 * read-level data (its path may say more than the domain), so summaries never carry it.
 */
export interface RevealedSecret extends SecretPayload {
  url?: string;
}

export interface EncryptedEnvelope {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  wrappedDek: Buffer;
  dekIv: Buffer;
  dekAuthTag: Buffer;
  kekVersion: number;
}

export interface SecretMetadata {
  title: string;
  url?: string;
  domain?: string;
  username?: string;
}

export interface Secret extends SecretMetadata {
  id: Id;
  projectId: Id;
  categoryId?: Id;
  envelope: EncryptedEnvelope;
  createdBy: Id;
  updatedBy: Id;
  version: number;
  envelopeRevision: number;
}

export interface SecretKnownBy {
  id: Id;
  name: string;
}

export interface SecretSummary {
  id: Id;
  projectId: Id;
  categoryId?: Id;
  title: string;
  domain?: string;
  username?: string;
  version: number;
  knownBy?: readonly SecretKnownBy[];
}

export interface GrantTarget {
  targetType: TargetType;
  targetId: Id;
  /** Optional assertion of the target's project, checked against stored relations. */
  projectId?: Id;
}

export interface GrantRequest extends GrantTarget {
  principalType: PrincipalType;
  principalId: Id;
  level: GrantLevel;
}

export interface GrantFilter {
  projectId?: Id;
  targetType?: TargetType;
  targetId?: Id;
}

export interface AccessGrant extends Omit<GrantRequest, 'projectId'> {
  id: Id;
  grantedBy: Id;
  createdAt: string;
  revokedAt?: string | null;
}

export interface VaultSnapshot {
  users: ReadonlyMap<Id, User>;
  workspaces: ReadonlyMap<Id, Workspace>;
  projects: ReadonlyMap<Id, Project>;
  categories: ReadonlyMap<Id, Category>;
  secrets: ReadonlyMap<Id, Secret>;
  projectMembers: readonly ProjectMember[];
  grants: ReadonlyMap<Id, AccessGrant>;
}

export type SecretDirectory = Omit<VaultSnapshot, 'users' | 'secrets'> & {
  users: ReadonlyMap<Id, Pick<User, 'id' | 'status' | 'systemRole' | 'agentProjectId'> & { name?: string; email?: string }>;
  secrets: ReadonlyMap<Id, SecretSummary>;
};

export type DomainErrorCode =
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VERSION_CONFLICT'
  | 'DUPLICATE_EMAIL'
  | 'CONFLICT'
  | 'INVALID_INPUT'
  | 'INVALID_KEY_RING'
  | 'KEK_UNAVAILABLE'
  | 'AUTHENTICATION_FAILED'
  | 'TOTP_REQUIRED'
  | 'TOTP_INVALID'
  | 'INVALID_ENVELOPE'
  | 'INVALID_PAYLOAD'
  | 'INVALID_AUDIT'
  | 'STORAGE_FAILURE';

export class DomainError extends Error {
  constructor(public readonly code: DomainErrorCode) {
    super(code);
    this.name = 'DomainError';
  }
}

export interface AuditMeta {
  'server.backup_requested': Record<string, never>;
  'server.restore_requested': Record<string, never>;
  'backup.exported': { count: number };
  'backup.imported': { count: number };
  'user.registered': { projectId: Id };
  'user.bootstrapped': { projectId: Id };
  'workspace.created': { kind: Exclude<WorkspaceKind, 'personal'> };
  'project.created': { workspaceId: Id };
  'project.member_added': { userId: Id; role: ProjectRole };
  'project.member_removed': { userId: Id };
  'project.role_requested': { requestId: Id; userId: Id; role: ProjectRole };
  'project.role_request_approved': { requestId: Id; userId: Id; role: ProjectRole };
  'project.role_request_rejected': { requestId: Id; userId: Id; role: ProjectRole };
  'secret.created': { projectId: Id; categoryId: Id | null; version: number };
  'secret.updated': { projectId: Id; categoryId: Id | null; version: number };
  'secret.revealed': { projectId: Id; categoryId: Id | null; version: number; keyId?: Id };
  'secret.deleted': { projectId: Id; categoryId: Id | null; version: number };
  'secret.moved': {
    fromProjectId: Id;
    toProjectId: Id;
    fromCategoryId: Id | null;
    toCategoryId: Id | null;
    version: number;
  };
  'secret.dek_rotated': { fromKekVersion: number; toKekVersion: number };
  'grant.created': { targetType: TargetType; targetId: Id; level: GrantLevel };
  'grant.revoked': {
    targetType: TargetType;
    targetId: Id;
    level: GrantLevel;
    reason: 'manual' | 'moved' | 'deleted';
  };
  'agent.key_issued': { agentId: Id };
  'category.created': { projectId: Id; slug: string };
  'user.status_changed': { status?: 'active' | 'disabled'; revocationEpoch?: number; previous?: UserStatus; current?: UserStatus };
  'agent.created': { userId: Id };
  'agent.status_changed': { status: 'active' | 'disabled' };
  'agent.key_created': { keyId: Id; expiresAt: string };
  'agent.key_revoked': { keyId?: Id; agentId?: Id };
  'auth.login': { ip?: string; clientType?: 'web' | 'extension' | 'connect_code' };
  'auth.login_failed': { ip?: string; clientType?: 'web' | 'extension' | 'connect_code' };
  /** The password was right; the two-factor code was not given. */
  'auth.password_accepted': { ip?: string; clientType?: 'web' | 'extension' | 'connect_code' };
  'auth.login_locked': { until: string };
  'auth.logout': Record<string, never>;
  'auth.connect_code_issued': Record<string, never>;
  'auth.refresh_replayed': Record<string, never>;
  'user.invited': { email: string };
  'user.invitation_revoked': { email: string };
  'user.permissions_changed': { canCreateProjects: boolean };
  'user.password_changed': { revocationEpoch: number; via: 'self' | 'server' };
  'user.totp_enabled': Record<string, never>;
  'user.totp_disabled': { via: 'self' | 'server' };
  'user.totp_recovery_used': { remaining: number };
  'user.role_changed': { previous: SystemRole; current: SystemRole };
  'user.deleted': { personalProjectId: Id | null; secretsDestroyed: number };
  'project.transferred': { toUserId: Id; demotedUserIds: Id[] };
  'project.transfer_requested': { toUserId: Id; dueAt: string };
  'project.transfer_cancelled': { toUserId: Id };
  'project.updated': { fields: string[] };
  'project.deleted': { secretsDestroyed: number };
}

export type AuditAction = keyof AuditMeta;
export type AuditTargetType = 'user' | 'project' | 'category' | 'secret' | 'grant' | 'workspace' | 'agent' | 'agent_key';

export type AuditEvent = {
  [Action in AuditAction]: {
    id: Id;
    occurredAt: string;
    actorId: Id | null;
    action: Action;
    targetType: AuditTargetType;
    targetId: Id;
    meta: Readonly<AuditMeta[Action]>;
  }
}[AuditAction];
