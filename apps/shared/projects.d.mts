export interface ProjectLike { name: string; isPersonal: boolean; description?: string }
export function projectLabel(project: ProjectLike): string;
export function projectSummary(project: ProjectLike): string;
