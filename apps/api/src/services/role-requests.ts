import { DomainError } from '@passw-share/core';
import type { AddProjectMember, Id, ProjectMember, ProjectRole, VaultService } from '@passw-share/core';

/**
 * A member manager's request to add someone to the project. A project admin approves it, which adds
 * the member, or rejects it; the requester may withdraw it.
 */
export interface RoleRequest {
  id: Id;
  projectId: Id;
  userId: Id;
  role: ProjectRole;
  requestedBy: Id;
  createdAt: string;
}

export interface RoleRequestStore {
  list(projectId: Id): Promise<RoleRequest[]>;
  find(id: Id): Promise<RoleRequest | undefined>;
  /** Saves a request; false when the user already has a pending request in that project. */
  create(request: RoleRequest): Promise<boolean>;
  /** Deletes a request; false when it was already gone (resolved concurrently). */
  remove(id: Id): Promise<boolean>;
}

export class MemoryRoleRequestStore implements RoleRequestStore {
  private readonly requests = new Map<Id, RoleRequest>();
  async list(projectId: Id) {
    return [...this.requests.values()].filter((r) => r.projectId === projectId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async find(id: Id) { return this.requests.get(id); }
  async create(request: RoleRequest) {
    if ([...this.requests.values()].some((r) => r.projectId === request.projectId && r.userId === request.userId)) return false;
    this.requests.set(request.id, { ...request });
    return true;
  }
  async remove(id: Id) { return this.requests.delete(id); }
}

export interface RoleRequestView extends RoleRequest {
  name?: string;
  email?: string;
  requestedByName?: string;
  /** For the project admin who decides: who invited this person to the server and when. */
  invitedByName?: string;
  invitedAt?: string;
}

export interface RoleRequestList {
  /** Whether the caller approves and rejects requests (project admin). */
  canApprove: boolean;
  requests: RoleRequestView[];
}

export class RoleRequestService {
  constructor(
    private readonly vault: VaultService,
    private readonly store: RoleRequestStore,
    private readonly newId: () => Id,
    private readonly now: () => number = Date.now,
  ) {}

  async list(actorId: Id, projectId: Id): Promise<RoleRequestList> {
    const policy = await this.vault.roleRequestPolicy(actorId, projectId);
    const requests = await this.store.list(projectId);
    const named = await Promise.all(requests.map(async (request) => {
      const [user, by] = await Promise.all([this.vault.getUser(request.userId), this.vault.getUser(request.requestedBy)]);
      const inviter = policy.canApprove && user?.invitedBy ? await this.vault.getUser(user.invitedBy) : undefined;
      return {
        ...request,
        ...(user ? { name: user.name, email: user.email } : {}),
        ...(by ? { requestedByName: by.name } : {}),
        ...(inviter ? { invitedByName: inviter.name, invitedAt: user?.invitedAt } : {}),
      };
    }));
    return { ...policy, requests: named };
  }

  async request(actorId: Id, projectId: Id, input: AddProjectMember): Promise<RoleRequest> {
    const { userId, role } = await this.vault.checkRoleRequest(actorId, projectId, input);
    const request: RoleRequest = {
      id: this.newId(), projectId, userId, role, requestedBy: actorId, createdAt: new Date(this.now()).toISOString(),
    };
    if (!await this.store.create(request)) throw new DomainError('CONFLICT');
    await this.vault.recordAuditEvent({
      actorId, action: 'project.role_requested', targetId: projectId, meta: { requestId: request.id, userId, role },
    });
    return request;
  }

  /** Adds the member as requested; the vault re-checks that the approver may hand out this role. */
  async approve(actorId: Id, projectId: Id, requestId: Id): Promise<ProjectMember> {
    const request = await this.pending(projectId, requestId);
    const policy = await this.vault.roleRequestPolicy(actorId, projectId);
    if (!policy.canApprove) throw new DomainError('FORBIDDEN');
    let member: ProjectMember;
    try {
      member = await this.vault.addProjectMember(actorId, projectId, { userId: request.userId, role: request.role });
    } catch (error) {
      // Already a member, or the account is gone: the request is moot either way.
      if (error instanceof DomainError && (error.code === 'CONFLICT' || error.code === 'INVALID_INPUT')) {
        await this.store.remove(request.id);
      }
      throw error;
    }
    await this.store.remove(request.id);
    await this.vault.recordAuditEvent({
      actorId, action: 'project.role_request_approved', targetId: projectId,
      meta: { requestId: request.id, userId: request.userId, role: request.role },
    });
    return member;
  }

  /** A project admin rejects a request, or its requester withdraws it. */
  async reject(actorId: Id, projectId: Id, requestId: Id): Promise<void> {
    const request = await this.pending(projectId, requestId);
    const policy = await this.vault.roleRequestPolicy(actorId, projectId);
    if (!policy.canApprove && request.requestedBy !== actorId) throw new DomainError('FORBIDDEN');
    if (!await this.store.remove(request.id)) throw new DomainError('NOT_FOUND');
    await this.vault.recordAuditEvent({
      actorId, action: 'project.role_request_rejected', targetId: projectId,
      meta: { requestId: request.id, userId: request.userId, role: request.role },
    });
  }

  private async pending(projectId: Id, requestId: Id): Promise<RoleRequest> {
    const request = await this.store.find(requestId);
    if (!request || request.projectId !== projectId) throw new DomainError('NOT_FOUND');
    return request;
  }
}
