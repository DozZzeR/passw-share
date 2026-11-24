import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../shared/api/client';
import { grantApi, groupApi, projectApi } from '../../shared/api/endpoints';
import type {
  AccessGrant, Category, GrantRequest, Group, Id, Project, ProjectMember, ProjectRole,
} from '../../shared/model/types';

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

/**
 * Loads projects, groups, and per-project categories, members and grants from the API.
 * Independent per-resource generation counters ensure a mutation never blocks `setLoading(false)`
 * or discards unrelated GET results, while stale responses from earlier projects are dropped.
 */
export function useSharing() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [projectId, setProjectIdState] = useState<Id>('');
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoriesForbidden, setCategoriesForbidden] = useState(false);
  const [members, setMembers] = useState<ProjectMember[]>([]);
  const [membersForbidden, setMembersForbidden] = useState(false);
  const [grants, setGrants] = useState<AccessGrant[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const selectedRef = useRef<Id>('');
  const projectGen = useRef(0);
  const catGen = useRef(0);
  const memGen = useRef(0);
  const grantGen = useRef(0);

  const setProjectId = useCallback((nextId: Id) => {
    selectedRef.current = nextId;
    setProjectIdState(nextId);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    Promise.allSettled([projectApi.list(), groupApi.list(controller.signal)]).then(([projRes, groupRes]) => {
      if (controller.signal.aborted) return;
      if (projRes.status === 'fulfilled') {
        setProjects(projRes.value);
        if (!selectedRef.current && projRes.value[0]) {
          selectedRef.current = projRes.value[0].id;
          setProjectIdState(projRes.value[0].id);
        }
      } else if (!isAbort(projRes.reason)) {
        setError(projRes.reason);
      }
      if (groupRes.status === 'fulfilled') {
        setGroups(groupRes.value);
      } else if (!isAbort(groupRes.reason) && !isForbidden(groupRes.reason)) {
        setError((current: unknown) => current ?? groupRes.reason);
      }
    }, () => undefined);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const pTicket = ++projectGen.current;
    const cTicket = ++catGen.current;
    const mTicket = ++memGen.current;
    const gTicket = ++grantGen.current;
    setCategories([]);
    setCategoriesForbidden(false);
    setMembers([]);
    setMembersForbidden(false);
    setGrants([]);
    if (!projectId) {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);
    Promise.allSettled([
      projectApi.listCategories(projectId, controller.signal),
      projectApi.listMembers(projectId, controller.signal),
      grantApi.list({ projectId }, controller.signal),
    ]).then(([catRes, memRes, grantRes]) => {
      if (pTicket !== projectGen.current || controller.signal.aborted) return;
      let firstError: unknown = null;

      if (cTicket === catGen.current) {
        if (catRes.status === 'fulfilled') setCategories(catRes.value);
        else if (isForbidden(catRes.reason)) setCategoriesForbidden(true);
        else if (!isAbort(catRes.reason)) firstError ??= catRes.reason;
      }

      if (mTicket === memGen.current) {
        if (memRes.status === 'fulfilled') setMembers(memRes.value);
        else if (isForbidden(memRes.reason)) setMembersForbidden(true);
        else if (!isAbort(memRes.reason)) firstError ??= memRes.reason;
      }

      if (gTicket === grantGen.current) {
        if (grantRes.status === 'fulfilled') setGrants(grantRes.value);
        else if (!isAbort(grantRes.reason) && !isForbidden(grantRes.reason)) firstError ??= grantRes.reason;
      }

      if (firstError !== null) setError(firstError);
      setLoading(false);
    }, () => undefined);

    return () => {
      projectGen.current += 1;
      controller.abort();
    };
  }, [projectId]);

  const createCategory = useCallback(async (name: string, slug?: string) => {
    const targetProject = projectId;
    const category = await projectApi.createCategory(targetProject, name, slug);
    if (selectedRef.current !== targetProject) return;
    catGen.current += 1;
    setCategoriesForbidden(false);
    setCategories((list) => [...list.filter((item) => item.id !== category.id), category]);
  }, [projectId]);

  const addMember = useCallback(async (userId: Id, role: ProjectRole) => {
    const targetProject = projectId;
    const member = await projectApi.addMember(targetProject, userId, role);
    if (selectedRef.current !== targetProject) return;
    memGen.current += 1;
    setMembersForbidden(false);
    setMembers((list) => [...list.filter((item) => item.userId !== member.userId), member]);
  }, [projectId]);

  const removeMember = useCallback(async (userId: Id) => {
    const targetProject = projectId;
    await projectApi.removeMember(targetProject, userId);
    if (selectedRef.current !== targetProject) return;
    memGen.current += 1;
    setMembers((list) => list.filter((member) => member.userId !== userId));
  }, [projectId]);

  const createGrant = useCallback(async (request: GrantRequest) => {
    const targetProject = request.targetType === 'project' ? request.targetId : (request.projectId ?? projectId);
    const grant = await grantApi.create(request);
    if (selectedRef.current !== targetProject) return;
    grantGen.current += 1;
    setGrants((list) => [...list.filter((item) => item.id !== grant.id), grant]);
  }, [projectId]);

  const revokeGrant = useCallback(async (id: Id) => {
    const targetProject = projectId;
    await grantApi.revoke(id);
    if (selectedRef.current !== targetProject) return;
    grantGen.current += 1;
    const stamp = new Date().toISOString();
    setGrants((list) => list.map((grant) => (grant.id === id ? { ...grant, revokedAt: grant.revokedAt ?? stamp } : grant)));
  }, [projectId]);

  const selectedProject = projects.find((project) => project.id === projectId) ?? null;

  return {
    projects, selectedProject, groups, projectId, setProjectId,
    categories, categoriesForbidden, members, membersForbidden, grants, loading, error, setError,
    createCategory, addMember, removeMember, createGrant, revokeGrant,
  };
}

export type SharingModel = ReturnType<typeof useSharing>;
