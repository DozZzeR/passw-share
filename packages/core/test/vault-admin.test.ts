import { describe, expect, it } from 'vitest';
import { InMemoryVaultStore, KeyRing, VaultService, createVaultCrypto } from '../src/index.js';
import type { User } from '../src/index.js';

const crypto = createVaultCrypto(new KeyRing({ 1: Buffer.alloc(32, 3) }, 1));

function user(id: string, systemRole: User['systemRole'] = 'user'): User {
  return { id, email: `${id}@example.test`, name: id, passwordHash: 'hash', systemRole, status: 'active' };
}

function setup() {
  const store = new InMemoryVaultStore({
    users: [user('root', 'super_admin'), user('admin', 'admin'), user('owner'), user('member')],
  });
  return { store, vault: new VaultService(store, crypto) };
}

describe('VaultService management additions', () => {
  it('summaries expose username but never url, envelope or password', async () => {
    const { vault } = setup();
    const { projectId } = await vault.registerUser({ email: 'u@example.test', name: 'U', passwordHash: 'h' });
    const userId = (await vault.getUserByEmail(' U@Example.test '))?.id ?? '';
    const created = await vault.createSecret(userId, {
      projectId, title: 'Mail', url: 'https://mail.test', domain: 'mail.test', username: 'ops',
      payload: { password: 'pw-marker' },
    });
    expect(created).toMatchObject({ title: 'Mail', username: 'ops', domain: 'mail.test' });
    const [listed] = await vault.listSecrets(userId, undefined, 'MAIL.test');
    expect(Object.keys(listed ?? {}).sort()).toEqual(['categoryId', 'domain', 'id', 'projectId', 'title', 'username', 'version']);
    expect(JSON.stringify(listed)).not.toContain('pw-marker');
    expect(await vault.listSecrets(userId, undefined, 'other.test')).toEqual([]);
  });

  it('setUserStatus follows the admin hierarchy', async () => {
    const { vault } = setup();
    await expect(vault.setUserStatus('member', 'owner', 'disabled')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(vault.setUserStatus('admin', 'admin', 'disabled')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(vault.setUserStatus('admin', 'root', 'disabled')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(vault.setUserStatus('admin', 'ghost', 'disabled')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await vault.setUserStatus('admin', 'owner', 'disabled')).toMatchObject({ status: 'disabled' });
    expect((await vault.getUser('owner'))?.status).toBe('disabled');
    expect(await vault.setUserStatus('root', 'admin', 'disabled')).toMatchObject({ status: 'disabled' });
  });

  it('creates categories and members only with share access, rejecting duplicates', async () => {
    const { vault } = setup();
    const project = await vault.createProject('owner', { name: 'Shop' });
    const category = await vault.createCategory('owner', project.id, { name: 'API Keys' });
    expect(category).toMatchObject({ projectId: project.id, slug: 'api-keys' });
    await expect(vault.createCategory('owner', project.id, { name: 'api keys' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(vault.createCategory('member', project.id, { name: 'X' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(vault.createCategory('owner', 'missing', { name: 'X' })).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(await vault.listProjects('member')).toEqual([]);
    await vault.addProjectMember('owner', project.id, { userId: 'member', role: 'dev' });
    expect((await vault.listProjects('member')).map(({ id }) => id)).toEqual([project.id]);
    await expect(vault.addProjectMember('owner', project.id, { userId: 'member', role: 'qa' }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(vault.addProjectMember('member', project.id, { userId: 'admin', role: 'qa' }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('records only auth-layer audit actions', async () => {
    const { store, vault } = setup();
    await vault.recordAuditEvent({ actorId: null, action: 'auth.login_failed', targetId: 'unknown' });
    await vault.recordAuditEvent({ actorId: 'root', action: 'user.invited', targetId: 'invite-1' });
    await expect(vault.recordAuditEvent({
      actorId: 'root', action: 'secret.revealed' as 'auth.login', targetId: 'x',
    })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(store.readAudit().map(({ action }) => action)).toEqual(['auth.login_failed', 'user.invited']);
  });
});
