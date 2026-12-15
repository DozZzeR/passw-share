import { describe, expect, it } from 'vitest';
import { InMemoryVaultStore, KeyRing, VaultService, createVaultCrypto } from '../src/index.js';
import type { AuditAction, Id, TargetType, User, VaultChange, VaultLock } from '../src/index.js';

function latch() {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  return { pending, release };
}

class GatedStore extends InMemoryVaultStore {
  private gate?: { action: AuditAction; entered: ReturnType<typeof latch>; exit: ReturnType<typeof latch> };
  private observed?: ReturnType<typeof latch>;

  pauseAt(action: AuditAction) {
    const entered = latch();
    const exit = latch();
    this.gate = { action, entered, exit };
    return { entered: entered.pending, open: exit.release };
  }

  nextLockRequest(): Promise<void> {
    this.observed = latch();
    return this.observed.pending;
  }

  override async withLocks<T>(keys: readonly VaultLock[], operation: () => Promise<T>): Promise<T> {
    const observed = this.observed;
    this.observed = undefined;
    const queued = super.withLocks(keys, operation);
    observed?.release();
    return queued;
  }

  override async commit(change: VaultChange): Promise<void> {
    const gate = this.gate;
    if (gate && change.audit.some(({ action }) => action === gate.action)) {
      this.gate = undefined;
      gate.entered.release();
      await gate.exit.pending;
    }
    return super.commit(change);
  }
}

async function overlap<A, B>(
  store: GatedStore, action: AuditAction, first: () => Promise<A>, second: () => Promise<B>,
): Promise<[PromiseSettledResult<A>, PromiseSettledResult<B>]> {
  const gate = store.pauseAt(action);
  const firstCompleted = Promise.allSettled([first()]);
  try {
    await gate.entered;
    const requested = store.nextLockRequest();
    const secondCompleted = Promise.allSettled([second()]);
    await requested;
    gate.open();
    const [[left], [right]] = await Promise.all([firstCompleted, secondCompleted]);
    if (!left || !right) throw new Error('Missing operation result');
    return [left, right];
  } finally {
    gate.open();
  }
}

const keys = { 1: Buffer.alloc(32, 1), 2: Buffer.alloc(32, 2) };
const original = { password: 'original' };
const changed = { password: 'changed' };

function user(id: Id, systemRole: User['systemRole'] = 'user'): User {
  return { id, name: id, email: id + '@test.dev', passwordHash: 'hashed', status: 'active', systemRole };
}

function setup() {
  const store = new GatedStore({
    users: [user('owner'), user('admin', 'super_admin'), user('reader'), user('alpha-admin')],
    workspaces: [{ id: 'shared', kind: 'company', name: 'Shared' }],
    projects: ['alpha', 'beta'].map((id) => ({
      id, workspaceId: 'shared', name: id, createdBy: 'owner', isPersonal: false,
    })),
    categories: [{ id: 'api', projectId: 'alpha', name: 'API', slug: 'api' }],
    projectMembers: [
      { projectId: 'alpha', userId: 'owner', role: 'project_admin' },
      { projectId: 'beta', userId: 'owner', role: 'project_admin' },
      { projectId: 'alpha', userId: 'alpha-admin', role: 'project_admin' },
      { projectId: 'alpha', userId: 'reader', role: 'viewer' },
      { projectId: 'beta', userId: 'reader', role: 'viewer' },
    ],
  });
  const old = new VaultService(store, createVaultCrypto(new KeyRing({ 1: keys[1] }, 1)));
  const next = new VaultService(store, createVaultCrypto(new KeyRing(keys, 2)));
  const create = (projectId = 'alpha', categoryId?: Id) => old.createSecret('owner', {
    projectId, categoryId, title: 'Secret', payload: original,
  });
  return { store, old, next, create };
}

describe('concurrent vault operations', () => {
  it('commits exactly one of many same-version updates and records the winning content', async () => {
    const { store, old, next, create } = setup();
    const secret = await create();
    const attempts = await Promise.allSettled(Array.from({ length: 24 }, (_, index) => {
      const title = 'write-' + index;
      return (index % 2 ? old : next).updateSecret('owner', secret.id, {
        expectedVersion: 1, title, payload: { password: title },
      });
    }));
    const winners = attempts.filter((attempt) => attempt.status === 'fulfilled');
    expect(winners).toHaveLength(1);
    expect(attempts.filter((attempt) => attempt.status === 'rejected')).toHaveLength(23);
    for (const attempt of attempts) {
      if (attempt.status === 'rejected') expect(attempt.reason).toMatchObject({ code: 'VERSION_CONFLICT' });
    }
    const [winner] = winners;
    expect(await next.revealSecret('owner', secret.id)).toEqual({ password: winner?.value.title });
    expect(store.readAudit().filter(({ action }) => action === 'secret.updated')).toHaveLength(1);
  });

  it('moves in opposing project directions under load without deadlock or lost writes', async () => {
    const { store, old, next, create } = setup();
    const left = await Promise.all(Array.from({ length: 12 }, () => create('alpha')));
    const right = await Promise.all(Array.from({ length: 12 }, () => create('beta')));
    const results = await Promise.all([
      ...left.map(({ id }) => old.moveSecret('owner', id, { expectedVersion: 1, projectId: 'beta' })),
      ...right.map(({ id }) => next.moveSecret('owner', id, { expectedVersion: 1, projectId: 'alpha' })),
    ]);
    expect(results.slice(0, 12).every((moved) => moved.projectId === 'beta' && moved.version === 2)).toBe(true);
    expect(results.slice(12).every((moved) => moved.projectId === 'alpha' && moved.version === 2)).toBe(true);
    expect(await Promise.all(results.map(({ id }) => next.revealSecret('owner', id))))
      .toEqual(Array.from({ length: 24 }, () => original));
    expect(store.readAudit().filter(({ action }) => action === 'secret.moved')).toHaveLength(24);
  });

  it.each([true, false])('rechecks a grant request that overlaps a move (move first = %s)', async (moveFirst) => {
    const { store, old, next, create } = setup();
    const secret = await create();
    const move = () => old.moveSecret('owner', secret.id, { expectedVersion: 1, projectId: 'beta' });
    const grant = () => next.grantAccess('alpha-admin', {
      targetType: 'secret', targetId: secret.id, principalType: 'user', principalId: 'reader', level: 'read',
    });

    if (moveFirst) {
      const [moved, granted] = await overlap(store, 'secret.moved', move, grant);
      expect(moved.status).toBe('fulfilled');
      expect(granted).toMatchObject({ status: 'rejected', reason: { code: 'FORBIDDEN' } });
      expect(store.readAudit().map(({ action }) => action)).toEqual(['secret.created', 'secret.moved']);
    } else {
      const [granted, moved] = await overlap(store, 'grant.created', grant, move);
      expect(granted.status).toBe('fulfilled');
      expect(moved.status).toBe('fulfilled');
      expect(store.readAudit().map(({ action }) => action)).toEqual([
        'secret.created', 'grant.created', 'grant.revoked', 'secret.moved',
      ]);
    }
    await expect(next.revealSecret('reader', secret.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('checks destination authority when a queued revoke follows a move with preservation', async () => {
    const { store, old, next, create } = setup();
    const secret = await create();
    const grant = await old.grantAccess('alpha-admin', {
      targetType: 'secret', targetId: secret.id, principalType: 'user', principalId: 'reader', level: 'read',
    });
    const [moved, revoked] = await overlap(store, 'secret.moved',
      () => old.moveSecret('owner', secret.id, {
        expectedVersion: 1, projectId: 'beta', preserveSecretGrants: true,
      }),
      () => next.revokeAccess('alpha-admin', grant.id));
    expect(moved.status).toBe('fulfilled');
    expect(revoked).toMatchObject({ status: 'rejected', reason: { code: 'FORBIDDEN' } });
    expect(await next.revealSecret('reader', secret.id)).toEqual(original);
    expect(store.readAudit().map(({ action }) => action)).toEqual([
      'secret.created', 'grant.created', 'secret.moved', 'secret.revealed',
    ]);
  });

  const revokeCases = (['project', 'category', 'secret'] as const).flatMap((scope) =>
    [true, false].map((revokeFirst) => [scope, revokeFirst] as const));

  it.each(revokeCases)('linearizes %s revocation and reveal (revoke first = %s)', async (
    targetType: TargetType, revokeFirst: boolean,
  ) => {
    const { store, old, next, create } = setup();
    const secret = await create('alpha', 'api');
    const targetId = { project: 'alpha', category: 'api', secret: secret.id }[targetType];
    const grant = await old.grantAccess('owner', {
      targetType, targetId, principalType: 'user', principalId: 'reader', level: 'read',
    });
    const revoke = () => next.revokeAccess('owner', grant.id);
    const reveal = () => old.revealSecret('reader', secret.id);
    if (revokeFirst) {
      const [revoked, revealed] = await overlap(store, 'grant.revoked', revoke, reveal);
      expect(revoked).toEqual({ status: 'fulfilled', value: true });
      expect(revealed).toMatchObject({ status: 'rejected', reason: { code: 'FORBIDDEN' } });
      expect(store.readAudit().map(({ action }) => action).slice(-1)).toEqual(['grant.revoked']);
    } else {
      const [revealed, revoked] = await overlap(store, 'secret.revealed', reveal, revoke);
      expect(revealed).toEqual({ status: 'fulfilled', value: original });
      expect(revoked).toEqual({ status: 'fulfilled', value: true });
      expect(store.readAudit().map(({ action }) => action).slice(-2)).toEqual(['secret.revealed', 'grant.revoked']);
    }
    await expect(reveal()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('does not release plaintext when the reveal audit append fails', async () => {
    const { old, store, create } = setup();
    const secret = await create();
    const spy = store.commit.bind(store);
    store.commit = async (change) => {
      if (change.audit.some(({ action }) => action === 'secret.revealed')) throw new Error('private error text');
      return spy(change);
    };
    await expect(old.revealSecret('owner', secret.id)).rejects.toMatchObject({
      code: 'STORAGE_FAILURE', message: 'STORAGE_FAILURE',
    });
    expect(store.readAudit().map(({ action }) => action)).toEqual(['secret.created']);
  });

  it('still reveals after a concurrent revocation if another live grant independently allows it', async () => {
    const { store, old, next, create } = setup();
    const secret = await create('alpha', 'api');
    const direct = await old.grantAccess('owner', {
      targetType: 'secret', targetId: secret.id, principalType: 'user', principalId: 'reader', level: 'write',
    });
    await old.grantAccess('owner', {
      targetType: 'category', targetId: 'api', principalType: 'user', principalId: 'reader', level: 'read',
    });
    const [revoked, revealed] = await overlap(store, 'grant.revoked',
      () => next.revokeAccess('owner', direct.id), () => old.revealSecret('reader', secret.id));
    expect(revoked).toEqual({ status: 'fulfilled', value: true });
    expect(revealed).toEqual({ status: 'fulfilled', value: original });
    expect(store.readAudit().map(({ action }) => action).slice(-2)).toEqual(['grant.revoked', 'secret.revealed']);
  });
});

describe('concurrent key rotation', () => {
  it('rewraps once per secret across parallel calls and reports references before retirement', async () => {
    const { store, next, create } = setup();
    const items = await Promise.all(Array.from({ length: 10 }, () => create()));
    const reports = await Promise.all(Array.from({ length: 5 }, () => next.rotateAllDeks('admin')));
    expect(reports.flatMap(({ rotated }) => rotated).sort()).toEqual(items.map(({ id }) => id).sort());
    expect(reports.flatMap(({ failures }) => failures)).toEqual([]);
    expect(reports.map(({ referencedKekVersions }) => referencedKekVersions)).toEqual([[2], [2], [2], [2], [2]]);
    expect(store.readAudit().filter(({ action }) => action === 'secret.dek_rotated')).toHaveLength(10);
    const retired = new VaultService(store, createVaultCrypto(new KeyRing({ 2: keys[2] }, 2)));
    const snapshot = await store.read();
    for (const item of items) {
      expect(snapshot.secrets.get(item.id)).toMatchObject({
        version: 1, envelopeRevision: 2, envelope: { kekVersion: 2 },
      });
      expect(await retired.revealSecret('owner', item.id)).toEqual(original);
    }
  });

  it('leaves envelopes untouched on per-secret failures and resumes with a historical key', async () => {
    const { store, next, create } = setup();
    const secret = await create();
    const missing = new VaultService(store, createVaultCrypto(new KeyRing({ 2: keys[2] }, 2)));
    await expect(next.rotateAllDeks('reader')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await missing.rotateAllDeks('admin')).toEqual({
      rotated: [], skipped: [], failures: [{ secretId: secret.id, code: 'KEK_UNAVAILABLE' }],
      referencedKekVersions: [1],
    });
    expect(store.readAudit().map(({ action }) => action)).toEqual(['secret.created']);
    expect(await next.rotateAllDeks('admin')).toEqual({
      rotated: [secret.id], skipped: [], failures: [], referencedKekVersions: [2],
    });
  });

  const rotationCases = (['update', 'move', 'delete'] as const).flatMap((operation) =>
    [true, false].map((rotateFirst) => [operation, rotateFirst] as const));

  it.each(rotationCases)('linearizes rotation with %s (rotation first = %s)', async (operation, rotateFirst) => {
    const { store, old, next, create } = setup();
    const secret = await create();
    const rotate = () => next.rotateAllDeks('admin');
    const mutations = {
      update: {
        action: 'secret.updated',
        perform: () => next.updateSecret('owner', secret.id, { expectedVersion: 1, title: 'New', payload: changed }),
      },
      move: {
        action: 'secret.moved',
        perform: () => old.moveSecret('owner', secret.id, { expectedVersion: 1, projectId: 'beta' }),
      },
      delete: { action: 'secret.deleted', perform: () => old.deleteSecret('owner', secret.id, 1) },
    } as const;
    const { action, perform } = mutations[operation];
    const mutate = async () => { await perform(); };

    const [rotation, mutation] = rotateFirst
      ? await overlap(store, 'secret.dek_rotated', rotate, mutate)
      : await overlap(store, action, mutate, rotate).then(([mutated, rotated]) => [rotated, mutated] as const);
    expect(rotation.status).toBe('fulfilled');
    expect(mutation.status).toBe('fulfilled');
    const actuallyRotated = rotateFirst || operation === 'move';
    expect(rotation).toMatchObject({
      status: 'fulfilled', value: {
        rotated: actuallyRotated ? [secret.id] : [], skipped: actuallyRotated ? [] : [secret.id], failures: [],
      },
    });
    const expected = rotateFirst ? ['secret.dek_rotated', action]
      : actuallyRotated ? [action, 'secret.dek_rotated'] : [action];
    expect(store.readAudit().map((event) => event.action)).toEqual(['secret.created', ...expected]);

    const stored = (await store.read()).secrets.get(secret.id);
    if (operation === 'delete') {
      expect(stored).toBeUndefined();
    } else {
      expect(stored).toMatchObject({
        projectId: operation === 'move' ? 'beta' : 'alpha', version: 2, envelope: { kekVersion: 2 },
      });
      expect(await next.revealSecret('owner', secret.id)).toEqual(operation === 'update' ? changed : original);
    }
  });
});
