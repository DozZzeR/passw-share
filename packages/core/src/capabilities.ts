import {
  canCreateProject, canCreateSecret, canManageCategories, canManageProjectMembers,
  evaluateCategoryAccess, evaluateProjectAccess, evaluateSecretAccess, hasAccess,
  isPrivateProject, isProjectAdmin, isProjectMember, matchesPrincipal,
} from './access.js';
import { DomainError, projectRoles } from './types.js';
import type {
  AccessLevel, Id, Project, ProjectMember, ProjectRole, SecretDirectory, TargetType, VaultSnapshot,
} from './types.js';

export interface CapabilityOptions {
  allowPersonalVaults?: boolean;
}

export interface AccountCapabilities {
  personalVaultUse: boolean;
  personalVaultWrite: boolean;
  vaultCreate: boolean;
  serverUsersManage: boolean;
  serverVaultsManage: boolean;
  serverGroupsManage: boolean;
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

export interface ProjectMemberDetail extends ProjectMember {
  name: string;
  email: string;
}

export interface EligiblePrincipals {
  members: { id: Id; name: string; email: string; role: ProjectRole }[];
  groups: { id: Id; name: string }[];
  roles: { id: Id; role: ProjectRole; label: string }[];
}

export interface AccessSource {
  kind: 'project_admin' | 'direct' | 'group' | 'project_role';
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

export function evaluateAccountCapabilities(
  snapshot: VaultSnapshot,
  actorId: Id,
  options: CapabilityOptions = {},
): AccountCapabilities {
  const actor = snapshot.users.get(actorId);
  if (actor?.status !== 'active') {
    return {
      personalVaultUse: false, personalVaultWrite: false, vaultCreate: false,
      serverUsersManage: false, serverVaultsManage: false, serverGroupsManage: false,
      serverAgentsManage: false, serverAuditRead: false, serverRolesManage: false,
      serverMaintenance: false,
    };
  }
  const hasPersonal = [...snapshot.projects.values()].some((p) =>
    p.isPersonal && snapshot.workspaces.get(p.workspaceId)?.ownerUserId === actorId);
  const admin = actor.systemRole === 'admin' || actor.systemRole === 'super_admin';
  const superAdmin = actor.systemRole === 'super_admin';
  return {
    personalVaultUse: hasPersonal,
    personalVaultWrite: hasPersonal && options.allowPersonalVaults !== false,
    vaultCreate: canCreateProject(snapshot, actorId),
    serverUsersManage: admin,
    serverVaultsManage: admin,
    serverGroupsManage: admin,
    serverAgentsManage: admin,
    serverAuditRead: admin,
    serverRolesManage: superAdmin,
    serverMaintenance: superAdmin,
  };
}

export function evaluateProjectCapabilities(
  snapshot: SecretDirectory,
  actorId: Id,
  projectId: Id,
  options: CapabilityOptions = {},
): ProjectCapabilities {
  const project = snapshot.projects.get(projectId);
  const actor = snapshot.users.get(actorId);
  if (!project || actor?.status !== 'active') {
    return {
      view: false, secretsBrowse: false, secretsCreate: false, update: false,
      membersRead: false, membersManage: false, categoriesManage: false, accessManage: false,
    };
  }
  const personal = isPrivateProject(snapshot, project);
  const allowWrite = options.allowPersonalVaults !== false || !personal;
  const projectAccess = evaluateProjectAccess(snapshot, actorId, projectId);
  const member = isProjectMember(snapshot, actorId, projectId);
  const hasCategoryOrSecretRead =
    hasAccess(projectAccess, 'see') ||
    [...snapshot.categories.values()].some((c) => c.projectId === projectId && hasAccess(evaluateCategoryAccess(snapshot, actorId, c.id), 'see')) ||
    [...snapshot.secrets.values()].some((s) => s.projectId === projectId && hasAccess(evaluateSecretAccess(snapshot, actorId, s.id), 'see'));
  const canCreateAny = allowWrite && (
    canCreateSecret(snapshot, actorId, { projectId }) ||
    [...snapshot.categories.values()].some((c) => c.projectId === projectId && canCreateSecret(snapshot, actorId, { projectId, categoryId: c.id }))
  );
  const hasShare = !personal && hasAccess(projectAccess, 'share');
  const view = hasAccess(projectAccess, 'see') || member || hasCategoryOrSecretRead;
  return {
    view,
    secretsBrowse: hasCategoryOrSecretRead,
    secretsCreate: canCreateAny,
    update: !personal && (isProjectAdmin(snapshot, actorId, projectId) || actor.systemRole === 'super_admin'),
    membersRead: !personal && view,
    membersManage: !personal && canManageProjectMembers(snapshot, actorId, projectId),
    categoriesManage: allowWrite && canManageCategories(snapshot, actorId, projectId),
    accessManage: hasShare,
  };
}

export function evaluateSecretCapabilities(
  snapshot: SecretDirectory,
  actorId: Id,
  secretId: Id,
  options: CapabilityOptions = {},
): { effectiveAccess: AccessLevel; capabilities: SecretCapabilities } {
  const secret = snapshot.secrets.get(secretId);
  const project = secret && snapshot.projects.get(secret.projectId);
  if (!secret || !project) {
    return {
      effectiveAccess: 'none',
      capabilities: {
        see: false, reveal: false, update: false, delete: false, move: false, copy: false, manageAccess: false,
      },
    };
  }
  const personal = isPrivateProject(snapshot, project);
  const allowPersonalWrite = options.allowPersonalVaults !== false || !personal;
  const effectiveAccess = evaluateSecretAccess(snapshot, actorId, secretId);
  const canWrite = hasAccess(effectiveAccess, 'write');
  const canMoveFromSource = canWrite && canCreateSecret(snapshot, actorId, secret);
  return {
    effectiveAccess,
    capabilities: {
      see: hasAccess(effectiveAccess, 'see'),
      reveal: hasAccess(effectiveAccess, 'read'),
      update: canWrite && allowPersonalWrite,
      delete: canWrite,
      move: canMoveFromSource,
      copy: hasAccess(effectiveAccess, 'read'),
      manageAccess: !personal && hasAccess(effectiveAccess, 'share'),
    },
  };
}

export function queryProjectMemberDetails(
  snapshot: VaultSnapshot,
  actorId: Id,
  projectId: Id,
): ProjectMemberDetail[] {
  const project = snapshot.projects.get(projectId);
  if (!project) throw new DomainError('NOT_FOUND');
  const actor = snapshot.users.get(actorId);
  const canView = actor?.status === 'active' && (
    hasAccess(evaluateProjectAccess(snapshot, actorId, projectId), 'see') ||
    isProjectMember(snapshot, actorId, projectId) ||
    actor.systemRole === 'super_admin'
  );
  if (!canView) throw new DomainError('FORBIDDEN');
  return snapshot.projectMembers
    .filter((member) => member.projectId === projectId)
    .map((member) => {
      const user = snapshot.users.get(member.userId);
      return {
        ...member,
        name: user?.name ?? member.userId,
        email: user?.email ?? '',
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
}

export function queryEligiblePrincipals(
  snapshot: VaultSnapshot,
  actorId: Id,
  projectId: Id,
): EligiblePrincipals {
  const project = snapshot.projects.get(projectId);
  if (!project) throw new DomainError('NOT_FOUND');
  if (isPrivateProject(snapshot, project)) throw new DomainError('FORBIDDEN');
  const canSee = hasAccess(evaluateProjectAccess(snapshot, actorId, projectId), 'share') ||
    canManageProjectMembers(snapshot, actorId, projectId);
  if (!canSee) throw new DomainError('FORBIDDEN');

  const members = snapshot.projectMembers
    .filter((m) => m.projectId === projectId && snapshot.users.get(m.userId)?.status === 'active')
    .map((m) => {
      const user = snapshot.users.get(m.userId)!;
      return { id: user.id, name: user.name, email: user.email, role: m.role };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const memberIds = new Set(members.map((m) => m.id));
  const groups = [...snapshot.groups.values()]
    .filter((g) => g.memberUserIds.some((uid) => memberIds.has(uid)) ||
      snapshot.users.get(actorId)?.systemRole !== 'user')
    .map((g) => ({ id: g.id, name: g.name }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const roles = projectRoles
    .filter((r) => r !== 'project_admin')
    .map((role) => ({ id: `${projectId}:${role}`, role, label: role }));

  return { members, groups, roles };
}

export function explainProjectAccess(
  snapshot: VaultSnapshot,
  actorId: Id,
  projectId: Id,
): ProjectAccessReport {
  const project = snapshot.projects.get(projectId);
  if (!project) throw new DomainError('NOT_FOUND');
  if (isPrivateProject(snapshot, project)) throw new DomainError('FORBIDDEN');
  if (!hasAccess(evaluateProjectAccess(snapshot, actorId, projectId), 'share')) {
    throw new DomainError('FORBIDDEN');
  }

  const categories = new Map(
    [...snapshot.categories.values()].filter((c) => c.projectId === projectId).map((c) => [c.id, c]),
  );
  const secrets = new Map(
    [...snapshot.secrets.values()].filter((s) => s.projectId === projectId).map((s) => [s.id, s]),
  );
  const activeGrants = [...snapshot.grants.values()].filter((g) => {
    if (g.revokedAt != null) return false;
    if (g.targetType === 'project') return g.targetId === projectId;
    if (g.targetType === 'category') return categories.has(g.targetId);
    if (g.targetType === 'secret') return secrets.has(g.targetId);
    return false;
  });

  const members: MemberAccessExplanation[] = snapshot.projectMembers
    .filter((m) => m.projectId === projectId)
    .map((m) => {
      const user = snapshot.users.get(m.userId);
      const sources: AccessSource[] = [];
      let effectiveLevel: AccessLevel = 'none';
      if (user?.status === 'active') {
        if (m.role === 'project_admin') {
          effectiveLevel = 'share';
          sources.push({
            kind: 'project_admin',
            label: 'Vault admin role',
            scope: 'project',
            targetId: projectId,
            targetName: project.name,
            level: 'share',
          });
        }
        for (const grant of activeGrants) {
          if (!matchesPrincipal(snapshot, m.userId, projectId, grant)) continue;
          const targetName = grant.targetType === 'project'
            ? project.name
            : grant.targetType === 'category'
              ? categories.get(grant.targetId)?.name
              : secrets.get(grant.targetId)?.title;
          const kind = grant.principalType === 'user'
            ? 'direct'
            : grant.principalType === 'group'
              ? 'group'
              : 'project_role';
          const label = grant.principalType === 'user'
            ? 'Direct grant'
            : grant.principalType === 'group'
              ? `Group: ${snapshot.groups.get(grant.principalId)?.name ?? grant.principalId}`
              : `Role: ${grant.principalId.split(':')[1] ?? grant.principalId}`;
          sources.push({
            kind,
            grantId: grant.id,
            label,
            scope: grant.targetType,
            targetId: grant.targetId,
            ...(targetName ? { targetName } : {}),
            level: grant.level,
          });
          if (grant.targetType === 'project' && hasAccess(grant.level, effectiveLevel)) {
            effectiveLevel = grant.level;
          }
        }
      }
      return {
        userId: m.userId,
        name: user?.name ?? m.userId,
        email: user?.email ?? '',
        role: m.role,
        effectiveLevel,
        sources,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));

  return { projectId, members };
}

export function attachProjectCapabilities(
  snapshot: VaultSnapshot,
  actorId: Id,
  project: Project,
  options: CapabilityOptions = {},
): Project & { membershipRole?: ProjectRole; capabilities: ProjectCapabilities } {
  const member = snapshot.projectMembers.find((m) => m.projectId === project.id && m.userId === actorId);
  return {
    ...project,
    ...(member ? { membershipRole: member.role } : {}),
    capabilities: evaluateProjectCapabilities(snapshot, actorId, project.id, options),
  };
}
