import type { SnapshotScope } from './ports.js';
import type { AccessGrant, Id, Secret, VaultSnapshot } from './types.js';

/**
 * Reference implementation of SnapshotScope over a full snapshot. Stores that query by scope
 * (PostgreSQL) must return exactly this slice; the in-memory store uses it directly so every
 * core test runs against narrowed snapshots.
 */
export function narrowSnapshot(full: VaultSnapshot, scope: SnapshotScope): VaultSnapshot {
  const projectIds = scope.projects === 'all' ? null : new Set(scope.projects);
  const inScope = (projectId: Id) => projectIds === null || projectIds.has(projectId);

  const projects = new Map([...full.projects].filter(([id]) => inScope(id)));
  const workspaceIds = new Set([...projects.values()].map((project) => project.workspaceId));
  const workspaces = projectIds === null
    ? new Map(full.workspaces)
    : new Map([...full.workspaces].filter(([id]) => workspaceIds.has(id)));
  const categories = new Map([...full.categories].filter(([, category]) => inScope(category.projectId)));
  const projectMembers = full.projectMembers.filter((member) => inScope(member.projectId));

  const wanted = scope.secrets;
  const domain = wanted && 'domain' in wanted ? wanted.domain?.trim().toLowerCase() : undefined;
  const ids = wanted && 'ids' in wanted ? new Set(wanted.ids) : null;
  const secrets = new Map<Id, Secret>();
  if (wanted) {
    for (const [id, secret] of full.secrets) {
      if (!inScope(secret.projectId)) continue;
      if (ids !== null && !ids.has(id)) continue;
      if (domain !== undefined && secret.domain?.trim().toLowerCase() !== domain) continue;
      secrets.set(id, secret);
    }
  }

  const covers = (grant: AccessGrant) =>
    (grant.targetType === 'project' && projects.has(grant.targetId)) ||
    (grant.targetType === 'category' && categories.has(grant.targetId)) ||
    (grant.targetType === 'secret' && secrets.has(grant.targetId));
  const grants = new Map([...full.grants].filter(([, grant]) => covers(grant)));

  return {
    users: full.users, groups: full.groups, workspaces, projects, categories, projectMembers, secrets, grants,
  };
}
