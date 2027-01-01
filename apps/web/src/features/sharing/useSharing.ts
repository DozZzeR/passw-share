import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../shared/api/client';
import { grantApi, groupApi, projectApi, secretApi } from '../../shared/api/endpoints';
import type {
  AccessGrant, Category, EligiblePrincipals, GrantRequest, Group, Id, Project, ProjectAccessReport,
  ProjectMember, ProjectRole, RoleRequestList, SecretSummary,
} from '../../shared/model/types';

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

/**
 * Loads projects, groups, and per-project categories, members, grants, eligible principals, and
 * effective-access explanations from the API.
 */
export function useSharing(initialProjectId?: Id) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [projectId, setProjectIdState] = useState<Id>(initialProjectId ?? '');
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoriesForbidden, setCategoriesForbidden] = useState(false);
  const [members, setMembers] = useState<ProjectMember[]>([]);
  const [membersForbidden, setMembersForbidden] = useState(false);
  const [grants, setGrants] = useState<AccessGrant[]>([]);
  const [roleRequests, setRoleRequests] = useState<RoleRequestList | null>(null);
  const [secrets, setSecrets] = useState<SecretSummary[]>([]);
  const [eligiblePrincipals, setEligiblePrincipals] = useState<EligiblePrincipals | null>(null);
  const [accessReport, setAccessReport] = useState<ProjectAccessReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const selectedRef = useRef<Id>(initialProjectId ?? '');
  const projectGen = useRef(0);
  const catGen = useRef(0);
  const memGen = useRef(0);
  const grantGen = useRef(0);

  const setProjectId = useCallback((nextId: Id) => {
    selectedRef.current = nextId;
    setProjectIdState(nextId);
  }, []);

  useEffect(() => {
    if (initialProjectId && initialProjectId !== selectedRef.current) {
      selectedRef.current = initialProjectId;
      setProjectIdState(initialProjectId);
    }
  }, [initialProjectId]);

  useEffect(() => {
    const controller = new AbortController();
    Promise.allSettled([projectApi.list(), groupApi.list(controller.signal)]).then(([projRes, groupRes]) => {
      if (controller.signal.aborted) return;
      if (projRes.status === 'fulfilled') {
        setProjects(projRes.value);
        if (!selectedRef.current && projRes.value[0]) {
          const defaultProject = projRes.value.find((p) => !p.isPersonal) ?? projRes.value[0];
          selectedRef.current = defaultProject.id;
          setProjectIdState(defaultProject.id);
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

  /** Pending role requests; only member managers and above may list them, so a refusal just hides the list. */
  const refreshRoleRequests = useCallback((targetProject: Id, signal?: AbortSignal) => {
    projectApi.roleRequests(targetProject, signal).then((list) => {
      if (selectedRef.current === targetProject && !signal?.aborted) setRoleRequests(list);
    }, () => {
      if (selectedRef.current === targetProject && !signal?.aborted) setRoleRequests(null);
    });
  }, []);

  const refreshAccessAux = useCallback((targetProject: Id, signal?: AbortSignal) => {
    Promise.allSettled([
      projectApi.eligiblePrincipals(targetProject, signal),
      projectApi.accessReport(targetProject, signal),
      secretApi.list({ projectId: targetProject }, signal),
    ]).then(([eligRes, reportRes, secretRes]) => {
      if (selectedRef.current !== targetProject || signal?.aborted) return;
      setEligiblePrincipals(eligRes.status === 'fulfilled' ? eligRes.value : null);
      setAccessReport(reportRes.status === 'fulfilled' ? reportRes.value : null);
      // Secret targets for the grant picker; only entries in this project.
      setSecrets(secretRes.status === 'fulfilled' ? secretRes.value.filter((item) => item.projectId === targetProject) : []);
    }, () => undefined);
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
    setEligiblePrincipals(null);
    setAccessReport(null);
    setRoleRequests(null);
    setSecrets([]);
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
    refreshAccessAux(projectId, controller.signal);
    refreshRoleRequests(projectId, controller.signal);

    return () => {
      projectGen.current += 1;
      controller.abort();
    };
  }, [projectId, refreshAccessAux, refreshRoleRequests]);

  const createCategory = useCallback(async (name: string, slug?: string) => {
    const targetProject = projectId;
    const category = await projectApi.createCategory(targetProject, name, slug);
    if (selectedRef.current !== targetProject) return;
    catGen.current += 1;
    setCategoriesForbidden(false);
    setCategories((list) => [...list.filter((item) => item.id !== category.id), category]);
  }, [projectId]);

  const addMember = useCallback(async (userIdOrEmail: Id, role: ProjectRole) => {
    const targetProject = projectId;
    const member = await projectApi.addMember(targetProject, userIdOrEmail, role);
    if (selectedRef.current !== targetProject) return;
    memGen.current += 1;
    setMembersForbidden(false);
    setMembers((list) => [...list.filter((item) => item.userId !== member.userId), member]);
    refreshAccessAux(targetProject);
    // The add response may carry only the user ID; reload the list so the row shows name and email.
    if (!member.name || !member.email) {
      const ticket = memGen.current;
      projectApi.listMembers(targetProject).then((list) => {
        if (selectedRef.current === targetProject && ticket === memGen.current) setMembers(list);
      }, () => undefined);
    }
  }, [projectId, refreshAccessAux]);

  const requestRole = useCallback(async (userIdOrEmail: Id, role: ProjectRole) => {
    const targetProject = projectId;
    await projectApi.requestRole(targetProject, userIdOrEmail, role);
    refreshRoleRequests(targetProject);
  }, [projectId, refreshRoleRequests]);

  /** Approving adds the member: reload members, access and the pending list. */
  const approveRoleRequest = useCallback(async (requestId: Id) => {
    const targetProject = projectId;
    try {
      await projectApi.approveRoleRequest(targetProject, requestId);
    } finally {
      refreshRoleRequests(targetProject);
    }
    if (selectedRef.current !== targetProject) return;
    const ticket = ++memGen.current;
    const list = await projectApi.listMembers(targetProject);
    if (selectedRef.current === targetProject && ticket === memGen.current) setMembers(list);
    refreshAccessAux(targetProject);
  }, [projectId, refreshAccessAux, refreshRoleRequests]);

  const rejectRoleRequest = useCallback(async (requestId: Id) => {
    const targetProject = projectId;
    try {
      await projectApi.rejectRoleRequest(targetProject, requestId);
    } finally {
      refreshRoleRequests(targetProject);
    }
  }, [projectId, refreshRoleRequests]);

  const removeMember = useCallback(async (userId: Id) => {
    const targetProject = projectId;
    await projectApi.removeMember(targetProject, userId);
    if (selectedRef.current !== targetProject) return;
    memGen.current += 1;
    setMembers((list) => list.filter((member) => member.userId !== userId));
    refreshAccessAux(targetProject);
  }, [projectId, refreshAccessAux]);

  const transferProject = useCallback((userId: Id) => projectApi.transfer(projectId, userId), [projectId]);

  const createGrant = useCallback(async (request: GrantRequest) => {
    const targetProject = request.targetType === 'project' ? request.targetId : (request.projectId ?? projectId);
    const grant = await grantApi.create(request);
    if (selectedRef.current !== targetProject) return;
    grantGen.current += 1;
    setGrants((list) => [...list.filter((item) => item.id !== grant.id), grant]);
    refreshAccessAux(targetProject);
  }, [projectId, refreshAccessAux]);

  const revokeGrant = useCallback(async (id: Id) => {
    const targetProject = projectId;
    await grantApi.revoke(id);
    if (selectedRef.current !== targetProject) return;
    grantGen.current += 1;
    const stamp = new Date().toISOString();
    setGrants((list) => list.map((grant) => (grant.id === id ? { ...grant, revokedAt: grant.revokedAt ?? stamp } : grant)));
    refreshAccessAux(targetProject);
  }, [projectId, refreshAccessAux]);

  const selectedProject = projects.find((project) => project.id === projectId) ?? null;

  return {
    projects, selectedProject, groups, projectId, setProjectId,
    categories, categoriesForbidden, members, membersForbidden, grants,
    secrets, eligiblePrincipals, accessReport, loading, error, setError,
    roleRequests, requestRole, approveRoleRequest, rejectRoleRequest,
    createCategory, addMember, removeMember, transferProject, createGrant, revokeGrant,
  };
}

export type SharingModel = ReturnType<typeof useSharing>;
