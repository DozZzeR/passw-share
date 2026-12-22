import { deserialize, serialize } from 'node:v8';
import { makeAuditEvent } from './audit.js';
import { DomainError } from './types.js';
import type { AuditEvent, Id, User, VaultSnapshot } from './types.js';
import type { SnapshotScope, VaultChange, VaultLock, VaultStore } from './ports.js';
import { narrowSnapshot } from './snapshot-scope.js';

function copy<T>(value: T): T {
  // V8 serialization preserves Buffer and Map types while copying their contents.
  return deserialize(serialize(value)) as T;
}

function mapRecords<T extends { id: Id }>(records: readonly T[] = []): Map<Id, T> {
  return new Map(copy(records).map((record) => [record.id, record]));
}

export type VaultSeed = {
  [Key in keyof VaultSnapshot]?: VaultSnapshot[Key] extends ReadonlyMap<Id, infer Record>
    ? readonly Record[]
    : VaultSnapshot[Key];
};

function writeRecords<T extends { id: Id }>(stored: ReadonlyMap<Id, T>, incoming?: readonly T[]) {
  if (!incoming?.length) return stored;
  const records = new Map(stored);
  for (const item of copy(incoming)) records.set(item.id, item);
  return records;
}

type Mutable<T> = { -readonly [Key in keyof T]: T[Key] };

/** Drops projects with their secrets, categories, members and every grant on any of them. */
function removeProjects(state: Mutable<VaultSnapshot>, removed: ReadonlySet<Id>): void {
  const categories = new Set([...state.categories.values()]
    .filter((category) => removed.has(category.projectId)).map((category) => category.id));
  const secrets = new Set([...state.secrets.values()]
    .filter((secret) => removed.has(secret.projectId)).map((secret) => secret.id));
  const targets = new Set([...removed, ...categories, ...secrets]);
  state.grants = new Map([...state.grants].filter(([, grant]) => !targets.has(grant.targetId)));
  state.secrets = new Map([...state.secrets].filter(([id]) => !secrets.has(id)));
  state.categories = new Map([...state.categories].filter(([id]) => !categories.has(id)));
  state.projectMembers = state.projectMembers.filter((member) => !removed.has(member.projectId));
  state.projects = new Map([...state.projects].filter(([id]) => !removed.has(id)));
}

export class InMemoryVaultStore implements VaultStore {
  readonly #tails = new Map<VaultLock, Promise<void>>();
  #state: VaultSnapshot;
  #audit: AuditEvent[] = [];

  constructor(seed: VaultSeed = {}) {
    this.#state = {
      users: mapRecords(seed.users),
      workspaces: mapRecords(seed.workspaces),
      projects: mapRecords(seed.projects),
      categories: mapRecords(seed.categories),
      secrets: mapRecords(seed.secrets),
      groups: mapRecords(seed.groups),
      projectMembers: copy(seed.projectMembers ?? []),
      grants: mapRecords(seed.grants),
    };
  }

  async read(scope?: SnapshotScope): Promise<VaultSnapshot> {
    return copy(scope ? narrowSnapshot(this.#state, scope) : this.#state);
  }

  async findUserById(id: Id): Promise<User | undefined> {
    const user = this.#state.users.get(id);
    return user ? copy(user) : undefined;
  }

  async findUserByEmail(email: string): Promise<User | undefined> {
    const wanted = email.trim().toLowerCase();
    for (const user of this.#state.users.values()) {
      if (user.email.trim().toLowerCase() === wanted) return copy(user);
    }
    return undefined;
  }

  readAudit(): readonly AuditEvent[] {
    return copy(this.#audit);
  }

  async withLocks<T>(keys: readonly VaultLock[], operation: () => Promise<T>): Promise<T> {
    const releases: (() => void)[] = [];
    try {
      for (const key of [...new Set(keys)].sort()) {
        const previous = this.#tails.get(key);
        let release!: () => void;
        const tail = new Promise<void>((resolve) => { release = resolve; });
        this.#tails.set(key, tail);
        releases.push(() => {
          if (this.#tails.get(key) === tail) this.#tails.delete(key);
          release();
        });
        await previous;
      }
      return await operation();
    } finally {
      for (const release of releases.reverse()) release();
    }
  }

  async commit(change: VaultChange): Promise<void> {
    const state = this.#state;
    const updates = change.secrets ?? (change.secret ? [change.secret] : []);
    const updated = updates.length ? new Map(state.secrets) : undefined;
    const secrets = updated ?? state.secrets;
    if (updated) for (const { id, expected, value } of updates) {
      const current = secrets.get(id);
      if (expected === null ? current !== undefined :
        !current || current.version !== expected.version ||
          current.envelopeRevision !== expected.envelopeRevision) {
        throw new DomainError('VERSION_CONFLICT');
      }

      if (value) {
        if (value.id !== id) throw new DomainError('INVALID_INPUT');
        updated.set(id, copy(value));
      } else {
        updated.delete(id);
      }

    }

    const audit = change.audit.map(makeAuditEvent);
    let projectMembers = state.projectMembers;
    if (change.removedProjectMembers?.length) {
      const removed = new Set(change.removedProjectMembers.map((key) => `${key.projectId}\0${key.userId}`));
      projectMembers = projectMembers.filter((member) => !removed.has(`${member.projectId}\0${member.userId}`));
    }
    if (change.projectMembers?.length) {
      const incoming = copy(change.projectMembers);
      const replaced = new Set(incoming.map((member) => `${member.projectId}\0${member.userId}`));
      projectMembers = [
        ...projectMembers.filter((member) => !replaced.has(`${member.projectId}\0${member.userId}`)),
        ...incoming,
      ];
    }

    const next: Mutable<VaultSnapshot> = {
      ...state,
      // Committing a user never changes its stored password hash (snapshots may carry none).
      users: writeRecords(state.users, change.users?.map((user) => ({
        ...user, passwordHash: change.passwordChanges?.find((c) => c.userId === user.id)?.passwordHash
          ?? state.users.get(user.id)?.passwordHash ?? user.passwordHash,
      }))),
      workspaces: writeRecords(state.workspaces, change.workspaces),
      projects: writeRecords(state.projects, change.projects),
      categories: writeRecords(state.categories, change.categories),
      groups: writeRecords(state.groups, change.groups),
      grants: writeRecords(state.grants, change.grants),
      projectMembers,
      secrets,
    };

    if (change.removedProjects?.length) removeProjects(next, new Set(change.removedProjects));
    if (change.removedWorkspaces?.length) {
      const workspaces = new Map(next.workspaces);
      for (const id of change.removedWorkspaces) workspaces.delete(id);
      next.workspaces = workspaces;
    }

    // No await occurs between checking revisions and publishing both results.
    const journal = [...this.#audit, ...audit];
    this.#state = next;
    this.#audit = journal;
  }
}
