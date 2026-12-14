/**
 * DTOs mirroring the JSON contract of `apps/api` (packages/core/src/types.ts + apps/api/src/routes/schemas.ts).
 * Hand-copied on purpose: the web bundle never imports server code.
 */
export type Id = string;
export type SystemRole = 'super_admin' | 'admin' | 'user';
export type UserStatus = 'invited' | 'active' | 'disabled';
export type WorkspaceKind = 'personal' | 'company' | 'client';
export const projectRoles = ['project_admin', 'lead', 'dev', 'qa', 'viewer', 'custom'] as const;
export type ProjectRole = (typeof projectRoles)[number];
export const grantLevels = ['see', 'read', 'write', 'share'] as const;
export type GrantLevel = (typeof grantLevels)[number];
export const targetTypes = ['project', 'category', 'secret'] as const;
export type TargetType = (typeof targetTypes)[number];
export const principalTypes = ['user', 'group', 'project_role'] as const;
export type PrincipalType = (typeof principalTypes)[number];

export interface PublicUser {
  id: Id;
  email: string;
  name: string;
  systemRole: SystemRole;
  status: UserStatus;
  /** Server-level right to create shared projects (always true for admins). */
  canCreateProjects?: boolean;
}

export interface ConnectCode {
  code: string;
  expiresAt: string;
}

export interface PublicAgent {
  id: Id;
  userId: Id;
  name: string;
  description: string;
  status: UserStatus;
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

export interface IssuedAgentKey {
  key: string;
  record: PublicAgentKey;
}

export interface Workspace {
  id: Id;
  kind: WorkspaceKind;
  name: string;
  ownerUserId?: Id;
}

export interface Group {
  id: Id;
  name: string;
  memberUserIds: readonly Id[];
}

export interface Project {
  id: Id;
  workspaceId: Id;
  name: string;
  createdBy: Id;
  isPersonal: boolean;
  /** Short free text under the project name (optional). */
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

/** A shared project as server admins see it: metadata and members, never secrets. */
export interface ManagedProject extends Project {
  members: ProjectMember[];
}

export interface SecretSummary {
  id: Id;
  projectId: Id;
  categoryId?: Id;
  title: string;
  domain?: string;
  username?: string;
  version: number;
  knownBy?: readonly { id: Id; name: string }[];
}

export interface SecretPayload {
  password: string;
  notes?: string;
  fields?: Record<string, string>;
  /** Login page, returned by an explicit reveal only (never in summaries); `domain` is its hostname. */
  url?: string;
}

export interface SecretMetadataInput {
  title: string;
  url?: string;
  domain?: string;
  username?: string;
}

/** `POST /secrets` body. */
export interface CreateSecretInput extends SecretMetadataInput {
  projectId: Id;
  categoryId?: Id;
  payload: SecretPayload;
}

/** `PATCH /secrets/:id` body: the API rejects projectId/categoryId here and always requires a payload. */
export interface UpdateSecretInput extends SecretMetadataInput {
  preserveUrl?: boolean;
  revokeShares?: boolean;
  /** IDs from `knownBy` as shown to the user; a mismatch with the server's current list is a 409. */
  sharesSeen?: readonly Id[];
  expectedVersion: number;
  payload: SecretPayload;
}

export interface MoveSecretInput {
  expectedVersion: number;
  targetProjectId: Id;
  targetCategoryId?: Id;
  preserveSecretGrants?: boolean;
}

export interface CopySecretInput {
  targetProjectId: Id;
  targetCategoryId?: Id;
}

export interface GrantRequest {
  targetType: TargetType;
  targetId: Id;
  projectId?: Id;
  principalType: PrincipalType;
  principalId: Id;
  level: GrantLevel;
}

export interface AccessGrant extends Omit<GrantRequest, 'projectId'> {
  id: Id;
  grantedBy: Id;
  createdAt: string;
  revokedAt?: string | null;
}

export interface AuditEvent {
  id: Id;
  occurredAt: string;
  actorId: Id | null;
  action: string;
  targetType: 'user' | 'project' | 'category' | 'secret' | 'grant' | 'workspace' | 'group' | 'agent';
  targetId: Id;
  meta: Readonly<Record<string, unknown>>;
}

export interface Invitation {
  inviteToken: string;
  expiresAt: string;
}

export function isAdmin(user: Pick<PublicUser, 'systemRole'> | null | undefined): boolean {
  return user?.systemRole === 'admin' || user?.systemRole === 'super_admin';
}
