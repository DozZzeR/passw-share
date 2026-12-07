import {
  canCreateProject, canCreateSecret, canGrantAccess, canManageAgentCredentials, canManageProjectMembers,
  canMoveSecret, canPreserveSecretGrant, canRevokeAccess, canRotateDeksForUser, evaluateProjectAccess,
  evaluateSecretAccess, hasAccess, resolveTargetProject,
} from './access.js';
import type { MoveDestination } from './access.js';
import { makeAuditEvent } from './audit.js';
import type { VaultChange, VaultCrypto, VaultLock, VaultStore } from './ports.js';
import { DomainError } from './types.js';
import type {
  AccessGrant, AuditAction, AuditEvent, AuditMeta, Category, DomainErrorCode, GrantFilter, GrantRequest,
  GrantTarget, Group, Id, Project, ProjectMember, ProjectRole, Secret, SecretMetadata, SecretPayload,
  SecretDirectory, SecretSummary, User, UserStatus, VaultSnapshot, Workspace, WorkspaceKind,
} from './types.js';
import {
  queryCategories, queryGrants, queryGroups, queryProjectMembers, queryUsers, queryWorkspaces,
} from './vault-queries.js';

export interface Registration {
  email: string;
  name: string;
  passwordHash: string;
}

export interface RegistrationResult {
  userId: Id;
  workspaceId: Id;
  projectId: Id;
}

export interface CreateWorkspace {
  name: string;
  kind: Exclude<WorkspaceKind, 'personal'>;
}

export interface CreateGroup {
  name: string;
}

export interface CreateProject {
  name: string;
  workspaceId?: Id;
}

export interface CreateSecret extends SecretMetadata {
  projectId: Id;
  categoryId?: Id;
  payload: SecretPayload;
}

export interface UpdateSecret extends SecretMetadata {
  preserveUrl?: boolean;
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

export interface AddProjectMember {
  userId: Id;
  role: ProjectRole;
}

/** Audit actions that callers outside the vault (the auth layer) may record. */
export type ExternalAuditAction = 'auth.login' | 'auth.login_failed' | 'user.invited';

export interface ExternalAuditEvent {
  actorId: Id | null;
  action: ExternalAuditAction;
  targetId: Id;
}

export type ManagedUserStatus = Extract<UserStatus, 'active' | 'disabled'>;

export interface RotationReport {
  rotated: Id[];
  skipped: Id[];
  failures: { secretId: Id; code: DomainErrorCode }[];
  /** Point-in-time check for retirement after writers have switched to the new KEK. */
  referencedKekVersions: number[];
}

const retry = Symbol('routing changed');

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

function summary(secret: SecretSummary): SecretSummary {
  const { id, projectId, categoryId, title, domain, username, version } = secret;
  return { id, projectId, categoryId, title, domain, username, version };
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

const externalAuditActions: readonly AuditAction[] = ['auth.login', 'auth.login_failed', 'user.invited'];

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

export class VaultService {
  constructor(private readonly store: VaultStore, private readonly crypto: VaultCrypto) {}

  async registerUser(input: Registration): Promise<RegistrationResult> {
    const email = normalizeEmail(input.email);
    const user: User = {
      id: this.crypto.generateId(), email, name: required(input.name), passwordHash: required(input.passwordHash),
      systemRole: 'user', status: 'active', revocationEpoch: 0,
    };
    const workspace: Workspace = {
      id: this.crypto.generateId(), kind: 'personal', name: 'Personal', ownerUserId: user.id,
    };
    const project: Project = {
      id: this.crypto.generateId(), workspaceId: workspace.id, name: 'Personal', createdBy: user.id, isPersonal: true,
    };
    return this.store.withLocks(['system:bootstrap', `email:${email}`], async () => {
      const snapshot = await this.store.read();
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
      const snapshot = await this.store.read();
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
    const workspaceId = requestedWorkspace ?? this.crypto.generateId();
    const project: Project = {
      id: this.crypto.generateId(), workspaceId, name, createdBy: actorId, isPersonal: false,
    };
    return this.store.withLocks([`workspace:${workspaceId}`], async () => {
      const snapshot = await this.store.read();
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
        workspaces: workspace ? [] : [{ id: workspaceId, name, kind: 'company' }],
        projects: [project],
        projectMembers: [{ userId: actorId, projectId: project.id, role: 'project_admin' }],
        audit: [this.event(actorId, 'project.created', project.id, { workspaceId })],
      });
      return project;
    });
  }

  async createSecret(actorId: Id, input: CreateSecret): Promise<SecretSummary> {
    const { projectId, categoryId, payload } = input;
    const details = metadata(input);
    const id = this.crypto.generateId();
    return this.store.withLocks([`project:${projectId}`, `secret:${id}`], async () => {
      const snapshot = await this.store.read();
      approve(canCreateSecret(snapshot, actorId, { projectId, categoryId }));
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
      .map(summary);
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

  async canManageAgentCredentials(actorId: Id, agentUserId: Id): Promise<boolean> {
    return canManageAgentCredentials(await this.store.read(), actorId, agentUserId);
  }

  /** Admins manage users; only super admins manage admins; nobody changes their own status. */
  async setUserStatus(actorId: Id, userId: Id, status: ManagedUserStatus): Promise<User> {
    if (status !== 'active' && status !== 'disabled') throw new DomainError('INVALID_INPUT');
    const target = await this.getUser(userId);
    if (!target) throw new DomainError('NOT_FOUND');
    return this.store.withLocks([`email:${normalizeEmail(target.email)}`], async () => {
      const snapshot = await this.store.read();
      const actor = snapshot.users.get(actorId);
      const current = snapshot.users.get(userId);
      approve(isAdmin(actor) && actorId !== userId);
      if (!current) throw new DomainError('NOT_FOUND');
      approve(current.systemRole === 'user' || actor?.systemRole === 'super_admin');
      const currentEpoch = current.revocationEpoch ?? 0;
      const revocationEpoch = status !== 'active' ? currentEpoch + 1 : currentEpoch;
      const updated: User = { ...current, status, revocationEpoch };
      await this.commit({
        users: [updated],
        audit: [this.event(actorId, 'user.status_changed', userId, { previous: current.status, current: status })],
      });
      return updated;
    });
  }

  async listWorkspaces(actorId: Id): Promise<Workspace[]> {
    return queryWorkspaces(await this.store.read(), actorId);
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
    return queryProjectMembers(await this.store.read(), actorId, projectId);
  }

  async listGrants(actorId: Id, filter?: GrantFilter): Promise<AccessGrant[]> {
    return queryGrants(await this.store.read(), actorId, filter);
  }

  async listGroups(actorId: Id): Promise<Group[]> {
    return queryGroups(await this.store.read(), actorId);
  }

  async listUsers(actorId: Id): Promise<User[]> {
    return queryUsers(await this.store.read(), actorId);
  }

  async createCategory(actorId: Id, projectId: Id, input: CreateCategory): Promise<Category> {
    const name = required(input.name);
    const slug = slugify(input.slug ?? name);
    const category: Category = { id: this.crypto.generateId(), projectId, name, slug };
    return this.store.withLocks([`project:${projectId}`], async () => {
      const snapshot = await this.store.read();
      if (!snapshot.projects.has(projectId)) throw new DomainError('NOT_FOUND');
      approve(hasAccess(evaluateProjectAccess(snapshot, actorId, projectId), 'share'));
      if ([...snapshot.categories.values()].some((existing) =>
        existing.projectId === projectId && existing.slug === slug)) throw new DomainError('CONFLICT');
      await this.commit({ categories: [category], audit: [] });
      return category;
    });
  }

  async addProjectMember(actorId: Id, projectId: Id, input: AddProjectMember): Promise<ProjectMember> {
    const member: ProjectMember = { projectId, userId: required(input.userId), role: input.role };
    return this.store.withLocks([`project:${projectId}`], async () => {
      const snapshot = await this.store.read();
      const project = snapshot.projects.get(projectId);
      if (!project) throw new DomainError('NOT_FOUND');
      approve(canManageProjectMembers(snapshot, actorId, projectId));
      if (snapshot.users.get(member.userId)?.status !== 'active') throw new DomainError('INVALID_INPUT');
      if (snapshot.projectMembers.some((existing) =>
        existing.projectId === projectId && existing.userId === member.userId)) throw new DomainError('CONFLICT');
      await this.commit({
        projectMembers: [member],
        audit: [this.event(actorId, 'project.member_added', projectId, { userId: member.userId, role: member.role })],
      });
      return member;
    });
  }

  /** Removes a project member; refuses to remove the last project_admin to avoid orphaned projects. */
  async removeProjectMember(actorId: Id, projectId: Id, userId: Id): Promise<void> {
    const targetUserId = required(userId);
    return this.store.withLocks([`project:${projectId}`], async () => {
      const snapshot = await this.store.read();
      const project = snapshot.projects.get(projectId);
      if (!project) throw new DomainError('NOT_FOUND');
      approve(canManageProjectMembers(snapshot, actorId, projectId));
      const members = snapshot.projectMembers.filter((member) => member.projectId === projectId);
      const target = members.find((member) => member.userId === targetUserId);
      if (!target) throw new DomainError('NOT_FOUND');
      if (target.role === 'project_admin' && members.filter((m) => m.role === 'project_admin').length <= 1) {
        throw new DomainError('CONFLICT');
      }
      await this.commit({
        removedProjectMembers: [{ projectId, userId: targetUserId }],
        audit: [this.event(actorId, 'project.member_removed', projectId, { userId: targetUserId })],
      });
    });
  }

  async createGroup(actorId: Id, input: CreateGroup): Promise<Group> {
    const name = required(input.name).trim();
    const normalized = name.toLowerCase();
    const group: Group = { id: this.crypto.generateId(), name, memberUserIds: [] };
    return this.store.withLocks([`group:name:${normalized}`], async () => {
      const snapshot = await this.store.read();
      approve(isAdmin(snapshot.users.get(actorId)));
      if ([...snapshot.groups.values()].some((existing) => existing.name.trim().toLowerCase() === normalized)) {
        throw new DomainError('CONFLICT');
      }
      await this.commit({
        groups: [group],
        audit: [this.event(actorId, 'group.created', group.id, {})],
      });
      return group;
    });
  }

  async addGroupMember(actorId: Id, groupId: Id, userId: Id): Promise<Group> {
    const targetUserId = required(userId);
    return this.store.withLocks([`group:${groupId}`], async () => {
      const snapshot = await this.store.read();
      approve(isAdmin(snapshot.users.get(actorId)));
      const group = snapshot.groups.get(groupId);
      if (!group) throw new DomainError('NOT_FOUND');
      if (snapshot.users.get(targetUserId)?.status !== 'active') throw new DomainError('INVALID_INPUT');
      if (group.memberUserIds.includes(targetUserId)) throw new DomainError('CONFLICT');
      const updated: Group = { ...group, memberUserIds: [...group.memberUserIds, targetUserId] };
      await this.commit({
        groups: [updated],
        audit: [this.event(actorId, 'group.member_added', groupId, { userId: targetUserId })],
      });
      return updated;
    });
  }

  async removeGroupMember(actorId: Id, groupId: Id, userId: Id): Promise<Group> {
    const targetUserId = required(userId);
    return this.store.withLocks([`group:${groupId}`], async () => {
      const snapshot = await this.store.read();
      approve(isAdmin(snapshot.users.get(actorId)));
      const group = snapshot.groups.get(groupId);
      if (!group) throw new DomainError('NOT_FOUND');
      if (!group.memberUserIds.includes(targetUserId)) throw new DomainError('NOT_FOUND');
      const updated: Group = {
        ...group, memberUserIds: group.memberUserIds.filter((memberId) => memberId !== targetUserId),
      };
      await this.commit({
        groups: [updated],
        audit: [this.event(actorId, 'group.member_removed', groupId, { userId: targetUserId })],
      });
      return updated;
    });
  }

  /** Records auth-layer events only; vault events are always emitted by the vault itself. */
  async recordAuditEvent(input: ExternalAuditEvent): Promise<void> {
    if (!externalAuditActions.includes(input.action)) throw new DomainError('INVALID_INPUT');
    const event = makeAuditEvent({
      id: this.crypto.generateId(), occurredAt: new Date().toISOString(),
      actorId: input.actorId, action: input.action, targetId: input.targetId, meta: {},
    });
    await this.commit({ audit: [event] });
  }

  async revealSecret(actorId: Id, secretId: Id, context?: { keyId?: Id }): Promise<SecretPayload> {
    return this.withTarget(secretTarget(secretId), [], async (snapshot) => {
      const secret = secretRecord(snapshot, secretId);
      if (context?.keyId !== undefined) approve(isTeamProject(snapshot, secret.projectId));
      approve(hasAccess(evaluateSecretAccess(snapshot, actorId, secret.id), 'read'));
      const payload = this.crypto.decryptSecret(secret.id, secret.envelope);
      const meta: AuditMeta['secret.revealed'] = context?.keyId !== undefined
        ? { ...secretMeta(secret), keyId: context.keyId }
        : secretMeta(secret);
      await this.commit({ audit: [this.event(actorId, 'secret.revealed', secret.id, meta)] });
      return payload;
    });
  }

  async updateSecret(actorId: Id, secretId: Id, input: UpdateSecret): Promise<SecretSummary> {
    const { expectedVersion, payload } = input;
    const details = metadata(input);
    if (input.preserveUrl && details.url !== undefined) throw new DomainError('INVALID_INPUT');
    return this.withTarget(secretTarget(secretId), [], async (snapshot) => {
      const current = secretRecord(snapshot, secretId);
      approve(hasAccess(evaluateSecretAccess(snapshot, actorId, current.id), 'write'));
      checkVersion(current, expectedVersion);
      const updated: Secret = {
        ...current, ...details, url: input.preserveUrl ? current.url : details.url, updatedBy: actorId, version: current.version + 1,
        envelope: this.crypto.encryptSecret(current.id, payload),
        envelopeRevision: current.envelopeRevision + 1,
      };
      await this.commit({
        secret: { id: current.id, expected: current, value: updated },
        audit: [this.event(actorId, 'secret.updated', current.id, secretMeta(updated))],
      });
      return summary(updated);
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
    const grant = (await this.store.read()).grants.get(grantId);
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
    return this.withTarget(secretTarget(secretId), [`project:${projectId}`], async (snapshot) => {
      const current = secretRecord(snapshot, secretId);
      approve(canMoveSecret(snapshot, actorId, current.id, destination));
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
    });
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

  private async withTarget<Result>(
    target: GrantTarget, extra: readonly VaultLock[], operation: (snapshot: VaultSnapshot) => Promise<Result>,
  ): Promise<Result> {
    for (;;) {
      const before = await this.store.read();
      const source = resolveTargetProject(before, target);
      if (!source) throw new DomainError('NOT_FOUND');
      // Category and project grants serialize on their resolved project.
      const keys: VaultLock[] = [...extra, `project:${source.id}`];
      if (target.targetType === 'secret') keys.push(`secret:${target.targetId}`);

      const result = await this.store.withLocks(keys, async () => {
        const current = await this.store.read();
        const routed = resolveTargetProject(current, target);
        if (routed?.id !== source.id) return retry;
        return operation(current);
      });
      if (result !== retry) return result;
    }
  }
}
