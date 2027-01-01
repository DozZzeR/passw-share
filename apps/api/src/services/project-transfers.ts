import { DomainError } from '@passw-share/core';
import type { Id, VaultService } from '@passw-share/core';

/** How long the project's members have to notice a super admin's transfer and its admin to cancel it. */
export const TRANSFER_DELAY_MS = 3 * 24 * 60 * 60 * 1000;

/** A super admin's request to hand a project to another member; it takes effect at `dueAt`. */
export interface ProjectTransfer {
  projectId: Id;
  toUserId: Id;
  requestedBy: Id;
  createdAt: string;
  dueAt: string;
}

export interface ProjectTransferStore {
  list(): Promise<ProjectTransfer[]>;
  find(projectId: Id): Promise<ProjectTransfer | undefined>;
  /** Saves a request; false when the project already has a pending one. */
  create(transfer: ProjectTransfer): Promise<boolean>;
  /** Removes and returns a project's request; undefined when it was already gone. */
  take(projectId: Id): Promise<ProjectTransfer | undefined>;
  /** Removes and returns the requests due by `now`, each to one caller only. */
  takeDue(now: string): Promise<ProjectTransfer[]>;
}

export class MemoryProjectTransferStore implements ProjectTransferStore {
  private readonly transfers = new Map<Id, ProjectTransfer>();
  async list() { return [...this.transfers.values()]; }
  async find(projectId: Id) { return this.transfers.get(projectId); }
  async create(transfer: ProjectTransfer) {
    if (this.transfers.has(transfer.projectId)) return false;
    this.transfers.set(transfer.projectId, { ...transfer });
    return true;
  }
  async take(projectId: Id) {
    const transfer = this.transfers.get(projectId);
    this.transfers.delete(projectId);
    return transfer;
  }
  async takeDue(now: string) {
    const due = [...this.transfers.values()].filter((transfer) => transfer.dueAt <= now);
    for (const { projectId } of due) this.transfers.delete(projectId);
    return due;
  }
}

export interface ProjectTransferView extends ProjectTransfer {
  toName?: string;
  toEmail?: string;
  requestedByName?: string;
  /** The project's admin, or a super admin. */
  canCancel: boolean;
}

export class ProjectTransferService {
  constructor(
    private readonly vault: VaultService,
    private readonly store: ProjectTransferStore,
    private readonly now: () => number = Date.now,
  ) {}

  /** The project admin hands the project over at once; a super admin's pending transfer is dropped. */
  async transferNow(actorId: Id, projectId: Id, toUserId: Id): Promise<void> {
    await this.vault.transferProject(actorId, projectId, toUserId);
    const pending = await this.store.take(projectId);
    if (pending) await this.cancelled(actorId, pending);
  }

  async request(actorId: Id, projectId: Id, toUserId: Id): Promise<ProjectTransfer> {
    await this.vault.checkServerTransfer(actorId, projectId, toUserId);
    const now = this.now();
    const transfer: ProjectTransfer = {
      projectId, toUserId, requestedBy: actorId,
      createdAt: new Date(now).toISOString(), dueAt: new Date(now + TRANSFER_DELAY_MS).toISOString(),
    };
    if (!await this.store.create(transfer)) throw new DomainError('CONFLICT');
    await this.vault.recordAuditEvent({
      actorId, action: 'project.transfer_requested', targetId: projectId, meta: { toUserId, dueAt: transfer.dueAt },
    });
    return transfer;
  }

  /** What every member of the project sees, so that a transfer never comes as a surprise. */
  async pending(actorId: Id, projectId: Id): Promise<ProjectTransferView | null> {
    const { canCancel } = await this.vault.projectTransferPolicy(actorId, projectId);
    const transfer = await this.store.find(projectId);
    if (!transfer) return null;
    const [to, by] = await Promise.all([this.vault.getUser(transfer.toUserId), this.vault.getUser(transfer.requestedBy)]);
    return {
      ...transfer, canCancel,
      ...(to ? { toName: to.name, toEmail: to.email } : {}),
      ...(by ? { requestedByName: by.name } : {}),
    };
  }

  /** Pending transfers by project, for callers who already passed the server admin check. */
  async byProject(): Promise<Map<Id, ProjectTransfer>> {
    return new Map((await this.store.list()).map((transfer) => [transfer.projectId, transfer]));
  }

  async cancel(actorId: Id, projectId: Id): Promise<void> {
    const { canCancel } = await this.vault.projectTransferPolicy(actorId, projectId);
    if (!canCancel) throw new DomainError('FORBIDDEN');
    const transfer = await this.store.take(projectId);
    if (!transfer) throw new DomainError('NOT_FOUND');
    await this.cancelled(actorId, transfer);
  }

  /**
   * Completes the transfers that are due. Every right is checked again: one whose requester is no
   * longer a super admin, or whose target left the project, is dropped. Returns how many completed.
   */
  async completeDue(): Promise<number> {
    let completed = 0;
    let failure: unknown;
    for (const transfer of await this.store.takeDue(new Date(this.now()).toISOString())) {
      try {
        await this.vault.completeServerTransfer(transfer.requestedBy, transfer.projectId, transfer.toUserId);
        completed += 1;
      } catch (error) {
        if (error instanceof DomainError && error.code !== 'VERSION_CONFLICT') {
          await this.cancelled(transfer.requestedBy, transfer);
        } else {
          // Not a refusal (the database failed, say): keep the request for the next run.
          await this.store.create(transfer);
          failure = error;
        }
      }
    }
    if (failure) throw failure;
    return completed;
  }

  private cancelled(actorId: Id, { projectId, toUserId }: ProjectTransfer): Promise<void> {
    return this.vault.recordAuditEvent({
      actorId, action: 'project.transfer_cancelled', targetId: projectId, meta: { toUserId },
    });
  }
}
