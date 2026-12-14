import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { projectApi, secretApi, workspaceApi } from '../../shared/api/endpoints';
import type {
  CreateSecretInput, CopySecretInput, Id, MoveSecretInput, Project, SecretSummary, UpdateSecretInput, Workspace,
} from '../../shared/model/types';

/** Virtual project scope backed by unfiltered `GET /secrets` for direct secret-level grants. */
export const SHARED_PROJECT_ID = '__shared__';

/**
 * Project + secret list state. Every list request carries a generation number; a response that
 * arrives after a project switch (or unmount) is dropped, so a stale list never replaces the current one.
 */
export function useVault() {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<Id | null>(null);
  const [rawSecrets, setRawSecrets] = useState<SecretSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [domain, setDomain] = useState('');
  const [error, setError] = useState<unknown>(null);
  const generation = useRef(0);

  const loadProjects = useCallback(async () => {
    const [projRes, wsRes] = await Promise.allSettled([projectApi.list(), workspaceApi.list()]);
    if (projRes.status === 'fulfilled') {
      setProjects(projRes.value);
      setProjectId((current) => current ?? projRes.value[0]?.id ?? SHARED_PROJECT_ID);
    } else {
      setError(projRes.reason);
    }
    if (wsRes.status === 'fulfilled') setWorkspaces(wsRes.value);
  }, []);

  const loadSecrets = useCallback(async (id: Id | null, domainFilter: string) => {
    const ticket = ++generation.current;
    setRawSecrets([]);
    if (!id) return;
    setLoading(true);
    try {
      const list = id === SHARED_PROJECT_ID
        ? await secretApi.list({ domain: domainFilter.trim() })
        : await secretApi.list({ projectId: id, domain: domainFilter.trim() });
      if (ticket === generation.current) setRawSecrets(list);
    } catch (caught) {
      if (ticket === generation.current) setError(caught);
    } finally {
      if (ticket === generation.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    void loadSecrets(projectId, domain);
    return () => {
      generation.current += 1;
    };
  }, [projectId, domain, loadSecrets]);

  const knownProjectIds = useMemo(() => new Set(projects.map((p) => p.id)), [projects]);
  const secrets = useMemo(
    () => (projectId === SHARED_PROJECT_ID
      ? rawSecrets.filter((item) => !knownProjectIds.has(item.projectId))
      : rawSecrets.filter((item) => item.projectId === projectId)),
    [projectId, rawSecrets, knownProjectIds],
  );

  const selectProject = useCallback((id: Id) => {
    setError(null);
    setProjectId(id);
  }, []);

  /** Explicit refetch after a conflict: never retries the failed write. */
  const reload = useCallback(async () => {
    setError(null);
    await Promise.all([loadProjects(), loadSecrets(projectId, domain)]);
  }, [loadProjects, loadSecrets, projectId, domain]);

  const replace = useCallback((updated: SecretSummary) => {
    setRawSecrets((list) => list.map((item) => (item.id === updated.id ? updated : item)));
  }, []);

  const createProject = useCallback(async (name: string, workspaceId?: Id, description?: string) => {
    const project = await projectApi.create(name, workspaceId, description);
    setProjects((list) => [...list, project]);
    setProjectId(project.id);
  }, []);

  const updateProject = useCallback(async (id: Id, changes: { name?: string; description?: string }) => {
    const updated = await projectApi.update(id, changes);
    setProjects((list) => list.map((project) => (project.id === updated.id ? updated : project)));
  }, []);

  const createSecret = useCallback(async (input: CreateSecretInput) => {
    const ticket = generation.current;
    const created = await secretApi.create(input);
    const wantedDomain = domain.trim().toLowerCase();
    if (ticket === generation.current && created.projectId === projectId &&
        (!wantedDomain || created.domain?.trim().toLowerCase() === wantedDomain)) {
      setRawSecrets((list) => [...list.filter((item) => item.id !== created.id), created]);
    }
  }, [projectId, domain]);

  const updateSecret = useCallback(async (id: Id, input: UpdateSecretInput) => {
    replace(await secretApi.update(id, input));
  }, [replace]);

  const deleteSecret = useCallback(async (secret: SecretSummary) => {
    await secretApi.remove(secret.id, secret.version);
    setRawSecrets((list) => list.filter((item) => item.id !== secret.id));
  }, []);

  const moveSecret = useCallback(async (id: Id, input: MoveSecretInput) => {
    const moved = await secretApi.move(id, input);
    if (moved.projectId === projectId) replace(moved);
    else setRawSecrets((list) => list.filter((item) => item.id !== id));
  }, [projectId, replace]);

  const copySecret = useCallback(async (id: Id, input: CopySecretInput) => {
    const ticket = generation.current;
    const copied = await secretApi.copy(id, input);
    const wantedDomain = domain.trim().toLowerCase();
    if (ticket === generation.current && copied.projectId === projectId &&
        (!wantedDomain || copied.domain?.trim().toLowerCase() === wantedDomain)) {
      setRawSecrets((list) => [...list.filter((item) => item.id !== copied.id), copied]);
    }
  }, [projectId, domain]);

  return {
    workspaces, projects, projectId, secrets, loading, error, domain,
    selectProject, setDomain, reload, setError,
    createProject, updateProject, createSecret, updateSecret, deleteSecret, moveSecret, copySecret,
  };
}

export type VaultModel = ReturnType<typeof useVault>;
