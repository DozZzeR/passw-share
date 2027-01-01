/**
 * DTOs mirroring the JSON contract of `apps/api` (packages/core/src/types.ts + apps/api/src/routes/schemas.ts).
 * Hand-copied on purpose: the web bundle never imports server code.
 */
export type Id = string;
export type SystemRole = 'super_admin' | 'admin' | 'user';
export type UserStatus = 'invited' | 'active' | 'disabled';
export type WorkspaceKind = 'personal' | 'company' | 'client';
export const projectRoles = ['project_admin', 'member_manager', 'lead', 'dev', 'qa', 'viewer', 'custom'] as const;
export type ProjectRole = (typeof projectRoles)[number];
export const grantLevels = ['see', 'read', 'write', 'share'] as const;
export type GrantLevel = (typeof grantLevels)[number];
export type AccessLevel = 'none' | GrantLevel;
export const targetTypes = ['project', 'category', 'secret'] as const;
export type TargetType = (typeof targetTypes)[number];
export const principalTypes = ['user', 'project_role'] as const;
export type PrincipalType = (typeof principalTypes)[number];

export interface AccountCapabilities {
  personalVaultUse: boolean;
  personalVaultWrite: boolean;
  vaultCreate: boolean;
  serverUsersManage: boolean;
  serverVaultsManage: boolean;
  serverAgentsManage: boolean;
  serverAuditRead: boolean;
  serverRolesManage: boolean;
  serverMaintenance: boolean;
}

export interface ProjectCapabilities {
  view: boolean;
  secretsBrowse: boolean;
  secretsCreate: boolean;
  update: boolean;
  membersRead: boolean;
  membersManage: boolean;
  categoriesManage: boolean;
  accessManage: boolean;
}

export interface SecretCapabilities {
  see: boolean;
  reveal: boolean;
  update: boolean;
  delete: boolean;
  move: boolean;
  copy: boolean;
  manageAccess: boolean;
}

export interface PublicUser {
  id: Id;
  email: string;
  name: string;
  systemRole: SystemRole;
  status: UserStatus;
  /** Server-level right to create shared projects (always true for admins). */
  canCreateProjects?: boolean;
  capabilities?: AccountCapabilities;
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
  /** Null once its project is deleted. */
  projectId: Id | null;
  /** Sent to server admins only. */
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

export interface Project {
  id: Id;
  workspaceId: Id;
  name: string;
  createdBy: Id;
  isPersonal: boolean;
  membershipRole?: ProjectRole;
  capabilities?: ProjectCapabilities;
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
  name?: string;
  email?: string;
}

/** A member manager's pending request for a role that carries data grants (G06). */
/** Whom an add would let in, shown to the project admin before they confirm. */
export interface MemberCandidate {
  userId: Id;
  name: string;
  email: string;
  invitedByName?: string;
  invitedAt?: string;
}

export interface RoleRequest {
  id: Id;
  projectId: Id;
  userId: Id;
  role: ProjectRole;
  requestedBy: Id;
  createdAt: string;
  name?: string;
  email?: string;
  requestedByName?: string;
  /** Sent to the project admin only. */
  invitedByName?: string;
  invitedAt?: string;
}

export interface RoleRequestList {
  /** The caller approves and rejects requests (project admin). */
  canApprove: boolean;
  requests: RoleRequest[];
}

export interface EligiblePrincipals {
  members: { id: Id; name: string; email: string; role: ProjectRole }[];
  roles: { id: Id; role: ProjectRole; label: string }[];
  agents: { id: Id; agentId: Id; name: string }[];
}

export interface AccessSource {
  kind: 'project_admin' | 'direct' | 'project_role';
  grantId?: Id;
  label: string;
  scope: TargetType;
  targetId: Id;
  targetName?: string;
  level: AccessLevel;
}

export interface MemberAccessExplanation {
  userId: Id;
  name: string;
  email: string;
  role: ProjectRole;
  effectiveLevel: AccessLevel;
  sources: AccessSource[];
}

export interface ProjectAccessReport {
  projectId: Id;
  members: MemberAccessExplanation[];
}

/** A shared project as server admins see it: metadata and members, never secrets. */
export interface ManagedProject extends Project {
  members: ProjectMember[];
  transfer?: ProjectTransfer;
}

/** A super admin's transfer that takes effect at `dueAt` unless it is cancelled. */
export interface ProjectTransfer {
  projectId: Id;
  toUserId: Id;
  requestedBy: Id;
  createdAt: string;
  dueAt: string;
}

export interface ProjectTransferView extends ProjectTransfer {
  toName?: string;
  toEmail?: string;
  requestedByName?: string;
  canCancel: boolean;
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
  effectiveAccess?: AccessLevel;
  capabilities?: SecretCapabilities;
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

export interface PendingInvitation {
  id: Id;
  email: string;
  expiresAt: string;
  invitedByName?: string;
}

/** Wrong passwords closed sign-in to this account for a while. */
export interface LoginLock {
  userId: Id;
  name: string;
  email: string;
  lockedAt: string;
  lockedUntil: string;
}

export interface Invitation {
  inviteToken: string;
  expiresAt: string;
}

export function isAdmin(user: Pick<PublicUser, 'systemRole'> | null | undefined): boolean {
  return user?.systemRole === 'admin' || user?.systemRole === 'super_admin';
}
