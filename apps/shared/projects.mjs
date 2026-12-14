/** How a project is named in the UI: a personal project is the user's "Personal Vault". */
export function projectLabel(project) {
  return project.isPersonal ? 'Personal Vault' : project.name;
}

/** The line under a project's name: its own description, else what kind of project it is. */
export function projectSummary(project) {
  if (project.description) return project.description;
  return project.isPersonal ? 'Only you can see it.' : 'Shared project.';
}
