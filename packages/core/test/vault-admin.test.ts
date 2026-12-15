import { describe, expect, it } from 'vitest';
import { InMemoryVaultStore, KeyRing, VaultService, createVaultCrypto } from '../src/index.js';
import type { User } from '../src/index.js';

const crypto = createVaultCrypto(new KeyRing({ 1: Buffer.alloc(32, 3) }, 1));

function user(id: string, systemRole: User['systemRole'] = 'user'): User {
  return { id, email: `${id}@example.test`, name: id, passwordHash: 'hash', systemRole, status: 'active', canCreateProjects: true };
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
    await vault.recordAuditEvent({
      actorId: 'root', action: 'user.invited', targetId: 'invite-1', meta: { email: 'new@example.test' },
    });
    await expect(vault.recordAuditEvent({
      actorId: 'root', action: 'secret.revealed' as 'auth.login', targetId: 'x',
    })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(store.readAudit().map(({ action }) => action)).toEqual(['auth.login_failed', 'user.invited']);
  });

  it('blocks users with only a share grant from managing project members or self-promoting to project_admin', async () => {
    const { vault } = setup();
    const project = await vault.createProject('owner', { name: 'Closed' });
    await vault.addProjectMember('owner', project.id, { userId: 'member', role: 'dev' });
    await vault.grantAccess('owner', {
      targetType: 'project', targetId: project.id, principalType: 'user', principalId: 'member', level: 'share',
    });

    // Member has `share` grant, NOT `project_admin` — must be rejected from adding/removing members.
    await expect(vault.addProjectMember('member', project.id, { userId: 'member', role: 'project_admin' }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(vault.addProjectMember('member', project.id, { userId: 'admin', role: 'dev' }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(vault.removeProjectMember('member', project.id, 'owner'))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('uses targeted user lookups without full-vault reads and records optional keyId on secret.revealed', async () => {
    const { store, vault } = setup();
    let fullReads = 0;
    const origRead = store.read.bind(store);
    store.read = async () => {
      fullReads += 1;
      return origRead();
    };

    expect((await vault.getUser('owner'))?.id).toBe('owner');
    expect((await vault.getUserByEmail('OWNER@EXAMPLE.TEST'))?.id).toBe('owner');
    expect(fullReads).toBe(0);

    const project = await vault.createProject('owner', { name: 'AuditProj' });
    const secret = await vault.createSecret('owner', {
      projectId: project.id, title: 'DB', payload: { password: 'pw' },
    });
    await vault.revealSecret('owner', secret.id);
    await vault.revealSecret('owner', secret.id, { keyId: 'key_agent_123' });

    const reveals = store.readAudit().filter((e) => e.action === 'secret.revealed');
    expect(reveals).toHaveLength(2);
    expect(reveals[0]?.meta).not.toHaveProperty('keyId');
    expect(reveals[1]?.meta).toMatchObject({ keyId: 'key_agent_123' });
  });

  it('lets a plain admin manage groups but not add themselves; super_admin may', async () => {
    const { store, vault } = setup();
    const group = await vault.createGroup('admin', { name: 'Ops' });
    await expect(vault.addGroupMember('admin', group.id, 'admin')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await vault.addGroupMember('admin', group.id, 'member');
    await vault.addGroupMember('root', group.id, 'admin');
    await vault.addGroupMember('root', group.id, 'root');
    expect(store.readAudit().filter(({ action }) => action === 'group.member_added')).toHaveLength(3);
  });

  it('audits user status changes and category creation', async () => {
    const { store, vault } = setup();
    await vault.setUserStatus('admin', 'member', 'disabled');
    await vault.setUserStatus('admin', 'member', 'active');
    const project = await vault.createProject('owner', { name: 'Cats' });
    const category = await vault.createCategory('owner', project.id, { name: 'Prod DB' });
    const events = store.readAudit();
    expect(events.filter(({ action }) => action === 'user.status_changed').map(({ meta }) => meta)).toMatchObject([
      { status: 'disabled', revocationEpoch: 1 }, { status: 'active', revocationEpoch: 1 },
    ]);
    expect(events.find(({ action }) => action === 'category.created')).toMatchObject({
      actorId: 'owner', targetType: 'category', targetId: category.id, meta: { projectId: project.id, slug: 'prod-db' },
    });
  });

  it('rejects setUserStatus on deleted users with NOT_FOUND and prevents orphaning a project when the only other admin is disabled', async () => {
    const { vault } = setup();
    const project = await vault.createProject('owner', { name: 'Resilience' });
    await vault.addProjectMember('owner', project.id, { userId: 'member', role: 'project_admin' });
    await vault.setUserStatus('admin', 'member', 'disabled');
    await expect(vault.removeProjectMember('owner', project.id, 'owner')).rejects.toMatchObject({ code: 'CONFLICT' });
    await vault.removeProjectMember('owner', project.id, 'member');
    await vault.deleteUser('admin', 'member');
    await expect(vault.setUserStatus('admin', 'member', 'active')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
