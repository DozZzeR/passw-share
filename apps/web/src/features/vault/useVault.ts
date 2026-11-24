import { useCallback, useEffect, useRef, useState } from 'react';
import { projectApi, secretApi } from '../../shared/api/endpoints';
import type {
  CreateSecretInput, Id, MoveSecretInput, Project, SecretSummary, UpdateSecretInput,
} from '../../shared/model/types';

/**
 * Project + secret list state. Every list request carries a generation number; a response that
 * arrives after a project switch (or unmount) is dropped, so a stale list never replaces the current one.
 */
export function useVault() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<Id | null>(null);
  const [secrets, setSecrets] = useState<SecretSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [domain, setDomain] = useState('');
  const [error, setError] = useState<unknown>(null);
  const generation = useRef(0);

  const loadProjects = useCallback(async () => {
    try {
      const list = await projectApi.list();
      setProjects(list);
      setProjectId((current) => current ?? list[0]?.id ?? null);
    } catch (caught) {
      setError(caught);
    }
  }, []);

  const loadSecrets = useCallback(async (id: Id | null, domainFilter: string) => {
    const ticket = ++generation.current;
    setSecrets([]);
    if (!id) return;
    setLoading(true);
    try {
      const list = await secretApi.list({ projectId: id, domain: domainFilter.trim() });
      if (ticket === generation.current) setSecrets(list);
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
    setSecrets((list) => list.map((item) => (item.id === updated.id ? updated : item)));
  }, []);

  const createProject = useCallback(async (name: string) => {
    const project = await projectApi.create(name);
    setProjects((list) => [...list, project]);
    setProjectId(project.id);
  }, []);

  const createSecret = useCallback(async (input: CreateSecretInput) => {
    const created = await secretApi.create(input);
    if (created.projectId === projectId) setSecrets((list) => [...list, created]);
  }, [projectId]);

  const updateSecret = useCallback(async (id: Id, input: UpdateSecretInput) => {
    replace(await secretApi.update(id, input));
  }, [replace]);

  const deleteSecret = useCallback(async (secret: SecretSummary) => {
    await secretApi.remove(secret.id, secret.version);
    setSecrets((list) => list.filter((item) => item.id !== secret.id));
  }, []);

  const moveSecret = useCallback(async (id: Id, input: MoveSecretInput) => {
    const moved = await secretApi.move(id, input);
    if (moved.projectId === projectId) replace(moved);
    else setSecrets((list) => list.filter((item) => item.id !== id));
  }, [projectId, replace]);

  return {
    projects, projectId, secrets, loading, error, domain,
    selectProject, setDomain, reload, setError,
    createProject, createSecret, updateSecret, deleteSecret, moveSecret,
  };
}

export type VaultModel = ReturnType<typeof useVault>;
