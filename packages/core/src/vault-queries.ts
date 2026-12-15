import {
  canManageCategories, canRevokeAccess, evaluateCategoryAccess, evaluateProjectAccess, hasAccess, resolveTargetProject,
} from './access.js';
import { DomainError } from './types.js';
import type {
  AccessGrant, Category, GrantFilter, Group, Id, ProjectMember, User, VaultSnapshot, Workspace,
} from './types.js';

function isActiveAdmin(user: User | undefined): user is User {
  return user?.status === 'active' && (user.systemRole === 'admin' || user.systemRole === 'super_admin');
}

function canSeeProject(snapshot: VaultSnapshot, actorId: Id, projectId: Id): boolean {
  const active = snapshot.users.get(actorId)?.status === 'active';
  return hasAccess(evaluateProjectAccess(snapshot, actorId, projectId), 'see') ||
    (active && snapshot.projectMembers.some((member) =>
      member.projectId === projectId && member.userId === actorId));
}

export function queryWorkspaces(snapshot: VaultSnapshot, actorId: Id): Workspace[] {
  const actor = snapshot.users.get(actorId);
  if (actor?.status !== 'active') return [];

  const visibleTeamWorkspaces = new Set<Id>();
  for (const project of snapshot.projects.values()) {
    if (!project.isPersonal && canSeeProject(snapshot, actorId, project.id)) {
      visibleTeamWorkspaces.add(project.workspaceId);
    }
  }

  return [...snapshot.workspaces.values()].filter((workspace) => {
    if (workspace.kind === 'personal') return workspace.ownerUserId === actorId;
    return isActiveAdmin(actor) || visibleTeamWorkspaces.has(workspace.id);
  });
}

export function queryCategories(snapshot: VaultSnapshot, actorId: Id, projectId: Id): Category[] {
  if (!snapshot.projects.has(projectId)) throw new DomainError('NOT_FOUND');
  const categories = [...snapshot.categories.values()].filter((category) => category.projectId === projectId);
  if (canManageCategories(snapshot, actorId, projectId)) return categories;
  const visible = categories.filter((category) =>
    hasAccess(evaluateCategoryAccess(snapshot, actorId, category.id), 'see'));
  if (!canSeeProject(snapshot, actorId, projectId) && visible.length === 0) {
    throw new DomainError('FORBIDDEN');
  }
  return visible;
}

export function queryProjectMembers(snapshot: VaultSnapshot, actorId: Id, projectId: Id): ProjectMember[] {
  if (!snapshot.projects.has(projectId)) throw new DomainError('NOT_FOUND');
  if (!canSeeProject(snapshot, actorId, projectId)) throw new DomainError('FORBIDDEN');
  return snapshot.projectMembers.filter((member) => member.projectId === projectId);
}

export function queryGrants(snapshot: VaultSnapshot, actorId: Id, filter: GrantFilter = {}): AccessGrant[] {
  if (snapshot.users.get(actorId)?.status !== 'active') return [];
  return [...snapshot.grants.values()].filter((grant) => {
    if (filter.targetType !== undefined && grant.targetType !== filter.targetType) return false;
    if (filter.targetId !== undefined && grant.targetId !== filter.targetId) return false;
    if (filter.projectId !== undefined && resolveTargetProject(snapshot, grant)?.id !== filter.projectId) {
      return false;
    }
    // Only actors allowed to manage grants on the exact target (share + personal-vault wall) may enumerate them.
    return canRevokeAccess(snapshot, actorId, grant);
  });
}

export function queryGroups(snapshot: VaultSnapshot, actorId: Id): Group[] {
  const actor = snapshot.users.get(actorId);
  if (actor?.status !== 'active') return [];
  const groups = [...snapshot.groups.values()];
  if (isActiveAdmin(actor)) return groups;
  return groups.filter((group) => group.memberUserIds.includes(actorId));
}

export function queryUsers(snapshot: VaultSnapshot, actorId: Id): User[] {
  if (!isActiveAdmin(snapshot.users.get(actorId))) throw new DomainError('FORBIDDEN');
  return [...snapshot.users.values()];
}
