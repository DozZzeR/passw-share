import { accessLevels, projectRoles } from './types.js';
import type {
  AccessGrant, AccessLevel, GrantRequest, GrantTarget, Id, Project, ProjectRole, Secret, SecretDirectory, User,
  VaultSnapshot, Workspace,
} from './types.js';

const AGENT_EMAIL_SUFFIX = '@agents.passwshare.local';

export function isAgentEmail(email: string | undefined): boolean {
  return typeof email === 'string' && email.toLowerCase().endsWith(AGENT_EMAIL_SUFFIX);
}

export function hasAccess(actual: AccessLevel, required: AccessLevel): boolean {
  const requiredRank = accessLevels.indexOf(required);
  return requiredRank >= 0 && accessLevels.indexOf(actual) >= requiredRank;
}

/** Personal vault scope: strictly private to its owner; never visible to AI agent keys or shared directly. */
export function isPrivateProject(snapshot: SecretDirectory, project: Project): boolean {
  return privateScope(snapshot, project);
}

function privateScope(snapshot: SecretDirectory, project: Project): boolean {
  return project.isPersonal || snapshot.workspaces.get(project.workspaceId)?.kind === 'personal';
}

function personalOwner(snapshot: SecretDirectory, project: Project): Id | undefined {
  const workspace = snapshot.workspaces.get(project.workspaceId);
  return project.isPersonal && workspace?.kind === 'personal' ? workspace.ownerUserId : undefined;
}

export function isProjectMember(snapshot: SecretDirectory, userId: Id, projectId: Id): boolean {
  return snapshot.projectMembers.some((member) => member.projectId === projectId && member.userId === userId);
}

/**
 * Project-only sharing invariant: human users must hold an active membership in a shared project to
 * access its secrets via any grant (direct, group, or role). AI agent service accounts are blocked
 * from human project membership and are scoped strictly by explicit read-only grants.
 */
export function isActiveMemberOrAgent(snapshot: SecretDirectory, userId: Id, projectId: Id): boolean {
  return isProjectMember(snapshot, userId, projectId) || isAgentEmail(snapshot.users.get(userId)?.email);
}

export function resolveTargetProject(snapshot: VaultSnapshot, target: GrantTarget): Project | undefined {
  let project: Project | undefined;
  switch (target.targetType) {
    case 'project':
      project = snapshot.projects.get(target.targetId);
      break;
    case 'category': {
      const category = snapshot.categories.get(target.targetId);
      if (category) project = snapshot.projects.get(category.projectId);
      break;
    }
    case 'secret': {
      const secret = snapshot.secrets.get(target.targetId);
      if (secret) project = snapshot.projects.get(secret.projectId);
      break;
    }
  }
  if (target.projectId !== undefined && project?.id !== target.projectId) return undefined;
  return project;
}

function matchesRole(projectId: Id, roleId: Id): boolean {
  return projectRoles.some((role) => roleId === projectId + ':' + role);
}

export function matchesPrincipal(
  snapshot: SecretDirectory, userId: Id, projectId: Id, grant: AccessGrant,
): boolean {
  switch (grant.principalType) {
    case 'user':
      return grant.principalId === userId;
    case 'group':
      return snapshot.groups.get(grant.principalId)?.memberUserIds.includes(userId) ?? false;
    case 'project_role':
      return matchesRole(projectId, grant.principalId) &&
        snapshot.projectMembers.some((member) => member.projectId === projectId &&
        member.userId === userId && grant.principalId === projectId + ':' + member.role);
  }
}

function evaluateScope(
  snapshot: SecretDirectory, userId: Id, project: Project, categoryId?: Id, secretId?: Id,
): AccessLevel {
  const user = snapshot.users.get(userId);
  if (user?.status !== 'active') return 'none';

  const personal = privateScope(snapshot, project);
  const owner = personalOwner(snapshot, project);
  if (personal) {
    // Project-only sharing: personal vault secrets belong exclusively to their owner.
    return owner === userId ? 'share' : 'none';
  }

  // No active membership (or agent service account) in this shared project => no access from any source.
  if (!isActiveMemberOrAgent(snapshot, userId, project.id)) return 'none';

  if (snapshot.projectMembers.some((member) =>
    member.projectId === project.id && member.userId === userId && member.role === 'project_admin')) {
    // Server admins (super_admin included) manage projects but read secrets only as members or grantees.
    return 'share';
  }

  let access: AccessLevel = 'none';
  for (const grant of snapshot.grants.values()) {
    if (grant.revokedAt != null || !accessLevels.includes(grant.level)) continue;
    const coversScope =
      (grant.targetType === 'project' && grant.targetId === project.id) ||
      (categoryId !== undefined && grant.targetType === 'category' && grant.targetId === categoryId) ||
      (secretId !== undefined && grant.targetType === 'secret' && grant.targetId === secretId);
    if (!coversScope) continue;
    if (matchesPrincipal(snapshot, userId, project.id, grant) && hasAccess(grant.level, access)) {
      access = grant.level;
    }
  }
  return access;
}

export function evaluateProjectAccess(snapshot: SecretDirectory, userId: Id, projectId: Id): AccessLevel {
  const project = snapshot.projects.get(projectId);
  return project ? evaluateScope(snapshot, userId, project) : 'none';
}

export function evaluateCategoryAccess(snapshot: SecretDirectory, userId: Id, categoryId: Id): AccessLevel {
  const category = snapshot.categories.get(categoryId);
  const project = category && snapshot.projects.get(category.projectId);
  return project ? evaluateScope(snapshot, userId, project, category.id) : 'none';
}

export function evaluateSecretAccess(snapshot: SecretDirectory, userId: Id, secretId: Id): AccessLevel {
  const secret = snapshot.secrets.get(secretId);
  const project = secret && snapshot.projects.get(secret.projectId);
  if (!secret || !project) return 'none';
  const category = secret.categoryId === undefined ? undefined : snapshot.categories.get(secret.categoryId);
  const categoryId = category?.projectId === project.id ? category.id : undefined;
  return evaluateScope(snapshot, userId, project, categoryId, secret.id);
}

function evaluateTargetAccess(snapshot: VaultSnapshot, userId: Id, target: GrantTarget): AccessLevel {
  switch (target.targetType) {
    case 'project': return evaluateProjectAccess(snapshot, userId, target.targetId);
    case 'category': return evaluateCategoryAccess(snapshot, userId, target.targetId);
    case 'secret': return evaluateSecretAccess(snapshot, userId, target.targetId);
  }
}

function validPrincipal(snapshot: VaultSnapshot, project: Project, request: GrantRequest): boolean {
  switch (request.principalType) {
    case 'user':
      return snapshot.users.get(request.principalId)?.status === 'active' &&
        isActiveMemberOrAgent(snapshot, request.principalId, project.id);
    case 'group': return snapshot.groups.has(request.principalId);
    case 'project_role': return matchesRole(project.id, request.principalId);
    default: return false;
  }
}

function mayManageGrant(snapshot: VaultSnapshot, actorId: Id, project: Project, grant: GrantRequest): boolean {
  const access = evaluateTargetAccess(snapshot, actorId, grant);
  return (!privateScope(snapshot, project) || actorId === personalOwner(snapshot, project)) &&
    hasAccess(access, 'share') && hasAccess(access, grant.level) && hasAccess(grant.level, 'see');
}

export function canGrantAccess(snapshot: VaultSnapshot, actorId: Id, request: GrantRequest): boolean {
  const project = resolveTargetProject(snapshot, request);
  // Strict project-only sharing: personal vaults never accept grants.
  if (!project || privateScope(snapshot, project)) return false;
  return mayManageGrant(snapshot, actorId, project, request) &&
    validPrincipal(snapshot, project, request);
}

export function canRevokeAccess(snapshot: VaultSnapshot, actorId: Id, grant: GrantRequest): boolean {
  const project = resolveTargetProject(snapshot, grant);
  // Cleanup remains possible if the principal has been disabled, removed or moved (or for legacy personal grants).
  return !!project && mayManageGrant(snapshot, actorId, project, grant);
}

export interface MoveDestination {
  projectId: Id;
  categoryId?: Id;
  preserveSecretGrants?: boolean;
}

/** Shared projects need the server-level right; admins always hold it. Personal workspaces hold only the vault. */
export function canCreateProject(snapshot: VaultSnapshot, actorId: Id, workspace?: Workspace): boolean {
  const actor = snapshot.users.get(actorId);
  return actor?.status === 'active' && workspace?.kind !== 'personal' &&
    (actor.systemRole !== 'user' || actor.canCreateProjects === true);
}

export function canCreateSecret(
  snapshot: SecretDirectory, actorId: Id, scope: MoveDestination,
): boolean {
  if (scope.categoryId === undefined) {
    return hasAccess(evaluateProjectAccess(snapshot, actorId, scope.projectId), 'write');
  }
  return snapshot.categories.get(scope.categoryId)?.projectId === scope.projectId &&
    hasAccess(evaluateCategoryAccess(snapshot, actorId, scope.categoryId), 'write');
}

export function canMoveSecret(
  snapshot: SecretDirectory, actorId: Id, secretId: Id, destination: MoveDestination,
): boolean {
  const secret = snapshot.secrets.get(secretId);
  if (!secret || !hasAccess(evaluateSecretAccess(snapshot, actorId, secret.id), 'write') ||
      !canCreateSecret(snapshot, actorId, destination)) return false;

  if (destination.preserveSecretGrants &&
      !hasAccess(evaluateProjectAccess(snapshot, actorId, destination.projectId), 'share')) return false;

  const sourceProject = snapshot.projects.get(secret.projectId);
  if (!sourceProject) return false;
  if (secret.projectId !== destination.projectId && isPrivateProject(snapshot, sourceProject) &&
      personalOwner(snapshot, sourceProject) !== actorId) {
    return false;
  }

  if (secret.projectId !== destination.projectId || secret.categoryId !== destination.categoryId) {
    return canCreateSecret(snapshot, actorId, secret);
  }
  return true;
}

export function canPreserveSecretGrant(
  snapshot: VaultSnapshot, actorId: Id, moved: Secret, grant: AccessGrant,
): boolean {
  const source = resolveTargetProject(snapshot, grant);
  const project = snapshot.projects.get(moved.projectId);
  if (!source || !project || privateScope(snapshot, source) || privateScope(snapshot, project) ||
      grant.targetType !== 'secret' || grant.targetId !== moved.id ||
      !validPrincipal(snapshot, source, grant)) return false;
  const access = evaluateProjectAccess(snapshot, actorId, project.id);
  if (!hasAccess(access, 'share') || !hasAccess(access, grant.level) ||
      !hasAccess(grant.level, 'see')) return false;
  return validPrincipal(snapshot, project, grant);
}

const PRIVILEGED_PROJECT_ROLES = new Set<ProjectRole>(['project_admin', 'member_manager']);

export function isProjectAdmin(snapshot: SecretDirectory, actorId: Id, projectId: Id): boolean {
  return snapshot.projectMembers.some((member) =>
    member.projectId === projectId && member.userId === actorId && member.role === 'project_admin');
}

export function isMemberManager(snapshot: SecretDirectory, actorId: Id, projectId: Id): boolean {
  return snapshot.projectMembers.some((member) =>
    member.projectId === projectId && member.userId === actorId && member.role === 'member_manager');
}

export function canManageProjectMembers(snapshot: SecretDirectory, actorId: Id, projectId: Id): boolean {
  const actor = snapshot.users.get(actorId);
  const project = snapshot.projects.get(projectId);
  if (actor?.status !== 'active' || !project || privateScope(snapshot, project)) return false;
  return actor.systemRole === 'super_admin' ||
    isProjectAdmin(snapshot, actorId, project.id) ||
    isMemberManager(snapshot, actorId, project.id);
}

/**
 * Whether a project role carries data access: an active grant names `<projectId>:<role>` as its
 * principal. The snapshot must hold the project's grants, secret grants included.
 */
export function roleCarriesGrants(snapshot: SecretDirectory, projectId: Id, role: ProjectRole): boolean {
  const principal = `${projectId}:${role}`;
  for (const grant of snapshot.grants.values()) {
    if (grant.revokedAt == null && grant.principalType === 'project_role' && grant.principalId === principal) return true;
  }
  return false;
}

/** Project admins and super admins: the actors who hand out data access, through roles included. */
export function canApproveRoleRequests(snapshot: SecretDirectory, actorId: Id, projectId: Id): boolean {
  if (!canManageProjectMembers(snapshot, actorId, projectId)) return false;
  return snapshot.users.get(actorId)?.systemRole === 'super_admin' || isProjectAdmin(snapshot, actorId, projectId);
}

/**
 * Whether the actor may put someone into a role directly. A member manager manages people, not
 * data: a role that carries grants takes a project admin, or a request that one approves.
 */
export function canAssignProjectRole(
  snapshot: SecretDirectory, actorId: Id, projectId: Id, role: ProjectRole,
): boolean {
  if (!canManageProjectRole(snapshot, actorId, projectId, role)) return false;
  return canApproveRoleRequests(snapshot, actorId, projectId) || !roleCarriesGrants(snapshot, projectId, role);
}

/** Only project_admin or super_admin may assign/remove privileged roles (project_admin, member_manager). */
export function canManageProjectRole(
  snapshot: SecretDirectory, actorId: Id, projectId: Id, role: ProjectRole,
): boolean {
  if (!canManageProjectMembers(snapshot, actorId, projectId)) return false;
  if (!PRIVILEGED_PROJECT_ROLES.has(role)) return true;
  const actor = snapshot.users.get(actorId);
  return actor?.systemRole === 'super_admin' || isProjectAdmin(snapshot, actorId, projectId);
}

export function canManageCategories(snapshot: SecretDirectory, actorId: Id, projectId: Id): boolean {
  const actor = snapshot.users.get(actorId);
  const project = snapshot.projects.get(projectId);
  if (actor?.status !== 'active' || !project) return false;
  return hasAccess(evaluateProjectAccess(snapshot, actorId, projectId), 'share') ||
    (!privateScope(snapshot, project) && isMemberManager(snapshot, actorId, projectId));
}

/**
 * Prevents privilege escalation via agent API keys: a non-super_admin may only mint credentials
 * for an agent if the actor already holds at least the agent's access on every non-personal target.
 */
export function canManageAgentCredentials(snapshot: VaultSnapshot, actorId: Id, agentUserId: Id): boolean {
  const actor = snapshot.users.get(actorId);
  if (actor?.status !== 'active') return false;
  if (actor.systemRole === 'super_admin') return true;
  if (actor.systemRole !== 'admin') return false;

  for (const member of snapshot.projectMembers) {
    if (member.userId !== agentUserId) continue;
    const project = snapshot.projects.get(member.projectId);
    if (!project || privateScope(snapshot, project)) continue;
    if (member.role === 'project_admin') {
      if (!canManageProjectMembers(snapshot, actorId, project.id)) return false;
    } else if (!hasAccess(evaluateProjectAccess(snapshot, actorId, project.id), evaluateProjectAccess(snapshot, agentUserId, project.id))) {
      return false;
    }
  }

  for (const grant of snapshot.grants.values()) {
    if (grant.revokedAt != null || !accessLevels.includes(grant.level)) continue;
    const project = resolveTargetProject(snapshot, grant);
    if (!project || privateScope(snapshot, project)) continue;
    if (matchesPrincipal(snapshot, agentUserId, project.id, grant)) {
      if (!hasAccess(evaluateTargetAccess(snapshot, actorId, grant), grant.level)) return false;
    }
  }
  return true;
}

export function canRotateDeksForUser(actor: User | undefined): boolean {
  return actor?.status === 'active' && actor.systemRole === 'super_admin';
}

export function canRotateDeks(snapshot: VaultSnapshot, actorId: Id): boolean {
  return canRotateDeksForUser(snapshot.users.get(actorId));
}
