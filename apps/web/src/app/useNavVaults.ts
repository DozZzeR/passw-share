import { useCallback, useEffect, useState } from 'react';
import { projectApi, workspaceApi } from '../shared/api/endpoints';
import type { Id, Project, Workspace } from '../shared/model/types';

/** Vaults for the navigation: the user's own personal vault and the shared ones they belong to. */
export function useNavVaults() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [loaded, setLoaded] = useState(false);

  const reload = useCallback(async () => {
    const [projRes, wsRes] = await Promise.allSettled([projectApi.list(), workspaceApi.list()]);
    if (projRes.status === 'fulfilled') setProjects(projRes.value);
    if (wsRes.status === 'fulfilled') setWorkspaces(wsRes.value);
    setLoaded(true);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const create = useCallback(async (name: string, workspaceId?: Id, description?: string): Promise<Project> => {
    const project = await projectApi.create(name, workspaceId, description);
    setProjects((list) => [...list, project]);
    return project;
  }, []);

  return { projects, workspaces, loaded, reload, create };
}
