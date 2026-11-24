import { useCallback, useEffect, useState } from 'react';
import { grantApi, projectApi } from '../../shared/api/endpoints';
import type {
  AccessGrant, Category, GrantRequest, Id, Project, ProjectMember, ProjectRole,
} from '../../shared/model/types';

/**
 * The API exposes no list endpoints for categories, members or grants, so this feature keeps the
 * ones created in the current session (in memory only) to offer them as targets and for revocation.
 */
export function useSharing() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<Id>('');
  const [categories, setCategories] = useState<Category[]>([]);
  const [members, setMembers] = useState<ProjectMember[]>([]);
  const [grants, setGrants] = useState<AccessGrant[]>([]);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let active = true;
    projectApi.list().then(
      (list) => {
        if (!active) return;
        setProjects(list);
        setProjectId((current) => current || (list[0]?.id ?? ''));
      },
      (caught: unknown) => {
        if (active) setError(caught);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  const createCategory = useCallback(async (name: string, slug?: string) => {
    const category = await projectApi.createCategory(projectId, name, slug);
    setCategories((list) => [...list, category]);
  }, [projectId]);

  const addMember = useCallback(async (userId: Id, role: ProjectRole) => {
    const member = await projectApi.addMember(projectId, userId, role);
    setMembers((list) => [...list, member]);
  }, [projectId]);

  const createGrant = useCallback(async (request: GrantRequest) => {
    const grant = await grantApi.create(request);
    setGrants((list) => [...list, grant]);
  }, []);

  const revokeGrant = useCallback(async (id: Id) => {
    // `revoked: false` means it was already revoked; either way the grant is no longer active.
    await grantApi.revoke(id);
    const stamp = new Date().toISOString();
    setGrants((list) => list.map((grant) => (grant.id === id ? { ...grant, revokedAt: grant.revokedAt ?? stamp } : grant)));
  }, []);

  return {
    projects, projectId, setProjectId, categories, members, grants, error, setError,
    createCategory, addMember, createGrant, revokeGrant,
  };
}

export type SharingModel = ReturnType<typeof useSharing>;
