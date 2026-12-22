import type {
  AccessGrant, AuditEvent, Category, EncryptedEnvelope, GrantTarget, Group, Id, Project, ProjectMember, Secret,
  SecretDirectory, SecretPayload, User, VaultSnapshot, Workspace,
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
  /**
   * Projects to destroy, with everything inside: secrets, categories, members and every grant
   * on the project, its categories or its secrets. Applied after the upserts above.
   */
  removedProjects?: readonly Id[];
  /** Workspaces to delete once their projects are gone (a deleted user's personal workspace). */
  removedWorkspaces?: readonly Id[];
  secret?: SecretChange;
  secrets?: readonly SecretChange[];
  grants?: readonly AccessGrant[];
  /** New password hashes. `users` never changes a stored hash: snapshots do not carry them. */
  passwordChanges?: readonly { userId: Id; passwordHash: string }[];
  audit: readonly AuditEvent[];
}

/**
 * Narrows a snapshot to what one operation needs. Users and groups are always complete (they are
 * small and every access decision may consult them). Everything else is limited to `projects`:
 * their workspaces, categories, members and the project/category grants on them, plus the chosen
 * `secrets` inside them and the secret grants on exactly those secrets.
 */
export interface SnapshotScope {
  projects: readonly Id[] | 'all';
  /** Absent: no secrets. `ids`: just these. `domain`: those matching it. `{}`: every secret in scope. */
  secrets?: { ids: readonly Id[] } | { domain?: string };
  /**
   * Whether secret envelopes must be real. Listing paths pass false and may receive empty
   * placeholder buffers; only decrypt / re-encrypt paths ask for them.
   */
  envelopes?: boolean;
}

export interface VaultStore {
  /**
   * Returns a consistent snapshot detached from persisted records; with a scope, only that slice.
   * Users in a snapshot may carry an empty `passwordHash`: hashes are read only by
   * findUserById/findUserByEmail, and committing a user never changes a stored hash.
   */
  read(scope?: SnapshotScope): Promise<VaultSnapshot>;
  /** Optional: the project a grant target currently lives in, without reading a snapshot. */
  locateTarget?(target: GrantTarget): Promise<Id | undefined>;
  /** Optional: one grant by id, without reading a snapshot. */
  findGrant?(id: Id): Promise<AccessGrant | undefined>;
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
