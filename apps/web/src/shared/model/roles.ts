import type { ProjectRole } from './types';

const labels: Partial<Record<ProjectRole, string>> = {
  project_admin: 'Project admin',
  member_manager: 'Member manager',
};

/** How a vault role (API: project role) reads in the UI. */
export function roleLabel(role: ProjectRole | string): string {
  return labels[role as ProjectRole] ?? role;
}
