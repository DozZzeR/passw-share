/** How a vault (API: project) is named in the UI: a personal one is the user's "My Vault". */
export function projectLabel(project) {
  return project.isPersonal ? 'My Vault' : project.name;
}

/** The line under a vault's name: its own description, else what kind of vault it is. */
export function projectSummary(project) {
  if (project.description) return project.description;
  return project.isPersonal ? 'Your personal secrets. Only you can see them.' : 'Shared project.';
}
