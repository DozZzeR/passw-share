import type { ReactNode } from 'react';
import { isAdmin } from '../model/types';
import type {
  AccountCapabilities, Project, ProjectCapabilities, PublicUser, SecretCapabilities, SecretSummary,
} from '../model/types';

/**
 * Capability evaluator for the Web UI. Always trusts server-computed `capabilities` when present;
 * falls back gracefully for minimal test fixtures that omit optional capability payloads.
 * UI checks are presentation hints only — the API enforces every rule independently.
 */
export function canAccount(
  user: PublicUser | null | undefined,
  capability: keyof AccountCapabilities,
): boolean {
  if (!user) return false;
  if (user.capabilities) return user.capabilities[capability] === true;
  const admin = isAdmin(user);
  switch (capability) {
    case 'personalVaultUse':
    case 'personalVaultWrite':
      return true;
    case 'vaultCreate':
      // Old servers send no right at all: absent means allowed, as before.
      return admin || user.canCreateProjects !== false;
    case 'serverUsersManage':
    case 'serverVaultsManage':
    case 'serverGroupsManage':
    case 'serverAgentsManage':
    case 'serverAuditRead':
      return admin;
    case 'serverRolesManage':
    case 'serverMaintenance':
      return user.systemRole === 'super_admin';
  }
}

export function canProject(
  project: Project | null | undefined,
  capability: keyof ProjectCapabilities,
): boolean {
  if (!project) return false;
  if (project.capabilities) return project.capabilities[capability] === true;
  if (capability === 'view' || capability === 'secretsBrowse' || capability === 'secretsCreate') return true;
  return !project.isPersonal;
}

export function canSecret(
  secret: SecretSummary | null | undefined,
  capability: keyof SecretCapabilities,
): boolean {
  if (!secret) return false;
  if (secret.capabilities) return secret.capabilities[capability] === true;
  return capability !== 'manageAccess';
}

export function Can({ allowed, children }: { allowed: boolean; children: ReactNode }) {
  return allowed ? <>{children}</> : null;
}
