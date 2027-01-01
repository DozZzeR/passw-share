import {
  canAdministerProject,
  canCreateProject, canCreateSecret, canGrantAccess, canManageCategories,
  canManageProjectMembers, canManageProjectRole, canMoveSecret, canPreserveSecretGrant, canRevokeAccess,
  canRotateDeksForUser, evaluateProjectAccess, evaluateSecretAccess, hasAccess, isAgentEmail,
  isPrivateProject, isProjectAgent, resolveTargetProject,
} from './access.js';
import {
  attachProjectCapabilities, evaluateAccountCapabilities, evaluateProjectCapabilities, evaluateSecretCapabilities, explainProjectAccess,
  queryEligiblePrincipals, queryProjectMemberDetails,
} from './capabilities.js';
import type {
  AccountCapabilities, EligiblePrincipals, ProjectAccessReport, ProjectCapabilities, ProjectMemberDetail,
  SecretCapabilities,
} from './capabilities.js';
import type { MoveDestination } from './access.js';
import { makeAuditEvent } from './audit.js';
import type { SnapshotScope, VaultChange, VaultCrypto, VaultLock, VaultStore } from './ports.js';
import { DomainError } from './types.js';
import type {
  AccessGrant, AuditAction, AuditEvent, AuditMeta, Category, DomainErrorCode, GrantFilter, GrantRequest,
  GrantTarget, Id, Project, ProjectMember, ProjectRole, RevealedSecret, Secret, SecretMetadata, SecretPayload,
  SecretDirectory, SecretKnownBy, SecretSummary, User, UserStatus, VaultSnapshot, Workspace, WorkspaceKind,
} from './types.js';
import {
  queryCategories, queryGrants, queryProjectMembers, queryUsers, queryWorkspaces,
} from './vault-queries.js';

export interface Registration {
  email: string;
  name: string;
  passwordHash: string;
  /** Server-level right to create shared projects (the server's default for new users). */
  canCreateProjects?: boolean;
  invitedBy?: Id;
  invitedAt?: string;
}

/** A shared project as server admins see it: metadata and members, never secrets. */
export interface ManagedProject extends Project {
  members: ProjectMember[];
}

/** Workspace that holds shared projects created without an explicit workspace. */
export const SHARED_WORKSPACE_ID = 'shared-projects';

export interface RegistrationResult {
  userId: Id;
  workspaceId: Id;
  projectId: Id;
}

export interface CreateWorkspace {
  name: string;
  kind: Exclude<WorkspaceKind, 'personal'>;
}

export interface CreateProject {
  name: string;
  workspaceId?: Id;
  description?: string;
}

export interface UpdateProject {
  name?: string;
  description?: string;
}

export const PROJECT_DESCRIPTION_MAX = 500;

export interface CreateSecret extends SecretMetadata {
  projectId: Id;
  categoryId?: Id;
  payload: SecretPayload;
}

export interface UpdateSecret extends SecretMetadata {
  preserveUrl?: boolean;
  revokeShares?: boolean;
  /**
   * User IDs of the "Has access" list the client showed when the edit started. When given, the
   * update fails with VERSION_CONFLICT if that list has changed since, so a revoke decision (or the
   * decision not to revoke) is never applied to shares the user did not see.
   */
  sharesSeen?: readonly Id[];
  expectedVersion: number;
  payload: SecretPayload;
}

export interface MoveSecret extends MoveDestination {
  expectedVersion: number;
}

export interface CreateCategory {
  name: string;
  slug?: string;
}

export interface MemberCandidate {
  userId: Id;
  name: string;
  email: string;
  invitedByName?: string;
  invitedAt?: string;
}

export interface AddProjectMember {
  userId?: Id;
  email?: string;
  role: ProjectRole;
}

/** Audit actions that callers outside the vault (the auth layer) may record. */
export type ExternalAuditAction =
  | 'auth.login' | 'auth.login_failed' | 'auth.password_accepted' | 'auth.login_locked' | 'auth.logout' | 'auth.connect_code_issued' | 'auth.refresh_replayed'
  | 'user.invited' | 'user.invitation_revoked' | 'user.totp_enabled' | 'user.totp_disabled' | 'user.totp_recovery_used'
  | 'project.role_requested' | 'project.role_request_approved' | 'project.role_request_rejected'
  | 'project.transfer_requested' | 'project.transfer_cancelled'
  | 'server.backup_requested' | 'server.restore_requested'
  | 'agent.created' | 'agent.status_changed' | 'agent.key_created' | 'agent.key_revoked';

export type ExternalAuditEvent = {
  [Action in ExternalAuditAction]: {
    actorId: Id | null;
    action: Action;
    targetId: Id;
    meta?: AuditMeta[Action];
  }
}[ExternalAuditAction];

export type ManagedUserStatus = Extract<UserStatus, 'active' | 'disabled'>;

export interface RotationReport {
  rotated: Id[];
  skipped: Id[];
  failures: { secretId: Id; code: DomainErrorCode }[];
  /** Point-in-time check for retirement after writers have switched to the new KEK. */
  referencedKekVersions: number[];
}

const retry = Symbol('routing changed');
const MAX_ROUTING_RETRIES = 5;

function required(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new DomainError('INVALID_INPUT');
  }
  return value;
}

function metadata({ title, url, domain, username }: SecretMetadata): SecretMetadata {
  if ([url, domain, username].some((value) => value !== undefined && typeof value !== 'string')) {
    throw new DomainError('INVALID_INPUT');
  }
  return { title: required(title), url, domain, username };
}

/**
 * The URL is the page where sign-in starts; the domain used for autofill matching is its hostname.
 * A domain is only kept as sent when there is no usable URL (older entries, API clients without one).
 */
export function loginDomainOf(url: string | undefined): string | undefined {
  const raw = url?.trim();
  if (!raw) return undefined;
  for (const candidate of [raw, `https://${raw}`]) {
    try {
      const host = new URL(candidate).hostname.toLowerCase().replace(/\.+$/, '');
      if (host && (host.includes('.') || host === 'localhost')) return host;
    } catch {
      // try the next form
    }
  }
  return undefined;
}

function withLoginDomain<T extends SecretMetadata>(details: T): T {
  const derived = loginDomainOf(details.url);
  return derived ? { ...details, domain: derived } : details;
}

function summary(secret: SecretSummary): SecretSummary {
  const { id, projectId, categoryId, title, domain, username, version } = secret;
  return { id, projectId, categoryId, title, domain, username, version };
}

/**
 * Other users who hold a live direct read grant on a secret in the actor's own personal vault: the
 * "Has access" list the owner sees and may revoke on rotation. Undefined outside the owner's vault.
 */
function knownByOf(snapshot: SecretDirectory, actorId: Id, secret: SecretSummary): SecretKnownBy[] | undefined {
  const project = snapshot.projects.get(secret.projectId);
  const workspace = project && snapshot.workspaces.get(project.workspaceId);
  if (!project?.isPersonal || workspace?.kind !== 'personal' || workspace.ownerUserId !== actorId) return undefined;
  const seen = new Set<Id>();
  for (const grant of snapshot.grants.values()) {
    if (grant.revokedAt != null || grant.targetType !== 'secret' || grant.targetId !== secret.id) continue;
    if (grant.principalType !== 'user' || grant.principalId === actorId) continue;
    if (!hasAccess(grant.level, 'read')) continue;
    seen.add(grant.principalId);
  }
  return [...seen]
    .map((id) => ({ id, name: snapshot.users.get(id)?.name ?? id }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function withKnownBy(snapshot: SecretDirectory, actorId: Id, secret: SecretSummary): SecretSummary {
  const base = summary(secret);
  const knownBy = knownByOf(snapshot, actorId, secret);
  return knownBy?.length ? { ...base, knownBy } : base;
}

function sameIdSet(a: readonly Id[], b: readonly Id[]): boolean {
  const left = new Set(a);
  return left.size === new Set(b).size && b.every((id) => left.has(id));
}

function normalizeEmail(email: unknown): string {
  return required(email).trim().toLowerCase();
}

function slugify(value: string): string {
  const slug = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!slug) throw new DomainError('INVALID_INPUT');
  return slug;
}

function isAdmin(user: User | undefined): user is User {
  return user?.status === 'active' && (user.systemRole === 'admin' || user.systemRole === 'super_admin');
}

const externalAuditActions: readonly AuditAction[] = [
  'auth.login', 'auth.login_failed', 'auth.password_accepted', 'auth.login_locked', 'auth.logout', 'user.invitation_revoked', 'auth.connect_code_issued', 'auth.refresh_replayed',
  'server.backup_requested', 'server.restore_requested', 'user.invited', 'user.totp_enabled', 'user.totp_disabled', 'user.totp_recovery_used', 'agent.created', 'agent.status_changed', 'agent.key_created', 'agent.key_revoked',
  'project.role_requested', 'project.role_request_approved', 'project.role_request_rejected',
  'project.transfer_requested', 'project.transfer_cancelled',
];

const isSuperAdmin = (user: User | undefined): boolean => user?.status === 'active' && user.systemRole === 'super_admin';

function secretMeta(secret: Secret): AuditMeta['secret.created'] {
  return { projectId: secret.projectId, categoryId: secret.categoryId ?? null, version: secret.version };
}

function grantMeta(grant: AccessGrant): AuditMeta['grant.created'] {
  return { targetType: grant.targetType, targetId: grant.targetId, level: grant.level };
}

function approve(allowed: boolean): void {
  if (!allowed) throw new DomainError('FORBIDDEN');
}

function checkVersion(secret: Secret, expected: number): void {
  if (secret.version !== expected) throw new DomainError('VERSION_CONFLICT');
}

function isTeamProject(snapshot: SecretDirectory, projectId: Id): boolean {
  const project = snapshot.projects.get(projectId);
  const workspace = project && snapshot.workspaces.get(project.workspaceId);
  return !!project && !project.isPersonal && !!workspace && workspace.kind !== 'personal';
}

function secretTarget(targetId: Id): GrantTarget {
  return { targetType: 'secret', targetId };
}

function secretRecord(snapshot: VaultSnapshot, id: Id): Secret {
  const secret = snapshot.secrets.get(id);
  if (!secret) throw new DomainError('NOT_FOUND');
  return secret;
}

function liveSecretGrants(snapshot: VaultSnapshot, secretId: Id): AccessGrant[] {
  return [...snapshot.grants.values()].filter((grant) =>
    grant.targetType === 'secret' && grant.targetId === secretId && grant.revokedAt == null);
}

/** Projects a user appears in: as a member, or as the owner of a personal vault. */
function invitation(users: ReadonlyMap<Id, User>, user: User): Pick<MemberCandidate, 'invitedByName' | 'invitedAt'> {
  if (!user.invitedBy || !user.invitedAt) return {};
  return { invitedAt: user.invitedAt, invitedByName: users.get(user.invitedBy)?.name ?? user.invitedBy };
}

function projectAgents(snapshot: VaultSnapshot, projectId: Id): User[] {
  return [...snapshot.users.values()].filter((user) => user.status !== 'deleted' && isProjectAgent(user, projectId));
}

function userProjects(snapshot: VaultSnapshot, userId: Id): Id[] {
  const projects = new Set(snapshot.projectMembers.filter((m) => m.userId === userId).map((m) => m.projectId));
  const agentProject = snapshot.users.get(userId)?.agentProjectId;
  if (agentProject) projects.add(agentProject);
  for (const project of snapshot.projects.values()) {
    if (project.isPersonal && snapshot.workspaces.get(project.workspaceId)?.ownerUserId === userId) projects.add(project.id);
  }
  return [...projects].sort();
}

function sameIds(left: readonly Id[], right: readonly Id[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

export class VaultService {
  constructor(
    private readonly store: VaultStore,
    private readonly crypto: VaultCrypto,
    private readonly options: { allowPersonalVaults?: boolean } = {},
  ) {}

  private allowPersonalWrite(snapshot: VaultSnapshot, projectId: Id): boolean {
    return this.options.allowPersonalVaults !== false || !this.isPrivate(snapshot, projectId);
  }

  async registerUser(input: Registration): Promise<RegistrationResult> {
    const email = normalizeEmail(input.email);
    const user: User = {
      id: this.crypto.generateId(), email, name: required(input.name), passwordHash: required(input.passwordHash),
      systemRole: 'user', status: 'active', revocationEpoch: 0, canCreateProjects: input.canCreateProjects === true,
      ...(input.invitedBy && input.invitedAt ? { invitedBy: input.invitedBy, invitedAt: input.invitedAt } : {}),
    };
    const workspace: Workspace = {
      id: this.crypto.generateId(), kind: 'personal', name: 'Personal', ownerUserId: user.id,
    };
    const project: Project = {
      id: this.crypto.generateId(), workspaceId: workspace.id, name: 'Personal', createdBy: user.id, isPersonal: true,
    };
    return this.store.withLocks(['system:bootstrap', `email:${email}`], async () => {
      const snapshot = await this.store.read({ projects: [] });
      if ([...snapshot.users.values()].some((existing) => existing.email.trim().toLowerCase() === email)) {
        throw new DomainError('DUPLICATE_EMAIL');
      }
      await this.commit({
        users: [user], workspaces: [workspace], projects: [project],
        audit: [this.event(user.id, 'user.registered', user.id, { projectId: project.id })],
      });
      return { userId: user.id, workspaceId: workspace.id, projectId: project.id };
    });
  }

  /** Creates the first super_admin on an empty vault; fails with CONFLICT once any user exists. */
  async bootstrapSuperAdmin(input: Registration): Promise<RegistrationResult> {
    const email = normalizeEmail(input.email);
    const user: User = {
      id: this.crypto.generateId(), email, name: required(input.name), passwordHash: required(input.passwordHash),
      systemRole: 'super_admin', status: 'active', revocationEpoch: 0,
    };
    const workspace: Workspace = {
      id: this.crypto.generateId(), kind: 'personal', name: 'Personal', ownerUserId: user.id,
    };
    const project: Project = {
      id: this.crypto.generateId(), workspaceId: workspace.id, name: 'Personal', createdBy: user.id, isPersonal: true,
    };
    return this.store.withLocks(['system:bootstrap', `email:${email}`], async () => {
      const snapshot = await this.store.read({ projects: [] });
      if (snapshot.users.size > 0) throw new DomainError('CONFLICT');
      await this.commit({
        users: [user], workspaces: [workspace], projects: [project],
        audit: [this.event(user.id, 'user.bootstrapped', user.id, { projectId: project.id })],
      });
      return { userId: user.id, workspaceId: workspace.id, projectId: project.id };
    });
  }

  async createWorkspace(actorId: Id, input: CreateWorkspace): Promise<Workspace> {
    const name = required(input.name);
    if (input.kind !== 'company' && input.kind !== 'client') throw new DomainError('INVALID_INPUT');
    const workspace: Workspace = { id: this.crypto.generateId(), kind: input.kind, name };
    return this.store.withLocks([`workspace:${workspace.id}`], async () => {
      const snapshot = await this.store.read();
      approve(isAdmin(snapshot.users.get(actorId)));
      await this.commit({
        workspaces: [workspace],
        audit: [this.event(actorId, 'workspace.created', workspace.id, { kind: input.kind })],
      });
      return workspace;
    });
  }

  async createProject(actorId: Id, input: CreateProject): Promise<Project> {
    const name = required(input.name);
    const requestedWorkspace = input.workspaceId;
    const workspaceId = requestedWorkspace ?? SHARED_WORKSPACE_ID;
    const description = (input.description ?? '').trim();
    if (description.length > PROJECT_DESCRIPTION_MAX) throw new DomainError('INVALID_INPUT');
    const project: Project = {
      id: this.crypto.generateId(), workspaceId, name, createdBy: actorId, isPersonal: false,
      ...(description ? { description } : {}),
    };
    return this.store.withLocks([`workspace:${workspaceId}`], async () => {
      const snapshot = await this.store.read({ projects: 'all' });
      const workspace = snapshot.workspaces.get(workspaceId);
      approve(canCreateProject(snapshot, actorId, workspace));
      if (requestedWorkspace !== undefined) {
        if (!workspace) throw new DomainError('NOT_FOUND');
        const actor = snapshot.users.get(actorId);
        const canUseWorkspace = isAdmin(actor) || snapshot.projectMembers.some((member) =>
          member.userId === actorId && member.role === 'project_admin' &&
          snapshot.projects.get(member.projectId)?.workspaceId === workspace.id);
        approve(canUseWorkspace);
      }
      await this.commit({
        workspaces: workspace ? [] : [{ id: workspaceId, name: 'Shared projects', kind: 'company' }],
        projects: [project],
        projectMembers: [{ userId: actorId, projectId: project.id, role: 'project_admin' }],
        audit: [this.event(actorId, 'project.created', project.id, { workspaceId })],
      });
      return project;
    });
  }

  async createSecret(actorId: Id, input: CreateSecret): Promise<SecretSummary> {
    const { projectId, categoryId, payload } = input;
    const details = withLoginDomain(metadata(input));
    const id = this.crypto.generateId();
    return this.store.withLocks([`project:${projectId}`, `secret:${id}`], async () => {
      const snapshot = await this.store.read({ projects: [projectId] });
      approve(canCreateSecret(snapshot, actorId, { projectId, categoryId }));
      approve(this.allowPersonalWrite(snapshot, projectId));
      const secret: Secret = {
        ...details, id, projectId, categoryId, envelope: this.crypto.encryptSecret(id, payload),
        createdBy: actorId, updatedBy: actorId, version: 1, envelopeRevision: 1,
      };
      await this.commit({
        secret: { id, expected: null, value: secret },
        audit: [this.event(actorId, 'secret.created', id, secretMeta(secret))],
      });
      return summary(secret);
    });
  }

  async listSecrets(actorId: Id, projectId?: Id, domain?: string, teamOnly = false): Promise<SecretSummary[]> {
    const wanted = domain?.trim().toLowerCase();
    const snapshot = this.store.readSecretDirectory
      ? await this.store.readSecretDirectory(actorId, projectId, wanted)
      : await this.store.read();
    return [...snapshot.secrets.values()]
      .filter((secret) => (projectId === undefined || secret.projectId === projectId) &&
        (!teamOnly || isTeamProject(snapshot, secret.projectId)) &&
        (wanted === undefined || secret.domain?.trim().toLowerCase() === wanted) &&
        hasAccess(evaluateSecretAccess(snapshot, actorId, secret.id), 'see'))
      .map((secret) => withKnownBy(snapshot, actorId, secret));
  }

  async getUser(userId: Id): Promise<User | undefined> {
    if (this.store.findUserById) return this.store.findUserById(userId);
    return (await this.store.read()).users.get(userId);
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    const wanted = normalizeEmail(email);
    if (this.store.findUserByEmail) return this.store.findUserByEmail(wanted);
    const { users } = await this.store.read();
    return [...users.values()].find((user) => user.email.trim().toLowerCase() === wanted);
  }

  /** A project's agents, their keys and what they may read belong to its admin alone; server roles do not count. */
  async canManageAgents(actorId: Id, projectId: Id): Promise<boolean> {
    return canAdministerProject(await this.store.read({ projects: [projectId] }), actorId, projectId);
  }

  /** Creates the service account of a project's AI agent: no password sign-in, no personal vault. */
  async registerAgent(actorId: Id, projectId: Id, input: Omit<Registration, 'canCreateProjects'>): Promise<User> {
    const email = normalizeEmail(input.email);
    if (!isAgentEmail(email)) throw new DomainError('INVALID_INPUT');
    const user: User = {
      id: this.crypto.generateId(), email, name: required(input.name), passwordHash: required(input.passwordHash),
      systemRole: 'user', status: 'active', revocationEpoch: 0, canCreateProjects: false, agentProjectId: projectId,
    };
    return this.store.withLocks([`email:${email}`, `project:${projectId}`], async () => {
      const snapshot = await this.store.read({ projects: [projectId] });
      approve(canAdministerProject(snapshot, actorId, projectId));
      await this.commit({ users: [user], audit: [this.event(actorId, 'user.registered', user.id, { projectId })] });
      return user;
    });
  }

  /**
   * Stores a new password hash and advances the revocation epoch, which invalidates every session and
   * connect code issued before. The caller verifies the old password (or is the server operator);
   * `expectedHash` rejects the write if the password changed after that check.
   */
  async changePasswordHash(
    userId: Id, passwordHash: string, options: { via: 'self' | 'server'; expectedHash?: string },
  ): Promise<{ revocationEpoch: number }> {
    const target = await this.getUser(userId);
    if (!target || target.status === 'deleted') throw new DomainError('NOT_FOUND');
    return this.store.withLocks([`email:${normalizeEmail(target.email)}`], async () => {
      const current = await this.getUser(userId);
      if (!current || current.status === 'deleted') throw new DomainError('NOT_FOUND');
      if (options.expectedHash !== undefined && current.passwordHash !== options.expectedHash) {
        throw new DomainError('VERSION_CONFLICT');
      }
      const revocationEpoch = (current.revocationEpoch ?? 0) + 1;
      await this.commit({
        users: [{ ...current, revocationEpoch }],
        passwordChanges: [{ userId, passwordHash: required(passwordHash) }],
        audit: [this.event(userId, 'user.password_changed', userId, { revocationEpoch, via: options.via })],
      });
      return { revocationEpoch };
    });
  }

  /**
   * Admins manage users; only super admins manage admins; nobody changes their own status.
   * A project's agent is its admin's: server admins may only disable it.
   */
  async setUserStatus(actorId: Id, userId: Id, status: ManagedUserStatus): Promise<User> {
    if (status !== 'active' && status !== 'disabled') throw new DomainError('INVALID_INPUT');
    const target = await this.getUser(userId);
    if (!target || target.status === 'deleted') throw new DomainError('NOT_FOUND');
    const agentProject = target.agentProjectId;
    return this.store.withLocks([
      `email:${normalizeEmail(target.email)}`, ...(agentProject ? [`project:${agentProject}` as const] : []),
    ], async () => {
      const snapshot = await this.store.read();
      const actor = snapshot.users.get(actorId);
      const current = snapshot.users.get(userId);
      const ownAgent = agentProject !== undefined && isProjectAgent(current, agentProject) &&
        canAdministerProject(snapshot, actorId, agentProject);
      approve((isAdmin(actor) || ownAgent) && actorId !== userId);
      if (!current || current.status === 'deleted') throw new DomainError('NOT_FOUND');
      approve(current.systemRole === 'user' || actor?.systemRole === 'super_admin');
      approve(ownAgent || status === 'disabled' || !isAgentEmail(current.email));
      const currentEpoch = current.revocationEpoch ?? 0;
      const revocationEpoch = status !== 'active' ? currentEpoch + 1 : currentEpoch;
      const updated: User = { ...current, status, revocationEpoch };
      await this.commit({
        users: [updated],
        audit: [this.event(actorId, 'user.status_changed', userId, { previous: current.status, current: status, status, revocationEpoch })],
      });
      return updated;
    });
  }

  async listWorkspaces(actorId: Id): Promise<Workspace[]> {
    return queryWorkspaces(await this.store.read({ projects: 'all' }), actorId);
  }

  async listProjects(actorId: Id, teamOnly = false): Promise<Project[]> {
    const snapshot = await this.store.read();
    const active = snapshot.users.get(actorId)?.status === 'active';
    return [...snapshot.projects.values()].filter((project) =>
      (!teamOnly || isTeamProject(snapshot, project.id)) &&
      (hasAccess(evaluateProjectAccess(snapshot, actorId, project.id), 'see') ||
        (active && snapshot.projectMembers.some((member) => member.projectId === project.id && member.userId === actorId))));
  }

  async listCategories(actorId: Id, projectId: Id, teamOnly = false): Promise<Category[]> {
    const snapshot = await this.store.read();
    if (teamOnly) approve(isTeamProject(snapshot, projectId));
    return queryCategories(snapshot, actorId, projectId);
  }

  async listProjectMembers(actorId: Id, projectId: Id): Promise<ProjectMember[]> {
    return queryProjectMembers(await this.store.read({ projects: [projectId] }), actorId, projectId);
  }

  async listGrants(actorId: Id, filter?: GrantFilter): Promise<AccessGrant[]> {
    const projects = filter?.projectId === undefined ? 'all' : [filter.projectId];
    return queryGrants(await this.store.read({ projects, secrets: {}, envelopes: false }), actorId, filter);
  }

  /** Deleted accounts are tombstones for the audit trail and are not listed. */
  async listUsers(actorId: Id): Promise<User[]> {
    return queryUsers(await this.store.read({ projects: [] }), actorId).filter((user) => user.status !== 'deleted');
  }

  /** People whose sign-in trouble concerns the actor: all for a server admin, else own members and the actor. */
  async listSupervisedUsers(actorId: Id): Promise<User[]> {
    const snapshot = await this.store.read({ projects: 'all', secrets: {}, envelopes: false });
    const actor = snapshot.users.get(actorId);
    if (actor?.status !== 'active') return [];
    const managed = new Set(snapshot.projectMembers
      .filter((member) => member.userId === actorId && member.role === 'project_admin').map((member) => member.projectId));
    const ids = new Set([actorId, ...snapshot.projectMembers
      .filter((member) => managed.has(member.projectId)).map((member) => member.userId)]);
    return [...snapshot.users.values()]
      .filter((user) => user.status !== 'deleted' && (isAdmin(actor) || ids.has(user.id)));
  }

  /** Admins and super admins: grant or withdraw the right to create shared projects. */
  async setUserPermissions(actorId: Id, userId: Id, input: { canCreateProjects: boolean }): Promise<User> {
    if (typeof input.canCreateProjects !== 'boolean') throw new DomainError('INVALID_INPUT');
    const target = await this.getUser(userId);
    if (!target || target.status === 'deleted') throw new DomainError('NOT_FOUND');
    return this.store.withLocks([`email:${normalizeEmail(target.email)}`], async () => {
      const snapshot = await this.store.read({ projects: [] });
      const actor = snapshot.users.get(actorId);
      const current = snapshot.users.get(userId);
      approve(isAdmin(actor));
      if (!current || current.status === 'deleted') throw new DomainError('NOT_FOUND');
      approve(current.systemRole === 'user' || actor?.systemRole === 'super_admin');
      const updated: User = { ...current, canCreateProjects: input.canCreateProjects };
      await this.commit({
        users: [updated],
        audit: [this.event(actorId, 'user.permissions_changed', userId, { canCreateProjects: input.canCreateProjects })],
      });
      return updated;
    });
  }

  /** Server admins see every shared project and its members (never secrets) so they can manage ownership. */
  async listManagedProjects(actorId: Id): Promise<ManagedProject[]> {
    const snapshot = await this.store.read({ projects: 'all' });
    approve(isAdmin(snapshot.users.get(actorId)));
    return [...snapshot.projects.values()]
      .filter((project) => !isPrivateProject(snapshot, project))
      .map((project) => ({
        ...project, members: snapshot.projectMembers.filter((member) => member.projectId === project.id),
      }));
  }

  /**
   * Name and description. A shared project is edited by its project_admin;
   * a personal vault by its owner, description only (its name is fixed).
   */
  async updateProject(actorId: Id, projectId: Id, input: UpdateProject): Promise<Project> {
    const name = input.name === undefined ? undefined : required(input.name);
    const description = input.description === undefined ? undefined : input.description.trim();
    if (description !== undefined && description.length > PROJECT_DESCRIPTION_MAX) throw new DomainError('INVALID_INPUT');
    if (name === undefined && description === undefined) throw new DomainError('INVALID_INPUT');
    return this.store.withLocks([`project:${projectId}`], async () => {
      const snapshot = await this.store.read({ projects: [projectId] });
      const project = snapshot.projects.get(projectId);
      if (!project) throw new DomainError('NOT_FOUND');
      const actor = snapshot.users.get(actorId);
      if (project.isPersonal) {
        approve(actor?.status === 'active' && project.createdBy === actorId && name === undefined);
      } else {
        approve(canAdministerProject(snapshot, actorId, projectId));
      }
      const nextDescription = description ?? project.description ?? '';
      const updated: Project = { ...project, ...(name ? { name } : {}) };
      if (nextDescription) updated.description = nextDescription;
      else delete updated.description;
      const fields = [...(name !== undefined ? ['name'] : []), ...(description !== undefined ? ['description'] : [])];
      await this.commit({ projects: [updated], audit: [this.event(actorId, 'project.updated', projectId, { fields })] });
      return updated;
    });
  }

  /**
   * The project_admin hands a shared project to another of its members: they become its one
   * project_admin and the previous one becomes lead.
   */
  async transferProject(actorId: Id, projectId: Id, toUserId: Id): Promise<ManagedProject> {
    return this.handOver(actorId, projectId, toUserId, (snapshot) => canAdministerProject(snapshot, actorId, projectId));
  }

  /**
   * Carries out a super admin's transfer, for a project whose admin is gone. Callers announce it to
   * the members first and wait. Never to an outsider or to the super admin: only the project's own
   * admin lets people in, so a server admin cannot reach its secrets through an account they control.
   */
  async completeServerTransfer(actorId: Id, projectId: Id, toUserId: Id): Promise<ManagedProject> {
    return this.handOver(actorId, projectId, toUserId, (snapshot) => isSuperAdmin(snapshot.users.get(actorId)));
  }

  /** Whether a super admin may ask for this transfer; throws as completeServerTransfer would. */
  async checkServerTransfer(actorId: Id, projectId: Id, toUserId: Id): Promise<void> {
    const snapshot = await this.store.read({ projects: [projectId] });
    this.transferMembers(snapshot, actorId, projectId, required(toUserId), isSuperAdmin(snapshot.users.get(actorId)));
  }

  /** Members of a shared project see its pending transfer; its admin and super admins may cancel it. */
  async projectTransferPolicy(actorId: Id, projectId: Id): Promise<{ canCancel: boolean }> {
    const snapshot = await this.store.read({ projects: [projectId] });
    const actor = snapshot.users.get(actorId);
    const project = snapshot.projects.get(projectId);
    const member = snapshot.projectMembers.some((m) => m.projectId === projectId && m.userId === actorId);
    // Outsiders get the same answer as for an unknown ID.
    approve(project !== undefined && !isPrivateProject(snapshot, project) &&
      actor?.status === 'active' && (member || isSuperAdmin(actor)));
    return { canCancel: isSuperAdmin(actor) || canAdministerProject(snapshot, actorId, projectId) };
  }

  /** The project and its members, once the transfer is known to be allowed. */
  private transferMembers(snapshot: VaultSnapshot, actorId: Id, projectId: Id, newOwnerId: Id, allowed: boolean) {
    const project = snapshot.projects.get(projectId);
    if (!project) throw new DomainError('NOT_FOUND');
    approve(allowed && !isPrivateProject(snapshot, project) && newOwnerId !== actorId);
    const members = snapshot.projectMembers.filter((member) => member.projectId === projectId);
    const target = members.find((member) => member.userId === newOwnerId);
    if (!target || target.role === 'project_admin' || snapshot.users.get(newOwnerId)?.status !== 'active') {
      throw new DomainError('INVALID_INPUT');
    }
    return { project, members };
  }

  private async handOver(
    actorId: Id, projectId: Id, toUserId: Id, allowed: (snapshot: VaultSnapshot) => boolean,
  ): Promise<ManagedProject> {
    const newOwnerId = required(toUserId);
    return this.store.withLocks([`project:${projectId}`], async () => {
      const snapshot = await this.store.read({ projects: [projectId] });
      const { project, members } = this.transferMembers(snapshot, actorId, projectId, newOwnerId, allowed(snapshot));
      const demoted = members
        .filter((member) => member.role === 'project_admin' && member.userId !== newOwnerId)
        .map((member): ProjectMember => ({ ...member, role: 'lead' }));
      const owner: ProjectMember = { projectId, userId: newOwnerId, role: 'project_admin' };
      // Keys issued under the previous admin die with the handover; the new one issues their own.
      const agents = projectAgents(snapshot, projectId).map((agent): User =>
        ({ ...agent, revocationEpoch: (agent.revocationEpoch ?? 0) + 1 }));
      await this.commit({
        users: agents,
        projectMembers: [...demoted, owner],
        audit: [this.event(actorId, 'project.transferred', projectId, {
          toUserId: newOwnerId, demotedUserIds: demoted.map((member) => member.userId),
        })],
      });
      const changed = new Set([newOwnerId, ...demoted.map((member) => member.userId)]);
      return {
        ...project,
        members: [...members.filter((member) => !changed.has(member.userId)), ...demoted, owner],
      };
    });
  }

  /** Server admins destroy a shared project with all its secrets. Personal vaults go only with their user. */
  async deleteProject(actorId: Id, projectId: Id): Promise<void> {
    return this.store.withLocks([`project:${projectId}`], async () => {
      const snapshot = await this.store.read({ projects: [projectId], secrets: {}, envelopes: false });
      approve(isAdmin(snapshot.users.get(actorId)));
      const project = snapshot.projects.get(projectId);
      if (!project) throw new DomainError('NOT_FOUND');
      approve(!isPrivateProject(snapshot, project));
      const agents = projectAgents(snapshot, projectId).map((agent): User =>
        ({ ...agent, agentProjectId: undefined, status: 'disabled', revocationEpoch: (agent.revocationEpoch ?? 0) + 1 }));
      await this.commit({
        users: agents,
        removedProjects: [projectId],
        audit: [this.event(actorId, 'project.deleted', projectId, { secretsDestroyed: snapshot.secrets.size })],
      });
    });
  }

  /**
   * Deletes a user: their personal vault is destroyed, memberships are dropped,
   * grants to them are revoked, and the account becomes a tombstone (its email is freed). Refused
   * with CONFLICT while the user is the project_admin of a shared project: transfer it first.
   */
  async deleteUser(actorId: Id, userId: Id): Promise<User> {
    const target = await this.getUser(userId);
    if (!target || target.status === 'deleted') throw new DomainError('NOT_FOUND');
    for (let attempt = 0; attempt < MAX_ROUTING_RETRIES; attempt += 1) {
      const touched = userProjects(await this.store.read({ projects: 'all' }), userId);
      const keys: VaultLock[] = [
        `email:${normalizeEmail(target.email)}`,
        ...touched.map((id): VaultLock => `project:${id}`),
      ];
      const result = await this.store.withLocks(keys, async () => {
        const snapshot = await this.store.read({ projects: 'all', secrets: {}, envelopes: false });
        if (!sameIds(userProjects(snapshot, userId), touched)) return retry;

        const actor = snapshot.users.get(actorId);
        const current = snapshot.users.get(userId);
        approve(isAdmin(actor) && actorId !== userId);
        if (!current || current.status === 'deleted') throw new DomainError('NOT_FOUND');
        approve(current.systemRole === 'user' || actor?.systemRole === 'super_admin');

        const personal = [...snapshot.projects.values()].filter((project) =>
          project.isPersonal && snapshot.workspaces.get(project.workspaceId)?.ownerUserId === userId);
        const personalIds = new Set(personal.map((project) => project.id));
        const memberships = snapshot.projectMembers.filter((member) =>
          member.userId === userId && !personalIds.has(member.projectId));
        if (memberships.some((member) => member.role === 'project_admin')) throw new DomainError('CONFLICT');

        const personalTargets = new Set([...personalIds,
          ...[...snapshot.categories.values()].filter((c) => personalIds.has(c.projectId)).map((c) => c.id),
          ...[...snapshot.secrets.values()].filter((s) => personalIds.has(s.projectId)).map((s) => s.id)]);
        const grantsToUser = [...snapshot.grants.values()].filter((grant) => grant.revokedAt == null &&
          grant.principalType === 'user' && grant.principalId === userId && !personalTargets.has(grant.targetId));
        const revoked = this.revoke(grantsToUser, actorId, 'deleted');
        const secretsDestroyed = [...snapshot.secrets.values()].filter((s) => personalIds.has(s.projectId)).length;
        const tombstone: User = {
          ...current,
          email: `deleted+${current.id}@deleted.invalid`,
          status: 'deleted',
          canCreateProjects: false,
          revocationEpoch: (current.revocationEpoch ?? 0) + 1,
        };
        await this.commit({
          users: [tombstone],
          removedProjectMembers: memberships.map(({ projectId }) => ({ projectId, userId })),
          grants: revoked.grants,
          removedProjects: [...personalIds],
          removedWorkspaces: [...new Set(personal.map((project) => project.workspaceId))],
          audit: [...revoked.audit, this.event(actorId, 'user.deleted', userId, {
            personalProjectId: personal[0]?.id ?? null, secretsDestroyed,
          })],
        });
        return tombstone;
      });
      if (result !== retry) return result;
    }
    throw new DomainError('CONFLICT');
  }

  async createCategory(actorId: Id, projectId: Id, input: CreateCategory): Promise<Category> {
    const name = required(input.name);
    const slug = slugify(input.slug ?? name);
    const category: Category = { id: this.crypto.generateId(), projectId, name, slug };
    return this.store.withLocks([`project:${projectId}`], async () => {
      const snapshot = await this.store.read({ projects: [projectId] });
      if (!snapshot.projects.has(projectId)) throw new DomainError('NOT_FOUND');
      approve(canManageCategories(snapshot, actorId, projectId));
      approve(this.allowPersonalWrite(snapshot, projectId));
      if ([...snapshot.categories.values()].some((existing) =>
        existing.projectId === projectId && existing.slug === slug)) throw new DomainError('CONFLICT');
      await this.commit({
        categories: [category],
        audit: [this.event(actorId, 'category.created', category.id, { projectId, slug })],
      });
      return category;
    });
  }

  /** A project has exactly one project_admin: the role changes hands only through transferProject. */
  async addProjectMember(actorId: Id, projectId: Id, input: AddProjectMember): Promise<ProjectMember> {
    return this.store.withLocks([`project:${projectId}`], async () => {
      const snapshot = await this.store.read({ projects: [projectId] });
      if (!snapshot.projects.has(projectId)) throw new DomainError('NOT_FOUND');
      approve(canAdministerProject(snapshot, actorId, projectId));
      if (input.role === 'project_admin') throw new DomainError('INVALID_INPUT');
      const member: ProjectMember = { projectId, userId: this.newMemberUser(snapshot, projectId, input).id, role: input.role };
      await this.commit({
        projectMembers: [member],
        audit: [this.event(actorId, 'project.member_added', projectId, { userId: member.userId, role: member.role })],
      });
      return member;
    });
  }

  /**
   * Whom an add would let in, for the project_admin to check first: the person's name and who invited
   * them to the server. A server admin can invite an account of their own under any name.
   */
  async describeCandidate(actorId: Id, projectId: Id, input: Omit<AddProjectMember, 'role'>): Promise<MemberCandidate> {
    const snapshot = await this.store.read({ projects: [projectId] });
    if (!snapshot.projects.has(projectId)) throw new DomainError('NOT_FOUND');
    approve(canAdministerProject(snapshot, actorId, projectId));
    const user = this.newMemberUser(snapshot, projectId, input);
    return { userId: user.id, name: user.name, email: user.email, ...invitation(snapshot.users, user) };
  }

  /** The active, non-agent user an add names (by ID or email) who is not yet a member of the project. */
  private newMemberUser(snapshot: VaultSnapshot, projectId: Id, input: Omit<AddProjectMember, 'role'>): User {
    let targetUser: User | undefined;
    if (input.userId) {
      targetUser = snapshot.users.get(required(input.userId));
    } else if (input.email) {
      const wanted = normalizeEmail(required(input.email));
      targetUser = [...snapshot.users.values()].find((u) => normalizeEmail(u.email) === wanted);
    } else {
      throw new DomainError('INVALID_INPUT');
    }
    if (!targetUser || targetUser.status !== 'active') throw new DomainError('INVALID_INPUT');
    if (isAgentEmail(targetUser.email)) throw new DomainError('FORBIDDEN');
    if (snapshot.projectMembers.some((existing) =>
      existing.projectId === projectId && existing.userId === targetUser.id)) throw new DomainError('CONFLICT');
    return targetUser;
  }

  /** Whether the actor approves role requests in a project. Member managers and project admins only. */
  async roleRequestPolicy(actorId: Id, projectId: Id): Promise<{ canApprove: boolean }> {
    const snapshot = await this.store.read({ projects: [projectId] });
    if (!snapshot.projects.get(projectId)) throw new DomainError('NOT_FOUND');
    approve(canManageProjectMembers(snapshot, actorId, projectId));
    return { canApprove: canAdministerProject(snapshot, actorId, projectId) };
  }

  /**
   * Checks a member manager's request to add someone to the project and names the user. Refused
   * when the actor could add them directly or may not manage the role.
   */
  async checkRoleRequest(actorId: Id, projectId: Id, input: AddProjectMember): Promise<{ userId: Id; role: ProjectRole }> {
    const snapshot = await this.store.read({ projects: [projectId] });
    if (!snapshot.projects.get(projectId)) throw new DomainError('NOT_FOUND');
    approve(canManageProjectRole(snapshot, actorId, projectId, input.role));
    if (canAdministerProject(snapshot, actorId, projectId)) throw new DomainError('INVALID_INPUT');
    return { userId: this.newMemberUser(snapshot, projectId, input).id, role: input.role };
  }

  /** Removes a project member; never the project_admin, who must transfer the project first. */
  async removeProjectMember(actorId: Id, projectId: Id, userId: Id): Promise<void> {
    const targetUserId = required(userId);
    return this.store.withLocks([`project:${projectId}`], async () => {
      const snapshot = await this.store.read({ projects: [projectId], secrets: {}, envelopes: false });
      const project = snapshot.projects.get(projectId);
      if (!project) throw new DomainError('NOT_FOUND');
      const members = snapshot.projectMembers.filter((member) => member.projectId === projectId);
      const target = members.find((member) => member.userId === targetUserId);
      if (!target) throw new DomainError('NOT_FOUND');
      approve(canManageProjectRole(snapshot, actorId, projectId, target.role));
      if (target.role === 'project_admin') throw new DomainError('CONFLICT');
      const directGrants = [...snapshot.grants.values()].filter((grant) =>
        grant.revokedAt == null && grant.principalType === 'user' && grant.principalId === targetUserId &&
        resolveTargetProject(snapshot, grant)?.id === projectId);
      const revoked = this.revoke(directGrants, actorId, 'manual');
      await this.commit({
        removedProjectMembers: [{ projectId, userId: targetUserId }],
        ...(revoked.grants.length ? { grants: revoked.grants } : {}),
        audit: [...revoked.audit, this.event(actorId, 'project.member_removed', projectId, { userId: targetUserId })],
      });
    });
  }

  /** Super admins promote or demote server admins; nobody changes their own role or another super_admin. */
  async setUserRole(actorId: Id, userId: Id, systemRole: 'admin' | 'user'): Promise<User> {
    if (systemRole !== 'admin' && systemRole !== 'user') throw new DomainError('INVALID_INPUT');
    const target = await this.getUser(userId);
    if (!target || target.status === 'deleted') throw new DomainError('NOT_FOUND');
    return this.store.withLocks([`email:${normalizeEmail(target.email)}`], async () => {
      const snapshot = await this.store.read({ projects: [] });
      const actor = snapshot.users.get(actorId);
      const current = snapshot.users.get(userId);
      approve(actor?.status === 'active' && actor.systemRole === 'super_admin' && actorId !== userId);
      if (!current || current.status === 'deleted') throw new DomainError('NOT_FOUND');
      approve(current.systemRole !== 'super_admin');
      if (isAgentEmail(current.email)) throw new DomainError('FORBIDDEN');
      const updated: User = { ...current, systemRole };
      await this.commit({
        users: [updated],
        audit: [this.event(actorId, 'user.role_changed', userId, { previous: current.systemRole, current: systemRole })],
      });
      return updated;
    });
  }

  async getAccountCapabilities(actorId: Id): Promise<AccountCapabilities> {
    return evaluateAccountCapabilities(await this.store.read({ projects: 'all' }), actorId, this.options);
  }

  async listProjectsWithCapabilities(actorId: Id, teamOnly = false): Promise<(Project & { membershipRole?: ProjectRole; capabilities: ProjectCapabilities })[]> {
    const snapshot = await this.store.read({ projects: 'all', secrets: {}, envelopes: false });
    const active = snapshot.users.get(actorId)?.status === 'active';
    // An agent has no project-wide access: it sees its project once a secret there is granted to it.
    const agentSees = (project: Project) => isProjectAgent(snapshot.users.get(actorId), project.id) &&
      evaluateProjectCapabilities(snapshot, actorId, project.id, this.options).secretsBrowse;
    return [...snapshot.projects.values()]
      .filter((project) =>
        (!teamOnly || isTeamProject(snapshot, project.id)) &&
        (hasAccess(evaluateProjectAccess(snapshot, actorId, project.id), 'see') ||
          agentSees(project) ||
          (active && snapshot.projectMembers.some((member) => member.projectId === project.id && member.userId === actorId))))
      .map((project) => attachProjectCapabilities(snapshot, actorId, project, this.options));
  }

  async listSecretsWithCapabilities(
    actorId: Id, projectId?: Id, domain?: string, teamOnly = false,
  ): Promise<(SecretSummary & { effectiveAccess: ReturnType<typeof evaluateSecretAccess>; capabilities: SecretCapabilities })[]> {
    const wanted = domain?.trim().toLowerCase();
    const snapshot = this.store.readSecretDirectory
      ? await this.store.readSecretDirectory(actorId, projectId, wanted)
      : await this.store.read();
    return [...snapshot.secrets.values()]
      .filter((secret) => (projectId === undefined || secret.projectId === projectId) &&
        (!teamOnly || isTeamProject(snapshot, secret.projectId)) &&
        (wanted === undefined || secret.domain?.trim().toLowerCase() === wanted) &&
        hasAccess(evaluateSecretAccess(snapshot, actorId, secret.id), 'see'))
      .map((secret) => ({
        ...withKnownBy(snapshot, actorId, secret),
        ...evaluateSecretCapabilities(snapshot, actorId, secret.id, this.options),
      }));
  }

  async listProjectMemberDetails(actorId: Id, projectId: Id): Promise<ProjectMemberDetail[]> {
    return queryProjectMemberDetails(await this.store.read({ projects: [projectId] }), actorId, projectId);
  }

  async listEligiblePrincipals(actorId: Id, projectId: Id): Promise<EligiblePrincipals> {
    return queryEligiblePrincipals(await this.store.read({ projects: [projectId] }), actorId, projectId);
  }

  async explainProjectAccess(actorId: Id, projectId: Id): Promise<ProjectAccessReport> {
    return explainProjectAccess(await this.store.read({ projects: [projectId], secrets: {}, envelopes: false }), actorId, projectId);
  }

  /** Records auth-layer events only; vault events are always emitted by the vault itself. */
  async recordAuditEvent(input: ExternalAuditEvent): Promise<void> {
    if (!externalAuditActions.includes(input.action)) throw new DomainError('INVALID_INPUT');
    const event = makeAuditEvent({
      id: this.crypto.generateId(), occurredAt: new Date().toISOString(),
      actorId: input.actorId, action: input.action, targetId: input.targetId, meta: input.meta ?? {},
    });
    await this.commit({ audit: [event] });
  }

  /** `context.keyId` marks an AI agent key: it is audited and can never open the personal vault. */
  async revealSecret(actorId: Id, secretId: Id, context?: { keyId?: Id }): Promise<RevealedSecret> {
    return this.withTarget(secretTarget(secretId), [], async (snapshot) => {
      const secret = secretRecord(snapshot, secretId);
      if (context?.keyId !== undefined) approve(isTeamProject(snapshot, secret.projectId));
      approve(hasAccess(evaluateSecretAccess(snapshot, actorId, secret.id), 'read'));
      approve(context?.keyId === undefined || !this.isPrivate(snapshot, secret.projectId));
      const payload = this.crypto.decryptSecret(secret.id, secret.envelope);
      const meta: AuditMeta['secret.revealed'] = context?.keyId !== undefined
        ? { ...secretMeta(secret), keyId: context.keyId }
        : secretMeta(secret);
      await this.commit({ audit: [this.event(actorId, 'secret.revealed', secret.id, meta)] });
      return secret.url ? { ...payload, url: secret.url } : payload;
    }, { envelopes: true });
  }

  async updateSecret(actorId: Id, secretId: Id, input: UpdateSecret): Promise<SecretSummary> {
    const { expectedVersion, payload } = input;
    const details = metadata(input);
    if (input.preserveUrl && details.url !== undefined) throw new DomainError('INVALID_INPUT');
    return this.withTarget(secretTarget(secretId), [], async (snapshot) => {
      const current = secretRecord(snapshot, secretId);
      approve(hasAccess(evaluateSecretAccess(snapshot, actorId, current.id), 'write'));
      approve(this.allowPersonalWrite(snapshot, current.projectId));
      checkVersion(current, expectedVersion);
      if (input.sharesSeen !== undefined &&
          !sameIdSet(input.sharesSeen, (knownByOf(snapshot, actorId, current) ?? []).map((u) => u.id))) {
        throw new DomainError('VERSION_CONFLICT');
      }
      const revoked = input.revokeShares
        ? (() => { const live = liveSecretGrants(snapshot, current.id); approve(hasAccess(evaluateSecretAccess(snapshot, actorId, current.id), 'share') && (!this.isPrivate(snapshot, current.projectId) || snapshot.workspaces.get(snapshot.projects.get(current.projectId)!.workspaceId)?.ownerUserId === actorId) && live.every((grant) => canRevokeAccess(snapshot, actorId, grant))); return this.revoke(live, actorId, 'manual'); })()
        : { grants: [], audit: [] };
      const updated: Secret = {
        ...current, ...withLoginDomain({ ...details, url: input.preserveUrl ? current.url : details.url }),
        updatedBy: actorId, version: current.version + 1,
        envelope: this.crypto.encryptSecret(current.id, payload),
        envelopeRevision: current.envelopeRevision + 1,
      };
      await this.commit({
        secret: { id: current.id, expected: current, value: updated },
        ...(revoked.grants.length ? { grants: revoked.grants } : {}),
        audit: [...revoked.audit, this.event(actorId, 'secret.updated', current.id, secretMeta(updated))],
      });
      const grants = revoked.grants.length
        ? new Map([...snapshot.grants, ...revoked.grants.map((g) => [g.id, g] as const)]) : snapshot.grants;
      return withKnownBy({ ...snapshot, grants }, actorId, updated);
    });
  }

  async deleteSecret(actorId: Id, secretId: Id, expectedVersion: number): Promise<void> {
    return this.withTarget(secretTarget(secretId), [], async (snapshot) => {
      const secret = secretRecord(snapshot, secretId);
      approve(hasAccess(evaluateSecretAccess(snapshot, actorId, secret.id), 'write'));
      checkVersion(secret, expectedVersion);
      const changes = this.revoke(liveSecretGrants(snapshot, secret.id), actorId, 'deleted');
      await this.commit({
        secret: { id: secret.id, expected: secret, value: null },
        grants: changes.grants,
        audit: [...changes.audit, this.event(actorId, 'secret.deleted', secret.id, secretMeta(secret))],
      });
    });
  }

  async grantAccess(actorId: Id, request: GrantRequest): Promise<AccessGrant> {
    const { targetType, targetId, projectId, principalType, principalId, level } = request;
    const target = { targetType, targetId, projectId };
    return this.withTarget(target, [], async (snapshot) => {
      approve(canGrantAccess(snapshot, actorId, { ...target, principalType, principalId, level }));
      const grant: AccessGrant = {
        id: this.crypto.generateId(), targetType, targetId, principalType, principalId, level,
        grantedBy: actorId, createdAt: new Date().toISOString(), revokedAt: null,
      };
      await this.commit({
        grants: [grant],
        audit: [this.event(actorId, 'grant.created', grant.id, grantMeta(grant))],
      });
      return grant;
    });
  }

  async revokeAccess(actorId: Id, grantId: Id): Promise<boolean> {
    const grant = this.store.findGrant ? await this.store.findGrant(grantId) : (await this.store.read()).grants.get(grantId);
    if (!grant) throw new DomainError('NOT_FOUND');
    return this.withTarget(grant, [], async (snapshot) => {
      const current = snapshot.grants.get(grantId);
      if (!current) throw new DomainError('NOT_FOUND');
      approve(canRevokeAccess(snapshot, actorId, current));
      if (current.revokedAt != null) return false;
      await this.commit(this.revoke([current], actorId, 'manual'));
      return true;
    });
  }

  async moveSecret(actorId: Id, secretId: Id, input: MoveSecret): Promise<SecretSummary> {
    const { expectedVersion, projectId, categoryId, preserveSecretGrants } = input;
    if (preserveSecretGrants !== undefined && typeof preserveSecretGrants !== 'boolean') {
      throw new DomainError('INVALID_INPUT');
    }
    const destination = { projectId, categoryId, preserveSecretGrants };
    // Envelopes are loaded because the moved record is written back whole.
    return this.withTarget(secretTarget(secretId), [`project:${projectId}`], async (snapshot) => {
      const current = secretRecord(snapshot, secretId);
      approve(canMoveSecret(snapshot, actorId, current.id, destination));
      approve(this.allowPersonalWrite(snapshot, projectId));
      checkVersion(current, expectedVersion);
      const moved: Secret = {
        ...current, projectId, categoryId, updatedBy: actorId, version: current.version + 1,
      };
      const revoked = current.projectId === projectId ? [] : liveSecretGrants(snapshot, current.id)
        .filter((grant) => !preserveSecretGrants ||
          !canPreserveSecretGrant(snapshot, actorId, moved, grant));
      const changes = this.revoke(revoked, actorId, 'moved');
      await this.commit({
        secret: { id: current.id, expected: current, value: moved },
        grants: changes.grants,
        audit: [...changes.audit, this.event(actorId, 'secret.moved', current.id, {
          fromProjectId: current.projectId, toProjectId: moved.projectId,
          fromCategoryId: current.categoryId ?? null, toCategoryId: moved.categoryId ?? null,
          version: moved.version,
        })],
      });
      return summary(moved);
    }, { envelopes: true, projects: [projectId] });
  }

  /**
   * Creates an independent copy of a readable secret in a writable destination project/category.
   * The copy gets a fresh ID, fresh DEK/AAD, version 1, and zero inherited secret grants.
   */
  async copySecret(actorId: Id, secretId: Id, input: { projectId: Id; categoryId?: Id }): Promise<SecretSummary> {
    const projectId = required(input.projectId);
    const categoryId = input.categoryId?.trim() || undefined;
    return this.withTarget(secretTarget(secretId), [`project:${projectId}`], async (snapshot) => {
      const source = secretRecord(snapshot, secretId);
      approve(hasAccess(evaluateSecretAccess(snapshot, actorId, source.id), 'read'));
      approve(canCreateSecret(snapshot, actorId, { projectId, categoryId }));
      approve(this.allowPersonalWrite(snapshot, projectId));
      const payload = this.crypto.decryptSecret(source.id, source.envelope);
      const id = this.crypto.generateId();
      const copied: Secret = {
        id, projectId, categoryId,
        title: source.title, url: source.url, domain: source.domain, username: source.username,
        envelope: this.crypto.encryptSecret(id, payload),
        createdBy: actorId, updatedBy: actorId, version: 1, envelopeRevision: 1,
      };
      await this.commit({
        secret: { id, expected: null, value: copied },
        audit: [
          this.event(actorId, 'secret.revealed', source.id, {
            projectId: source.projectId, categoryId: source.categoryId ?? null, version: source.version,
          }),
          this.event(actorId, 'secret.created', copied.id, {
            projectId: copied.projectId, categoryId: copied.categoryId ?? null, version: 1,
          }),
        ],
      });
      return summary(copied);
    }, { envelopes: true, projects: [projectId] });
  }

  async rotateAllDeks(actorId: Id): Promise<RotationReport> {
    const authorize = async () => {
      approve(canRotateDeksForUser(await this.getUser(actorId)));
    };
    await authorize();
    const ids = this.store.secretIds?.() ?? (await this.store.read()).secrets.keys();
    const report: RotationReport = { rotated: [], skipped: [], failures: [], referencedKekVersions: [] };
    for await (const id of ids) {
      try {
        const rotated = await this.store.withLocks([`secret:${id}`], async () => {
          await authorize();
          const current = this.store.findSecret
            ? await this.store.findSecret(id) : (await this.store.read()).secrets.get(id);
          if (!current) throw new DomainError('NOT_FOUND');
          const envelope = this.crypto.rewrapDek(id, current.envelope);
          if (envelope.kekVersion === current.envelope.kekVersion) return false;
          const updated = { ...current, envelope, envelopeRevision: current.envelopeRevision + 1 };
          await this.commit({
            secret: { id, expected: current, value: updated },
            audit: [this.event(actorId, 'secret.dek_rotated', id, {
              fromKekVersion: current.envelope.kekVersion, toKekVersion: envelope.kekVersion,
            })],
          });
          return true;
        });
        (rotated ? report.rotated : report.skipped).push(id);
      } catch (error) {
        if (error instanceof DomainError && error.code === 'NOT_FOUND') {
          report.skipped.push(id);
        } else {
          report.failures.push({ secretId: id, code: error instanceof DomainError ? error.code : 'STORAGE_FAILURE' });
        }
      }
    }
    report.referencedKekVersions = this.store.referencedKekVersions
      ? await this.store.referencedKekVersions()
      : [...new Set([...(await this.store.read()).secrets.values()].map((secret) => secret.envelope.kekVersion))]
        .sort((left, right) => left - right);
    return report;
  }

  private event<Action extends AuditAction>(
    actorId: Id, action: Action, targetId: Id, meta: AuditMeta[Action],
  ): AuditEvent {
    return makeAuditEvent({
      id: this.crypto.generateId(), occurredAt: new Date().toISOString(), actorId, action, targetId, meta,
    });
  }

  private revoke(grants: readonly AccessGrant[], actorId: Id, reason: AuditMeta['grant.revoked']['reason']) {
    const revokedAt = new Date().toISOString();
    return {
      grants: grants.map((grant) => ({ ...grant, revokedAt })),
      audit: grants.map((grant) => this.event(actorId, 'grant.revoked', grant.id, { ...grantMeta(grant), reason })),
    };
  }

  private async commit(change: VaultChange): Promise<void> {
    try {
      await this.store.commit(change);
    } catch (error) {
      if (error instanceof DomainError && error.code === 'VERSION_CONFLICT') {
        throw new DomainError('VERSION_CONFLICT');
      }
      throw new DomainError('STORAGE_FAILURE');
    }
  }

  private isPrivate(snapshot: VaultSnapshot, projectId: Id): boolean {
    const project = snapshot.projects.get(projectId);
    return project !== undefined && isPrivateProject(snapshot, project);
  }

  /** The project a target lives in right now (honouring a `projectId` assertion), without a full read. */
  private async locate(target: GrantTarget): Promise<Id | undefined> {
    if (this.store.locateTarget) {
      const located = await this.store.locateTarget(target);
      return target.projectId !== undefined && located !== target.projectId ? undefined : located;
    }
    const snapshot = await this.store.read({
      projects: 'all', ...(target.targetType === 'secret' ? { secrets: { ids: [target.targetId] } } : {}),
    });
    return resolveTargetProject(snapshot, target)?.id;
  }

  /**
   * Locks the target's project (and secret), then reads only that slice. If the target moved to
   * another project between locating and locking, the slice no longer contains it and we retry.
   */
  private async withTarget<Result>(
    target: GrantTarget, extra: readonly VaultLock[], operation: (snapshot: VaultSnapshot) => Promise<Result>,
    options: { envelopes?: boolean; projects?: readonly Id[] } = {},
  ): Promise<Result> {
    for (let attempt = 0; attempt < MAX_ROUTING_RETRIES; attempt += 1) {
      const sourceId = await this.locate(target);
      if (!sourceId) throw new DomainError('NOT_FOUND');
      // Category and project grants serialize on their resolved project.
      const keys: VaultLock[] = [...extra, `project:${sourceId}`];
      if (target.targetType === 'secret') keys.push(`secret:${target.targetId}`);
      const scope: SnapshotScope = {
        projects: [...new Set([sourceId, ...(options.projects ?? [])])],
        envelopes: options.envelopes ?? false,
        ...(target.targetType === 'secret' ? { secrets: { ids: [target.targetId] } } : {}),
      };

      const result = await this.store.withLocks(keys, async () => {
        const current = await this.store.read(scope);
        const routed = resolveTargetProject(current, target);
        if (routed?.id !== sourceId) return retry;
        return operation(current);
      });
      if (result !== retry) return result;
    }
    // The target kept moving between projects; give up instead of spinning forever.
    throw new DomainError('CONFLICT');
  }
}
