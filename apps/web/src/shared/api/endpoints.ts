import type {
  AccessGrant, AuditEvent, Category, CreateSecretInput, GrantRequest, Id, Invitation, MoveSecretInput, Project,
  ProjectMember, ProjectRole, PublicUser, SecretPayload, SecretSummary, UpdateSecretInput, UserStatus,
} from '../model/types';
import { apiRequest } from './client';

/** Typed wrappers: one per `apps/api` route used by the web admin. */
const seg = (value: string) => encodeURIComponent(value);

export const authApi = {
  me: () => apiRequest<PublicUser>('/me'),
  login: (email: string, password: string) =>
    apiRequest<{ user: PublicUser }>('/auth/login', { method: 'POST', body: { email, password, clientType: 'web' } }),
  register: (inviteToken: string, name: string, password: string) =>
    apiRequest<{ userId: Id }>('/auth/register', { method: 'POST', body: { inviteToken, name, password } }),
  logout: () => apiRequest<void>('/auth/logout', { method: 'POST' }),
};

export const adminApi = {
  invite: (email: string) => apiRequest<Invitation>('/auth/invitations', { method: 'POST', body: { email } }),
  setUserStatus: (userId: Id, status: Extract<UserStatus, 'active' | 'disabled'>) =>
    apiRequest<PublicUser>(`/admin/users/${seg(userId)}/status`, { method: 'PATCH', body: { status } }),
  auditLogs: (limit = 200) => apiRequest<AuditEvent[]>('/audit-logs', { query: { limit } }),
};

export const projectApi = {
  list: () => apiRequest<Project[]>('/projects'),
  create: (name: string, workspaceId?: Id) =>
    apiRequest<Project>('/projects', { method: 'POST', body: { name, workspaceId } }),
  createCategory: (projectId: Id, name: string, slug?: string) =>
    apiRequest<Category>(`/projects/${seg(projectId)}/categories`, { method: 'POST', body: { name, slug } }),
  addMember: (projectId: Id, userId: Id, role: ProjectRole) =>
    apiRequest<ProjectMember>(`/projects/${seg(projectId)}/members`, { method: 'POST', body: { userId, role } }),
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
};

export const grantApi = {
  create: (input: GrantRequest) => apiRequest<AccessGrant>('/grants', { method: 'POST', body: input }),
  revoke: (id: Id) => apiRequest<{ revoked: boolean }>(`/grants/${seg(id)}`, { method: 'DELETE' }),
};
