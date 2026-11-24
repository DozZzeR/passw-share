import { DomainError } from '@passw-share/core';
import type { AuditEvent, Id, VaultService } from '@passw-share/core';

/** Read side of the append-only audit journal (implemented by InMemoryVaultStore). */
export interface AuditReader {
  readAudit(): readonly AuditEvent[];
}

export class AuditService {
  constructor(private readonly vault: VaultService, private readonly reader: AuditReader) {}

  async list(actorId: Id, limit = 500): Promise<readonly AuditEvent[]> {
    const actor = await this.vault.getUser(actorId);
    if (actor?.status !== 'active' || (actor.systemRole !== 'admin' && actor.systemRole !== 'super_admin')) {
      throw new DomainError('FORBIDDEN');
    }
    return this.reader.readAudit().slice(-limit);
  }
}
