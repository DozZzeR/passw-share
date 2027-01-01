import type { SavedLayout } from '../../../../shared/layout.js';
import type {
  AccessGrant, AuditEvent, Category, ConnectCode, CopySecretInput, CreateSecretInput, EligiblePrincipals,
  GrantRequest, Id, Invitation, IssuedAgentKey, LoginLock, PendingInvitation, ManagedProject, MemberCandidate, ProjectTransfer, ProjectTransferView, MoveSecretInput, Project,
  ProjectAccessReport, ProjectMember, ProjectRole, PublicAgent, RoleRequest, RoleRequestList, PublicAgentKey, PublicUser,
  SecretPayload, SecretSummary, TargetType, UpdateSecretInput, UserStatus, Workspace, WorkspaceKind,
} from '../model/types';
import { apiRequest } from './client';

/** Typed wrappers: one per `apps/api` route used by the web admin. */
const seg = (value: string) => encodeURIComponent(value);

export const authApi = {
  me: () => apiRequest<PublicUser>('/me'),
  login: (email: string, password: string, code?: string) =>
    apiRequest<{ user: PublicUser }>('/auth/login', {
      method: 'POST', body: { email, password, clientType: 'web', ...(code ? { code } : {}) },
    }),
  register: (inviteToken: string, name: string, password: string) =>
    apiRequest<{ userId: Id }>('/auth/register', { method: 'POST', body: { inviteToken, name, password } }),
  logout: () => apiRequest<void>('/auth/logout', { method: 'POST' }),
  changePassword: (currentPassword: string, newPassword: string, code?: string) =>
    apiRequest<void>('/me/password', { method: 'POST', body: { currentPassword, newPassword, ...(code ? { code } : {}) } }),
  totpStatus: () => apiRequest<{ enabled: boolean; recoveryCodesLeft: number }>('/me/totp'),
  totpSetup: (password: string) =>
    apiRequest<{ secret: string; otpauthUri: string }>('/me/totp/setup', { method: 'POST', body: { password } }),
  totpEnable: (code: string) =>
    apiRequest<{ recoveryCodes: string[] }>('/me/totp/enable', { method: 'POST', body: { code } }),
  totpDisable: (password: string, code: string) =>
    apiRequest<void>('/me/totp/disable', { method: 'POST', body: { password, code } }),
  createConnectCode: (password: string, code?: string) =>
    apiRequest<ConnectCode>('/auth/connect-codes', { method: 'POST', body: { password, ...(code ? { code } : {}) } }),
  loginLocks: () => apiRequest<LoginLock[]>('/me/login-locks'),
  dismissLoginLocks: (lockedAt: string) =>
    apiRequest<void>('/me/login-locks/seen', { method: 'POST', body: { lockedAt } }),
};

export const adminApi = {
  invite: (email: string) => apiRequest<Invitation>('/auth/invitations', { method: 'POST', body: { email } }),
  listInvitations: () => apiRequest<PendingInvitation[]>('/auth/invitations'),
  revokeInvitation: (id: Id) => apiRequest<void>(`/auth/invitations/${seg(id)}`, { method: 'DELETE' }),
  listUsers: (signal?: AbortSignal) => apiRequest<PublicUser[]>('/admin/users', { signal }),
  setUserStatus: (userId: Id, status: Extract<UserStatus, 'active' | 'disabled'>) =>
    apiRequest<PublicUser>(`/admin/users/${seg(userId)}/status`, { method: 'PATCH', body: { status } }),
  setUserPermissions: (userId: Id, canCreateProjects: boolean) =>
    apiRequest<PublicUser>(`/admin/users/${seg(userId)}/permissions`, { method: 'PATCH', body: { canCreateProjects } }),
  setUserRole: (userId: Id, systemRole: 'admin' | 'user') =>
    apiRequest<PublicUser>(`/admin/users/${seg(userId)}/role`, { method: 'PATCH', body: { systemRole } }),
  deleteUser: (userId: Id) => apiRequest<void>(`/admin/users/${seg(userId)}`, { method: 'DELETE' }),
  listProjects: (signal?: AbortSignal) => apiRequest<ManagedProject[]>('/admin/projects', { signal }),
  transferProject: (projectId: Id, userId: Id) =>
    apiRequest<ProjectTransfer>(`/admin/projects/${seg(projectId)}/transfer`, { method: 'POST', body: { userId } }),
  deleteProject: (projectId: Id) => apiRequest<void>(`/admin/projects/${seg(projectId)}`, { method: 'DELETE' }),
  auditLogs: (limit = 200) => apiRequest<AuditEvent[]>('/audit-logs', { query: { limit } }),
};

export const agentApi = {
  list: (signal?: AbortSignal) => apiRequest<PublicAgent[]>('/admin/agents', { signal }),
  /** Server admins may only switch an agent off. */
  disable: (agentId: Id) =>
    apiRequest<PublicAgent>(`/admin/agents/${seg(agentId)}/status`, { method: 'PATCH', body: { status: 'disabled' } }),
};

/** A project's own agents, for its admin. */
export const projectAgentApi = {
  list: (projectId: Id, signal?: AbortSignal) => apiRequest<PublicAgent[]>(`/projects/${seg(projectId)}/agents`, { signal }),
  create: (projectId: Id, name: string, description?: string) =>
    apiRequest<PublicAgent>(`/projects/${seg(projectId)}/agents`, { method: 'POST', body: description ? { name, description } : { name } }),
  setStatus: (projectId: Id, agentId: Id, status: Extract<UserStatus, 'active' | 'disabled'>) =>
    apiRequest<PublicAgent>(`/projects/${seg(projectId)}/agents/${seg(agentId)}/status`, { method: 'PATCH', body: { status } }),
  listKeys: (projectId: Id, agentId: Id, signal?: AbortSignal) =>
    apiRequest<PublicAgentKey[]>(`/projects/${seg(projectId)}/agents/${seg(agentId)}/keys`, { signal }),
  createKey: (projectId: Id, agentId: Id, label: string, ttlDays?: number) =>
    apiRequest<IssuedAgentKey>(`/projects/${seg(projectId)}/agents/${seg(agentId)}/keys`, {
      method: 'POST',
      body: ttlDays !== undefined ? { label, ttlDays } : { label },
    }),
  revokeKey: (projectId: Id, agentId: Id, keyId: Id) =>
    apiRequest<{ revoked: boolean }>(`/projects/${seg(projectId)}/agents/${seg(agentId)}/keys/${seg(keyId)}`, { method: 'DELETE' }),
};

export const workspaceApi = {
  list: (signal?: AbortSignal) => apiRequest<Workspace[]>('/workspaces', { signal }),
  create: (name: string, kind: Exclude<WorkspaceKind, 'personal'>) =>
    apiRequest<Workspace>('/workspaces', { method: 'POST', body: { name, kind } }),
};

export const projectApi = {
  list: () => apiRequest<Project[]>('/projects'),
  create: (name: string, workspaceId?: Id, description?: string) =>
    apiRequest<Project>('/projects', {
      method: 'POST',
      body: { name, ...(workspaceId ? { workspaceId } : {}), ...(description ? { description } : {}) },
    }),
  update: (projectId: Id, changes: { name?: string; description?: string }) =>
    apiRequest<Project>(`/projects/${seg(projectId)}`, { method: 'PATCH', body: changes }),
  listCategories: (projectId: Id, signal?: AbortSignal) =>
    apiRequest<Category[]>(`/projects/${seg(projectId)}/categories`, { signal }),
  createCategory: (projectId: Id, name: string, slug?: string) =>
    apiRequest<Category>(`/projects/${seg(projectId)}/categories`, { method: 'POST', body: { name, slug } }),
  listMembers: (projectId: Id, signal?: AbortSignal) =>
    apiRequest<ProjectMember[]>(`/projects/${seg(projectId)}/members`, { signal }),
  addMember: (projectId: Id, userIdOrEmail: Id, role: ProjectRole) => {
    const trimmed = userIdOrEmail.trim();
    const body = trimmed.includes('@') ? { email: trimmed, role } : { userId: trimmed, role };
    return apiRequest<ProjectMember>(`/projects/${seg(projectId)}/members`, { method: 'POST', body });
  },
  checkMember: (projectId: Id, userIdOrEmail: Id) => {
    const trimmed = userIdOrEmail.trim();
    return apiRequest<MemberCandidate>(`/projects/${seg(projectId)}/members/check`, {
      method: 'POST', body: trimmed.includes('@') ? { email: trimmed } : { userId: trimmed },
    });
  },
  roleRequests: (projectId: Id, signal?: AbortSignal) =>
    apiRequest<RoleRequestList>(`/projects/${seg(projectId)}/role-requests`, { signal }),
  requestRole: (projectId: Id, userIdOrEmail: Id, role: ProjectRole) => {
    const trimmed = userIdOrEmail.trim();
    const body = trimmed.includes('@') ? { email: trimmed, role } : { userId: trimmed, role };
    return apiRequest<RoleRequest>(`/projects/${seg(projectId)}/role-requests`, { method: 'POST', body });
  },
  approveRoleRequest: (projectId: Id, requestId: Id) =>
    apiRequest<ProjectMember>(`/projects/${seg(projectId)}/role-requests/${seg(requestId)}/approve`, { method: 'POST' }),
  rejectRoleRequest: (projectId: Id, requestId: Id) =>
    apiRequest<void>(`/projects/${seg(projectId)}/role-requests/${seg(requestId)}`, { method: 'DELETE' }),
  removeMember: (projectId: Id, userId: Id) =>
    apiRequest<void>(`/projects/${seg(projectId)}/members/${seg(userId)}`, { method: 'DELETE' }),
  pendingTransfer: (projectId: Id, signal?: AbortSignal) =>
    apiRequest<{ transfer: ProjectTransferView | null }>(`/projects/${seg(projectId)}/transfer`, { signal }),
  cancelTransfer: (projectId: Id) => apiRequest<void>(`/projects/${seg(projectId)}/transfer`, { method: 'DELETE' }),
  transfer: (projectId: Id, userId: Id) =>
    apiRequest<void>(`/projects/${seg(projectId)}/transfer`, { method: 'POST', body: { userId } }),
  eligiblePrincipals: (projectId: Id, signal?: AbortSignal) =>
    apiRequest<EligiblePrincipals>(`/projects/${seg(projectId)}/eligible-principals`, { signal }),
  accessReport: (projectId: Id, signal?: AbortSignal) =>
    apiRequest<ProjectAccessReport>(`/projects/${seg(projectId)}/access`, { signal }),
};

export const secretApi = {
  list: (filter: { projectId?: Id; domain?: string }, signal?: AbortSignal) =>
    apiRequest<SecretSummary[]>('/secrets', { query: filter, signal }),
  create: (input: CreateSecretInput) => apiRequest<SecretSummary>('/secrets', { method: 'POST', body: input }),
  update: (id: Id, input: UpdateSecretInput) =>
    apiRequest<SecretSummary>(`/secrets/${seg(id)}`, { method: 'PATCH', body: input }),
  remove: (id: Id, expectedVersion: number) =>
    apiRequest<void>(`/secrets/${seg(id)}`, { method: 'DELETE', query: { expectedVersion } }),
  reveal: (id: Id) => apiRequest<SecretPayload>(`/secrets/${seg(id)}/reveal`, { method: 'POST' }),
  move: (id: Id, input: MoveSecretInput) =>
    apiRequest<SecretSummary>(`/secrets/${seg(id)}/move`, { method: 'POST', body: input }),
  copy: (id: Id, input: CopySecretInput) =>
    apiRequest<SecretSummary>(`/secrets/${seg(id)}/copy`, { method: 'POST', body: input }),
};

export const grantApi = {
  list: (filter: { projectId?: Id; targetType?: TargetType; targetId?: Id }, signal?: AbortSignal) =>
    apiRequest<AccessGrant[]>('/grants', { query: filter, signal }),
  create: (input: GrantRequest) => apiRequest<AccessGrant>('/grants', { method: 'POST', body: input }),
  revoke: (id: Id) => apiRequest<{ revoked: boolean }>(`/grants/${seg(id)}`, { method: 'DELETE' }),
};

/** The signed-in user's own groups for their personal project; `version` guards concurrent edits (409). */
export const layoutApi = {
  get: () => apiRequest<SavedLayout>('/me/personal-layout'),
  save: (layout: SavedLayout) => apiRequest<SavedLayout>('/me/personal-layout', { method: 'PUT', body: layout }),
};
