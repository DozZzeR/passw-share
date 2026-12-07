import type {
  AccessGrant, AuditEvent, Category, EncryptedEnvelope, Group, Id, Project, ProjectMember, Secret, SecretDirectory, SecretPayload,
  User, VaultSnapshot, Workspace,
} from './types.js';

export type VaultLock =
  | `project:${Id}`
  | `secret:${Id}`
  | `workspace:${Id}`
  | `email:${string}`
  | `group:${Id}`
  | 'system:bootstrap';

export interface VaultCrypto {
  generateId(): Id;
  encryptSecret(id: Id, payload: SecretPayload): EncryptedEnvelope;
  decryptSecret(id: Id, envelope: EncryptedEnvelope): SecretPayload;
  rewrapDek(id: Id, envelope: EncryptedEnvelope): EncryptedEnvelope;
}

export interface SecretChange {
  id: Id;
  expected: Pick<Secret, 'version' | 'envelopeRevision'> | null;
  value: Secret | null;
}

export interface ProjectMemberKey {
  projectId: Id;
  userId: Id;
}

export interface VaultChange {
  users?: readonly User[];
  workspaces?: readonly Workspace[];
  projects?: readonly Project[];
  categories?: readonly Category[];
  groups?: readonly Group[];
  projectMembers?: readonly ProjectMember[];
  removedProjectMembers?: readonly ProjectMemberKey[];
  secret?: SecretChange;
  grants?: readonly AccessGrant[];
  audit: readonly AuditEvent[];
}

export interface VaultStore {
  /** Returns a consistent snapshot detached from persisted records. */
  read(): Promise<VaultSnapshot>;
  /** Optional targeted lookups avoiding full-vault reads on authentication hot paths. */
  readSecretDirectory?(actorId: Id, projectId?: Id, domain?: string): Promise<SecretDirectory>;
  secretIds?(): AsyncIterable<Id>;
  findSecret?(id: Id): Promise<Secret | undefined>;
  referencedKekVersions?(): Promise<number[]>;
  findUserById?(id: Id): Promise<User | undefined>;
  findUserByEmail?(email: string): Promise<User | undefined>;
  /** Acquires all keys in canonical order. Callers must not nest acquisitions. */
  withLocks<T>(keys: readonly VaultLock[], operation: () => Promise<T>): Promise<T>;
  /**
   * Checks the expected revisions and atomically applies the change and audit append.
   * Callers hold the affected locks from authorization through commit. Failed commits
   * publish neither record changes nor audit events.
   */
  commit(change: VaultChange): Promise<void>;
}
