import { describe, expect, it, vi } from 'vitest';
import {
  InMemoryVaultStore, KeyRing, VaultService, createVaultCrypto, evaluateCategoryAccess,
  evaluateProjectAccess, evaluateSecretAccess, makeAuditEvent,
} from '../src/index.js';
import type {
  AccessGrant, AuditEvent, GrantRequest, Id, Secret, SecretPayload, User, VaultChange,
} from '../src/index.js';

const marker = 'do-not-disclose!-a4';
const payload: SecretPayload = { password: marker, fields: { token: marker }, notes: marker };
/** An explicit reveal also returns the login page URL (read-level data, never in summaries). */
const revealedWithUrl = { ...payload, url: marker };
const crypto = createVaultCrypto(new KeyRing({ 1: Buffer.alloc(32, 1) }, 1));
const forbidden = { code: 'FORBIDDEN' };
const conflict = { code: 'VERSION_CONFLICT' };

function user(id: Id, systemRole: User['systemRole'] = 'user', status: User['status'] = 'active'): User {
  return { id, name: id, email: id + '@example.test', passwordHash: marker, systemRole, status, canCreateProjects: true };
}

function grantSeed(id: Id, request: GrantRequest, grantedBy = 'owner'): AccessGrant {
  return { ...request, id, grantedBy, createdAt: '2026-01-01T00:00:00.000Z' };
}

function world() {
  const users = [
    user('owner'), user('reader'), user('writer'), user('delegate'),
    user('root', 'super_admin'), user('disabled', 'super_admin', 'disabled'),
  ];
  return {
    users,
    workspaces: [
      { id: 'personal', kind: 'personal', name: 'Personal', ownerUserId: 'owner' },
      { id: 'shared', kind: 'company', name: 'Shared' },
    ] as const,
    projects: [
      { id: 'private', workspaceId: 'personal', name: 'Private', createdBy: 'owner', isPersonal: true },
      ...['alpha', 'beta'].map((id) => ({
        id, workspaceId: 'shared', name: id, createdBy: 'owner', isPersonal: false,
      })),
    ],
    categories: [
      { id: 'old', projectId: 'alpha', name: 'Old', slug: 'old' },
      { id: 'next', projectId: 'alpha', name: 'Next', slug: 'next' },
      { id: 'destination', projectId: 'beta', name: 'Destination', slug: 'destination' },
    ],
    groups: [{ id: 'staff', name: 'Staff', memberUserIds: ['reader', 'disabled'] }],
    projectMembers: [
      { userId: 'owner', projectId: 'alpha', role: 'project_admin' },
      { userId: 'owner', projectId: 'beta', role: 'project_admin' },
      { userId: 'reader', projectId: 'alpha', role: 'dev' },
      { userId: 'reader', projectId: 'beta', role: 'qa' },
      { userId: 'delegate', projectId: 'private', role: 'project_admin' },
    ] as const,
  };
}

function setup(store = new InMemoryVaultStore(world())) {
  const decryptSecret = vi.fn(crypto.decryptSecret);
  const vault = new VaultService(store, { ...crypto, decryptSecret });
  const create = (projectId = 'alpha', categoryId?: Id) => vault.createSecret('owner', {
    projectId, categoryId, payload, title: 'Example', url: marker, username: marker, domain: 'example.test',
  });
  const shareSecret = (
    targetId: Id, principalId: Id, level: GrantRequest['level'] = 'read', actor = 'owner',
  ) => vault.grantAccess(actor, { targetType: 'secret', targetId, principalType: 'user', principalId, level });
  return { store, vault, create, shareSecret, decryptSecret };
}

describe('vault access and lifecycle', () => {
  it('checks the current project before decrypting for an agent key, including concurrent moves', async () => {
    const { vault, create, shareSecret, decryptSecret } = setup();
    const secret = await create('alpha');
    await shareSecret(secret.id, 'reader');
    const [moved, ...reveals] = await Promise.all([
      vault.moveSecret('owner', secret.id, { expectedVersion: secret.version, projectId: 'private', preserveSecretGrants: true }),
      ...Array.from({ length: 4 }, () => vault.revealSecret('reader', secret.id, { keyId: 'test-agent-key' }).then(
        (res) => ({ ok: true as const, res }),
        (err: unknown) => ({ ok: false as const, err }),
      )),
    ]);
    expect(moved.projectId).toBe('private');
    for (const outcome of reveals) {
      if (outcome.ok) expect(outcome.res).toEqual(payload);
      else expect(outcome.err).toMatchObject(forbidden);
    }
    decryptSecret.mockClear();
    expect(await vault.listSecrets('reader', undefined, undefined, true)).toEqual([]);
    await expect(vault.revealSecret('reader', secret.id, { keyId: 'test-agent-key' })).rejects.toMatchObject(forbidden);
    expect(decryptSecret).not.toHaveBeenCalled();
    expect(await vault.revealSecret('reader', secret.id)).toEqual(revealedWithUrl);
  });

  it('can preserve, replace and explicitly clear an existing URL without revealing it in summaries', async () => {
    const { store, vault, create } = setup();
    const secret = await create();
    let version = secret.version;
    for (const [options, expectedUrl] of [
      [{ preserveUrl: true }, marker],
      [{ url: 'https://new.example.test' }, 'https://new.example.test'],
      [{}, undefined],
    ] as const) {
      const updated = await vault.updateSecret('owner', secret.id, { ...options, expectedVersion: version, title: 'Updated', payload });
      expect(updated).not.toHaveProperty('url');
      expect((await store.read()).secrets.get(secret.id)?.url).toBe(expectedUrl);
      version = updated.version;
    }
    await expect(vault.updateSecret('owner', secret.id, {
      preserveUrl: true, url: 'https://conflict.example.test', expectedVersion: version, title: 'Bad', payload,
    })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('takes the domain from the login page URL and keeps a sent domain only when there is no URL', async () => {
    const { store, vault, create } = setup();
    const secret = await create();
    const domainOf = async () => (await store.read()).secrets.get(secret.id)?.domain;
    let version = secret.version;
    for (const [options, expected] of [
      [{ url: 'https://Lk.Example.test/login?next=1', domain: 'ignored.test' }, 'lk.example.test'],
      [{ preserveUrl: true, domain: 'ignored.test' }, 'lk.example.test'],
      [{ domain: 'legacy.example.test' }, 'legacy.example.test'],
      [{}, undefined],
    ] as const) {
      const updated = await vault.updateSecret('owner', secret.id, { ...options, expectedVersion: version, title: 'T', payload });
      expect(await domainOf()).toBe(expected);
      expect(updated.domain).toBe(expected);
      version = updated.version;
    }
    const created = await vault.createSecret('owner', {
      projectId: 'alpha', title: 'Bare', url: 'shop.example.test/signin', payload,
    });
    expect(created.domain).toBe('shop.example.test');
    expect(await vault.revealSecret('owner', created.id)).toEqual({ ...payload, url: 'shop.example.test/signin' });
  });

  it('audits user status transitions and writes no audit event when unauthorized', async () => {
    const { store, vault } = setup();
    const before = store.readAudit().length;
    await expect(vault.setUserStatus('owner', 'reader', 'disabled')).rejects.toMatchObject(forbidden);
    expect(store.readAudit()).toHaveLength(before);

    await vault.setUserStatus('root', 'reader', 'disabled');
    await vault.setUserStatus('root', 'reader', 'active');
    const statusEvents = store.readAudit().filter((e) => e.action === 'user.status_changed');
    expect(statusEvents).toEqual([
      expect.objectContaining({ actorId: 'root', targetId: 'reader', meta: expect.objectContaining({ previous: 'active', current: 'disabled' }) }),
      expect.objectContaining({ actorId: 'root', targetId: 'reader', meta: expect.objectContaining({ previous: 'disabled', current: 'active' }) }),
    ]);
  });

  it('registers one personal workspace and project per normalized email, atomically', async () => {
    const { store, vault } = setup();
    const registrations = await Promise.allSettled([' Alice@Example.test ', 'alice@example.test']
      .map((email) => vault.registerUser({ name: 'Alice', email, passwordHash: marker })));
    const successful = registrations.filter((item) => item.status === 'fulfilled');
    expect(successful).toHaveLength(1);
    expect(registrations.find((item) => item.status === 'rejected')).toMatchObject({
      reason: { code: 'DUPLICATE_EMAIL' },
    });
    const [registration] = successful;
    if (!registration) throw new Error('Missing registration');
    const { userId, projectId, workspaceId } = registration.value;
    const snapshot = await store.read();
    expect(snapshot.users.get(userId)).toMatchObject({ email: 'alice@example.test', systemRole: 'user' });
    expect(snapshot.workspaces.get(workspaceId)).toMatchObject({ kind: 'personal', ownerUserId: userId });
    expect(snapshot.projects.get(projectId)).toMatchObject({ workspaceId, isPersonal: true });
    expect(evaluateProjectAccess(snapshot, userId, projectId)).toBe('share');
    expect(snapshot.users.get(userId)?.canCreateProjects).toBe(false);
    await expect(vault.createProject(userId, { name: 'No right yet' })).rejects.toMatchObject(forbidden);
    await vault.setUserPermissions('root', userId, { canCreateProjects: true });
    const shared = await vault.createProject(userId, { name: 'New' });
    expect(evaluateProjectAccess(await store.read(), userId, shared.id)).toBe('share');
    await expect(vault.createProject('disabled', { name: 'Denied' })).rejects.toMatchObject(forbidden);
    await expect(vault.createProject(userId, { name: 'Denied', workspaceId: 'personal' }))
      .rejects.toMatchObject(forbidden);
    expect(store.readAudit().map(({ action }) => action))
      .toEqual(['user.registered', 'user.permissions_changed', 'project.created']);
    expect(JSON.stringify(store.readAudit())).not.toContain(marker);
  });

  it('isolates personal secrets and filters listing per secret, even for a super admin', async () => {
    const seed = world();
    const initial = setup();
    const shared = await initial.create('private');
    const undisclosed = await initial.create('private');
    const persisted = [...(await initial.store.read()).secrets.values()];
    const grants = [
      grantSeed('legacy-project', {
        targetType: 'project', targetId: 'private', principalType: 'user', principalId: 'root', level: 'share',
      }),
      grantSeed('legacy-group', {
        targetType: 'secret', targetId: undisclosed.id, principalType: 'group', principalId: 'staff', level: 'share',
      }),
      grantSeed('legacy-wrong-grantor', {
        targetType: 'secret', targetId: undisclosed.id, principalType: 'user', principalId: 'root', level: 'share',
      }, 'delegate'),
    ];
    const { store, vault, shareSecret, decryptSecret } = setup(
      new InMemoryVaultStore({ ...seed, secrets: persisted, grants }),
    );
    expect(await vault.listSecrets('root', 'private')).toEqual([]);
    expect(await vault.listSecrets('delegate', 'private')).toEqual([]);
    expect(await vault.listSecrets('reader', 'private')).toEqual([]);
    await expect(vault.revealSecret('root', shared.id)).rejects.toMatchObject(forbidden);
    expect(decryptSecret).not.toHaveBeenCalled();

    const direct = await shareSecret(shared.id, 'root', 'share');
    expect(evaluateProjectAccess(await store.read(), 'root', 'private')).toBe('none');
    expect(await vault.listSecrets('root', 'private')).toEqual([shared]);
    expect(await vault.revealSecret('root', shared.id)).toEqual(revealedWithUrl);
    await expect(shareSecret(shared.id, 'reader', 'see', 'root')).rejects.toMatchObject(forbidden);
    await expect(vault.revokeAccess('root', direct.id)).rejects.toMatchObject(forbidden);
    await expect(shareSecret(shared.id, 'disabled')).rejects.toMatchObject(forbidden);
    expect(await vault.revokeAccess('owner', direct.id)).toBe(true);
    await expect(vault.revealSecret('root', shared.id)).rejects.toMatchObject(forbidden);
    expect(decryptSecret).toHaveBeenCalledTimes(1);
    expect(await vault.listSecrets('owner', 'private')).toHaveLength(2);
  });

  it('unions all scopes and principals, falls back immediately, and enforces operation thresholds', async () => {
    const { store, vault, create, shareSecret } = setup();
    const secret = await create('alpha', 'old');
    const project = await vault.grantAccess('owner', {
      targetType: 'project', targetId: 'alpha', principalType: 'user', principalId: 'reader', level: 'see',
    });
    const category = await vault.grantAccess('owner', {
      targetType: 'category', targetId: 'old', principalType: 'group', principalId: 'staff', level: 'read',
    });
    const role = await vault.grantAccess('owner', {
      targetType: 'secret', targetId: secret.id, principalType: 'project_role', principalId: 'alpha:dev', level: 'write',
    });
    const access = async () => evaluateSecretAccess(await store.read(), 'reader', secret.id);
    expect(await access()).toBe('write');
    expect(evaluateCategoryAccess(await store.read(), 'reader', 'old')).toBe('read');
    expect(evaluateProjectAccess(await store.read(), 'reader', 'alpha')).toBe('see');
    expect(await vault.listSecrets('disabled')).toEqual([]);
    // Server admins manage projects; a super_admin who is not a member reads nothing.
    expect(evaluateProjectAccess(await store.read(), 'root', 'beta')).toBe('none');
    await expect(shareSecret(secret.id, 'writer', 'share', 'reader')).rejects.toMatchObject(forbidden);
    await expect(vault.revokeAccess('reader', role.id)).rejects.toMatchObject(forbidden);
    const updated = await vault.updateSecret('reader', secret.id, { expectedVersion: 1, title: 'Updated', payload });
    expect(updated.version).toBe(2);
    await expect(vault.deleteSecret('reader', secret.id, 1)).rejects.toMatchObject(conflict);
    expect(await vault.revokeAccess('owner', role.id)).toBe(true);
    expect(await access()).toBe('read');
    expect(await vault.revealSecret('reader', secret.id)).toEqual(payload);
    await expect(vault.deleteSecret('reader', secret.id, 2)).rejects.toMatchObject(forbidden);
    await vault.revokeAccess('owner', category.id);
    expect(await access()).toBe('see');
    expect(await vault.listSecrets('reader', 'alpha')).toEqual([updated]);
    await expect(vault.revealSecret('reader', secret.id)).rejects.toMatchObject(forbidden);
    await vault.revokeAccess('owner', project.id);
    expect(await access()).toBe('none');
  });

  it('rejects foreign categories and project roles when granting and evaluating legacy data', async () => {
    const { store, vault, create } = setup();
    const secret = await create('alpha', 'old');
    await expect(vault.grantAccess('owner', {
      targetType: 'category', targetId: 'destination', projectId: 'alpha',
      principalType: 'user', principalId: 'reader', level: 'share',
    })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(vault.grantAccess('owner', {
      targetType: 'secret', targetId: secret.id, principalType: 'project_role', principalId: 'beta:qa', level: 'share',
    })).rejects.toMatchObject(forbidden);

    const record = (await store.read()).secrets.get(secret.id);
    if (!record) throw new Error('Missing secret');
    const malformed = new InMemoryVaultStore({
      ...world(),
      secrets: [{ ...record, categoryId: 'destination' }, { ...record, id: 'orphan', categoryId: 'deleted' }],
      grants: [
        grantSeed('foreign-category', {
          targetType: 'category', targetId: 'destination', principalType: 'user', principalId: 'reader', level: 'share',
        }),
        grantSeed('deleted-category', {
          targetType: 'category', targetId: 'deleted', principalType: 'user', principalId: 'reader', level: 'share',
        }),
        grantSeed('foreign-role', {
          targetType: 'secret', targetId: secret.id, principalType: 'project_role', principalId: 'beta:qa', level: 'share',
        }),
      ],
    });
    expect(evaluateSecretAccess(await malformed.read(), 'reader', secret.id)).toBe('none');
    expect(evaluateSecretAccess(await malformed.read(), 'reader', 'orphan')).toBe('none');
  });

  it('requires source scope write for category changes and switches inherited access', async () => {
    const { store, vault, create, shareSecret } = setup();
    const secret = await create('alpha', 'old');
    const direct = await shareSecret(secret.id, 'writer', 'write');
    for (const [targetId, principalId, level] of [
      ['old', 'reader', 'read'], ['next', 'writer', 'write'], ['next', 'delegate', 'see'],
    ] as const) {
      await vault.grantAccess('owner', { targetType: 'category', targetId, principalType: 'user', principalId, level });
    }
    await expect(vault.moveSecret('writer', secret.id, {
      expectedVersion: 1, projectId: 'alpha', categoryId: 'next',
    })).rejects.toMatchObject(forbidden);
    await expect(vault.moveSecret('owner', secret.id, {
      expectedVersion: 1, projectId: 'alpha', categoryId: 'destination',
    })).rejects.toMatchObject(forbidden);
    const moved = await vault.moveSecret('owner', secret.id, {
      expectedVersion: 1, projectId: 'alpha', categoryId: 'next',
    });
    expect(moved).toMatchObject({ categoryId: 'next', version: 2 });
    expect(evaluateSecretAccess(await store.read(), 'reader', secret.id)).toBe('none');
    expect(evaluateSecretAccess(await store.read(), 'delegate', secret.id)).toBe('see');
    expect((await store.read()).grants.get(direct.id)?.revokedAt).toBeNull();
    expect(store.readAudit().at(-1)).toMatchObject({
      action: 'secret.moved', meta: {
        fromProjectId: 'alpha', toProjectId: 'alpha', fromCategoryId: 'old', toCategoryId: 'next', version: 2,
      },
    });
  });

  it('revokes on a cross-project move by default and rejects unauthorized preservation atomically', async () => {
    const { store, vault, create, shareSecret } = setup();
    const secret = await create('alpha');
    const direct = await shareSecret(secret.id, 'reader', 'share');
    await vault.grantAccess('owner', {
      targetType: 'project', targetId: 'alpha', principalType: 'user', principalId: 'writer', level: 'write',
    });
    await vault.grantAccess('owner', {
      targetType: 'project', targetId: 'beta', principalType: 'user', principalId: 'writer', level: 'write',
    });
    await shareSecret(secret.id, 'writer', 'write');
    const audit = store.readAudit();
    await expect(vault.moveSecret('writer', secret.id, {
      expectedVersion: 1, projectId: 'beta', preserveSecretGrants: true,
    })).rejects.toMatchObject(forbidden);
    expect(store.readAudit()).toEqual(audit);
    expect(await vault.revealSecret('reader', secret.id)).toEqual(revealedWithUrl);
    const moved = await vault.moveSecret('writer', secret.id, { expectedVersion: 1, projectId: 'beta' });
    expect(moved).toMatchObject({ projectId: 'beta', categoryId: undefined, version: 2 });
    await expect(vault.revealSecret('reader', secret.id)).rejects.toMatchObject(forbidden);
    expect((await store.read()).grants.get(direct.id)?.revokedAt).toEqual(expect.any(String));
    expect(store.readAudit().filter(({ action }) => action === 'grant.revoked')).toHaveLength(2);
    expect(await vault.revealSecret('writer', secret.id)).toEqual(revealedWithUrl);
  });

  it('blocks moving secrets out of a personal vault or without source container write', async () => {
    const { vault, create, shareSecret } = setup();
    const personalSecret = await create('private');
    const teamSecret = await create('alpha', 'old');
    await vault.grantAccess('owner', {
      targetType: 'project', targetId: 'beta', principalType: 'user', principalId: 'writer', level: 'write',
    });
    await shareSecret(personalSecret.id, 'writer', 'write');
    await shareSecret(teamSecret.id, 'writer', 'write');
    await expect(vault.moveSecret('writer', personalSecret.id, {
      expectedVersion: 1, projectId: 'beta',
    })).rejects.toMatchObject(forbidden);
    await expect(vault.moveSecret('writer', teamSecret.id, {
      expectedVersion: 1, projectId: 'beta',
    })).rejects.toMatchObject(forbidden);
  });

  it('copies a readable secret independently into a writable project without linking future updates', async () => {
    const { store, vault, create, shareSecret } = setup();
    const secret = await create('private');
    await vault.grantAccess('owner', {
      targetType: 'project', targetId: 'beta', principalType: 'user', principalId: 'writer', level: 'write',
    });
    await shareSecret(secret.id, 'writer', 'see');
    await expect(vault.copySecret('writer', secret.id, { projectId: 'beta' })).rejects.toMatchObject(forbidden);
    await shareSecret(secret.id, 'writer', 'read');
    const copied = await vault.copySecret('writer', secret.id, { projectId: 'beta' });
    expect(copied.id).not.toBe(secret.id);
    expect(copied).toMatchObject({ projectId: 'beta', title: secret.title, version: 1 });
    expect(await vault.revealSecret('writer', copied.id)).toEqual(revealedWithUrl);
    // Updating the original secret does NOT propagate to the independent copy.
    await vault.updateSecret('owner', secret.id, {
      expectedVersion: 1, title: secret.title, payload: { password: 'rotated-owner-password' },
    });
    expect(await vault.revealSecret('writer', copied.id)).toEqual(revealedWithUrl);
    expect(store.readAudit().some((e) => e.action === 'secret.revealed' && e.targetId === secret.id && e.actorId === 'writer')).toBe(true);
    expect(store.readAudit().some((e) => e.action === 'secret.created' && e.targetId === copied.id && e.actorId === 'writer')).toBe(true);
  });

  it('reports knownBy names and count only to the personal vault owner for active read+ grants', async () => {
    const { vault, create, shareSecret } = setup();
    const secret = await create('private');
    expect((await vault.listSecrets('owner', 'private'))[0]?.knownBy).toBeUndefined();
    await shareSecret(secret.id, 'reader', 'see');
    expect((await vault.listSecrets('owner', 'private'))[0]?.knownBy).toBeUndefined();
    const readGrant = await shareSecret(secret.id, 'reader', 'read');
    await shareSecret(secret.id, 'writer', 'write');
    const ownerView = (await vault.listSecrets('owner', 'private'))[0];
    expect(ownerView?.knownBy).toHaveLength(2);
    expect(ownerView?.knownBy?.map((u) => u.id).sort()).toEqual(['reader', 'writer']);
    // Recipients never see who else has access.
    const recipientView = (await vault.listSecrets('reader'))[0];
    expect(recipientView?.knownBy).toBeUndefined();
    await vault.revokeAccess('owner', readGrant.id);
    expect((await vault.listSecrets('owner', 'private'))[0]?.knownBy?.map((u) => u.id)).toEqual(['writer']);
    // A grantee with share on a personal secret cannot use revokeShares to revoke the owner's grants.
    await shareSecret(secret.id, 'writer', 'share');
    await expect(vault.updateSecret('writer', secret.id, {
      expectedVersion: 1, title: secret.title, revokeShares: true, payload,
    })).rejects.toMatchObject(forbidden);
    // Updating with revokeShares: true revokes remaining active shares atomically.
    await vault.updateSecret('owner', secret.id, {
      expectedVersion: 1, title: secret.title, revokeShares: true, payload: { password: 'rotated-private-password' },
    });
    expect((await vault.listSecrets('owner', 'private'))[0]?.knownBy).toBeUndefined();
    await expect(vault.revealSecret('writer', secret.id)).rejects.toMatchObject(forbidden);
  });

  it('keeps knownBy in the update result so a second edit still offers the revoke', async () => {
    const { vault, create, shareSecret } = setup();
    const secret = await create('private');
    await shareSecret(secret.id, 'reader', 'read');
    const first = await vault.updateSecret('owner', secret.id, {
      expectedVersion: 1, title: 'Notes only', payload, sharesSeen: ['reader'],
    });
    expect(first.knownBy?.map((u) => u.id)).toEqual(['reader']);
    const second = await vault.updateSecret('owner', secret.id, {
      expectedVersion: first.version, title: 'Notes only', revokeShares: true, sharesSeen: ['reader'],
      payload: { password: 'rotated-after-second-edit' },
    });
    expect(second.knownBy).toBeUndefined();
    await expect(vault.revealSecret('reader', secret.id)).rejects.toMatchObject(forbidden);
  });

  it('rejects an update whose shown access list is stale, in both directions', async () => {
    const { vault, create, shareSecret } = setup();
    const secret = await create('private');
    // Client A opened the form with nobody shown; client B shares meanwhile.
    await shareSecret(secret.id, 'reader', 'read');
    await expect(vault.updateSecret('owner', secret.id, {
      expectedVersion: 1, title: secret.title, sharesSeen: [], payload: { password: 'rotated' },
    })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    // Client A saw only 'reader' and chose to revoke; 'writer' was added meanwhile and must not be revoked blindly.
    await shareSecret(secret.id, 'writer', 'write');
    await expect(vault.updateSecret('owner', secret.id, {
      expectedVersion: 1, title: secret.title, revokeShares: true, sharesSeen: ['reader'], payload: { password: 'rotated' },
    })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(await vault.revealSecret('reader', secret.id)).toEqual(revealedWithUrl);
    // With the current list the same request goes through.
    await vault.updateSecret('owner', secret.id, {
      expectedVersion: 1, title: secret.title, revokeShares: true, sharesSeen: ['writer', 'reader'], payload: { password: 'rotated' },
    });
    await expect(vault.revealSecret('writer', secret.id)).rejects.toMatchObject(forbidden);
  });

  it('keeps existing personal vaults read/export-only when allowPersonalVaults is false', async () => {
    const store = new InMemoryVaultStore(world());

    const openVault = new VaultService(store, crypto);
    const existing = await openVault.createSecret('owner', { projectId: 'private', title: 'Old', payload });
    const restricted = new VaultService(store, crypto, { allowPersonalVaults: false });
    // Existing personal secrets stay readable, exportable/copyable out, and deletable.
    expect(await restricted.revealSecret('owner', existing.id)).toEqual(payload);
    const migrated = await restricted.copySecret('owner', existing.id, { projectId: 'alpha' });
    expect(migrated.projectId).toBe('alpha');
    // Writes into the personal vault are blocked.
    await expect(restricted.createSecret('owner', { projectId: 'private', title: 'New', payload })).rejects.toMatchObject(forbidden);
    await expect(restricted.updateSecret('owner', existing.id, { expectedVersion: 1, title: 'Edit', payload })).rejects.toMatchObject(forbidden);
    await expect(restricted.copySecret('owner', migrated.id, { projectId: 'private' })).rejects.toMatchObject(forbidden);
    await restricted.deleteSecret('owner', existing.id, 1);
  });

  it('preserves only compatible grants and audits incompatible and deleted grants', async () => {
    const { store, vault, create, shareSecret } = setup();
    const secret = await create('alpha', 'old');
    const direct = await shareSecret(secret.id, 'delegate', 'share');
    const role = await vault.grantAccess('owner', {
      targetType: 'secret', targetId: secret.id, principalType: 'project_role', principalId: 'alpha:dev', level: 'share',
    });
    await vault.moveSecret('owner', secret.id, {
      expectedVersion: 1, projectId: 'beta', preserveSecretGrants: true,
    });
    const moved = await store.read();
    expect(moved.secrets.get(secret.id)?.categoryId).toBeUndefined();
    expect(moved.grants.get(direct.id)?.revokedAt).toBeNull();
    expect(moved.grants.get(role.id)?.revokedAt).toEqual(expect.any(String));
    expect(evaluateSecretAccess(moved, 'delegate', secret.id)).toBe('share');
    expect(evaluateSecretAccess(moved, 'reader', secret.id)).toBe('none');
    await vault.deleteSecret('delegate', secret.id, 2);
    const removed = await store.read();
    expect(removed.secrets.has(secret.id)).toBe(false);
    expect(removed.grants.get(direct.id)?.revokedAt).toEqual(expect.any(String));
    expect(store.readAudit().filter(({ action }) => action === 'grant.revoked').map(({ meta }) => meta)).toEqual([
      { targetType: 'secret', targetId: secret.id, level: 'share', reason: 'moved' },
      { targetType: 'secret', targetId: secret.id, level: 'share', reason: 'deleted' },
    ]);
  });
});

describe('safe projection and audit', () => {
  const input = {
    id: 'event-1', occurredAt: '2026-01-01T00:00:00.000Z', actorId: 'actor', targetId: 'secret',
    action: 'secret.revealed' as const,
  };

  it('allowlists fields, ignores nested data, and rejects wrongly typed approved values without echoing them', () => {
    const safe = { projectId: 'project', categoryId: null, version: 1 };
    const audit = makeAuditEvent({
      ...input,
      meta: { ...safe, nested: { password: marker }, dek: Buffer.from(marker), sessionToken: marker },
    });
    expect(audit).toStrictEqual({ ...input, targetType: 'secret', meta: safe });
    for (const invalid of [
      { ...safe, projectId: { password: marker } },
      { ...safe, categoryId: marker },
      { ...safe, version: Buffer.from(marker) },
      { ...safe, version: Number.NaN },
    ]) {
      expect(() => makeAuditEvent({ ...input, meta: invalid })).toThrow('INVALID_AUDIT');
    }
  });

  it('projects exact summaries and detaches returned values, including Buffer and audit snapshots', async () => {
    const { store, vault, create, shareSecret } = setup();
    const summary = await create('alpha', 'old');
    expect(summary).toStrictEqual({
      id: summary.id, projectId: 'alpha', categoryId: 'old', title: 'Example', domain: 'example.test',
      username: marker, version: 1,
    });
    const grant = await shareSecret(summary.id, 'reader');
    grant.revokedAt = 'tampered';
    const listed = await vault.listSecrets('reader');
    expect(listed).toStrictEqual([summary]);
    listed[0]!.title = 'tampered';
    const snap = await store.read();
    const secret = snap.secrets.get(summary.id) as Secret;
    secret.envelope.ciphertext.fill(0);
    secret.title = 'tampered';
    const revealed = await vault.revealSecret('reader', summary.id);
    revealed.password = 'tampered';
    expect(await vault.revealSecret('reader', summary.id)).toEqual(revealedWithUrl);
    expect(await vault.listSecrets('reader')).toStrictEqual([summary]);
    const journal = store.readAudit() as AuditEvent[];
    const first = journal[0];
    if (first?.action !== 'secret.created') throw new Error('Missing creation event');
    expect(first.meta).toEqual({ projectId: 'alpha', categoryId: 'old', version: 1 });
    Object.assign(first.meta, { projectId: 'tampered' });
    journal.pop();
    expect(store.readAudit()[0]?.meta).toEqual({ projectId: 'alpha', categoryId: 'old', version: 1 });
    expect(store.readAudit()).toHaveLength(4);
    expect(JSON.stringify(store.readAudit())).not.toMatch(/do-not-disclose|password|wrappedDek|sessionToken/);
  });

  it('rolls back a move, grant revocations, and the audit when event validation fails during commit', async () => {
    class FailingStore extends InMemoryVaultStore {
      fail = false;

      override async commit(change: VaultChange): Promise<void> {
        if (!this.fail) return super.commit(change);
        const [first] = change.audit;
        if (!first) throw new Error('Expected audit event');
        return super.commit({ ...change, audit: [...change.audit, { ...first, occurredAt: marker }] });
      }
    }
    const store = new FailingStore(world());
    const { vault, create, shareSecret } = setup(store);
    const secret = await create();
    const share = await shareSecret(secret.id, 'reader');
    const before = store.readAudit();
    store.fail = true;
    await expect(vault.moveSecret('owner', secret.id, { expectedVersion: 1, projectId: 'beta' }))
      .rejects.toMatchObject({ code: 'STORAGE_FAILURE', message: 'STORAGE_FAILURE' });
    expect(store.readAudit()).toEqual(before);
    const state = await store.read();
    expect(state.secrets.get(secret.id)).toMatchObject({ projectId: 'alpha', version: 1 });
    expect(state.grants.get(share.id)?.revokedAt).toBeNull();
    store.fail = false;
    expect(await vault.revealSecret('reader', secret.id)).toEqual(revealedWithUrl);
  });
});
