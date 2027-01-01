import { describe, expect, it } from 'vitest';
import {
  createVaultCrypto, evaluateProjectAccess, InMemoryVaultStore, KeyRing, VaultService,
} from '../src/index.js';
import type { User } from '../src/index.js';

const crypto = createVaultCrypto(new KeyRing({ 1: Buffer.alloc(32, 9) }, 1));
const user = (id: string, systemRole: User['systemRole'] = 'user', canCreateProjects = false): User =>
  ({ id, email: `${id}@example.test`, name: id, passwordHash: 'hash', systemRole, status: 'active', canCreateProjects });
const forbidden = { code: 'FORBIDDEN' };

function setup() {
  const store = new InMemoryVaultStore({
    users: [user('root', 'super_admin'), user('admin', 'admin'), user('owner', 'user', true), user('dev'), user('other')],
  });
  return { store, vault: new VaultService(store, crypto) };
}

async function sharedProject(vault: VaultService) {
  const project = await vault.createProject('owner', { name: 'Shop' });
  await vault.addProjectMember('owner', project.id, { userId: 'dev', role: 'dev' });
  const secret = await vault.createSecret('owner', { projectId: project.id, title: 'DB', payload: { password: 'pw' } });
  return { project, secret };
}

describe('project ownership and user deletion', () => {
  it('lets only admins grant the right to create projects, following the role hierarchy', async () => {
    const { vault } = setup();
    await expect(vault.createProject('dev', { name: 'X' })).rejects.toMatchObject(forbidden);
    await expect(vault.setUserPermissions('owner', 'dev', { canCreateProjects: true })).rejects.toMatchObject(forbidden);
    await expect(vault.setUserPermissions('admin', 'root', { canCreateProjects: false })).rejects.toMatchObject(forbidden);
    expect(await vault.setUserPermissions('admin', 'dev', { canCreateProjects: true })).toMatchObject({ canCreateProjects: true });
    await vault.createProject('dev', { name: 'Mine' });
    // Admins always hold the right.
    await vault.createProject('admin', { name: 'Admin project' });
  });

  it('shows admins shared projects and members but never lets them read secrets', async () => {
    const { vault } = setup();
    const { project, secret } = await sharedProject(vault);
    const managed = await vault.listManagedProjects('admin');
    expect(managed.map(({ id }) => id)).toEqual([project.id]);
    expect(managed[0]?.members.map(({ userId, role }) => [userId, role]).sort())
      .toEqual([['dev', 'dev'], ['owner', 'project_admin']]);
    expect(JSON.stringify(managed)).not.toContain('pw');
    await expect(vault.listManagedProjects('owner')).rejects.toMatchObject(forbidden);
    await expect(vault.revealSecret('admin', secret.id)).rejects.toMatchObject(forbidden);
    await expect(vault.revealSecret('root', secret.id)).rejects.toMatchObject(forbidden);
  });

  it('transfers a shared project: by its admin or a super admin, only to another member, and the previous admin becomes lead', async () => {
    const { store, vault } = setup();
    const { project, secret } = await sharedProject(vault);
    await expect(vault.transferProject('dev', project.id, 'owner')).rejects.toMatchObject(forbidden);
    await expect(vault.transferProject('owner', project.id, 'owner')).rejects.toMatchObject(forbidden);
    await expect(vault.transferProject('owner', project.id, 'other')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(vault.completeServerTransfer('admin', project.id, 'dev')).rejects.toMatchObject(forbidden);
    // An outsider, the actor themselves (even as a member) and a disabled member are all refused.
    await expect(vault.completeServerTransfer('root', project.id, 'other')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await vault.addProjectMember('owner', project.id, { userId: 'root', role: 'viewer' });
    await expect(vault.completeServerTransfer('root', project.id, 'root')).rejects.toMatchObject(forbidden);
    await vault.removeProjectMember('owner', project.id, 'root');
    await vault.setUserStatus('admin', 'dev', 'disabled');
    await expect(vault.completeServerTransfer('root', project.id, 'dev')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await vault.setUserStatus('admin', 'dev', 'active');
    const { projectId: personal } = await vault.registerUser({ email: 'p@example.test', name: 'P', passwordHash: 'h' });
    await expect(vault.completeServerTransfer('root', personal, 'dev')).rejects.toMatchObject(forbidden);

    // The immediate way is the project admin's own; a super admin has only the announced one.
    await expect(vault.transferProject('root', project.id, 'dev')).rejects.toMatchObject(forbidden);
    const moved = await vault.completeServerTransfer('root', project.id, 'dev');
    expect(moved.members.map(({ userId, role }) => [userId, role]).sort())
      .toEqual([['dev', 'project_admin'], ['owner', 'lead']]);
    expect((await vault.revealSecret('dev', secret.id)).password).toBe('pw');
    expect(evaluateProjectAccess(await store.read(), 'owner', project.id)).toBe('none');
    expect(store.readAudit().find(({ action }) => action === 'project.transferred'))
      .toMatchObject({ actorId: 'root', meta: { toUserId: 'dev', demotedUserIds: ['owner'] } });

    // The new admin hands it back; the one before has no say any more.
    await expect(vault.transferProject('owner', project.id, 'owner')).rejects.toMatchObject(forbidden);
    await vault.transferProject('dev', project.id, 'owner');
    expect(evaluateProjectAccess(await store.read(), 'owner', project.id)).toBe('share');
    expect(evaluateProjectAccess(await store.read(), 'dev', project.id)).toBe('none');
  });

  it('keeps exactly one project admin: no second one, no removal', async () => {
    const { vault } = setup();
    const { project } = await sharedProject(vault);
    await expect(vault.addProjectMember('owner', project.id, { userId: 'other', role: 'project_admin' }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(vault.removeProjectMember('owner', project.id, 'owner')).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('keeps server admins out of projects they are not members of', async () => {
    const { vault } = setup();
    const { project } = await sharedProject(vault);
    for (const actor of ['root', 'admin']) {
      await expect(vault.addProjectMember(actor, project.id, { userId: actor, role: 'project_admin' })).rejects.toMatchObject(forbidden);
      await expect(vault.addProjectMember(actor, project.id, { userId: 'other', role: 'viewer' })).rejects.toMatchObject(forbidden);
      await expect(vault.removeProjectMember(actor, project.id, 'dev')).rejects.toMatchObject(forbidden);
      await expect(vault.updateProject(actor, project.id, { name: 'Mine' })).rejects.toMatchObject(forbidden);
      await expect(vault.roleRequestPolicy(actor, project.id)).rejects.toMatchObject(forbidden);
    }
  });

  it('deletes a shared project with its secrets, categories, members and grants; never a personal vault', async () => {
    const { store, vault } = setup();
    const { project, secret } = await sharedProject(vault);
    const category = await vault.createCategory('owner', project.id, { name: 'Prod' });
    await vault.addProjectMember('owner', project.id, { userId: 'other', role: 'viewer' });
    await vault.grantAccess('owner', { targetType: 'secret', targetId: secret.id, principalType: 'user', principalId: 'other', level: 'read' });
    await vault.grantAccess('owner', { targetType: 'category', targetId: category.id, principalType: 'user', principalId: 'other', level: 'read' });
    await expect(vault.deleteProject('owner', project.id)).rejects.toMatchObject(forbidden);
    const { projectId: personal } = await vault.registerUser({ email: 'p@example.test', name: 'P', passwordHash: 'h' });
    await expect(vault.deleteProject('root', personal)).rejects.toMatchObject(forbidden);

    await vault.deleteProject('admin', project.id);
    const state = await store.read();
    expect(state.projects.has(project.id)).toBe(false);
    expect(state.secrets.size).toBe(0);
    expect(state.categories.size).toBe(0);
    expect(state.grants.size).toBe(0);
    expect(state.projectMembers.filter(({ projectId }) => projectId === project.id)).toEqual([]);
    expect(store.readAudit().at(-1)).toMatchObject({ action: 'project.deleted', meta: { secretsDestroyed: 1 } });
  });

  it('deletes a user with their personal vault, memberships, groups and grants; refuses while they own a project', async () => {
    const { store, vault } = setup();
    const { project, secret } = await sharedProject(vault);
    const reg = await vault.registerUser({ email: 'gone@example.test', name: 'Gone', passwordHash: 'h' });
    const vaultSecret = await vault.createSecret(reg.userId, { projectId: reg.projectId, title: 'Mine', payload: { password: 'x' } });

    await vault.addProjectMember('owner', project.id, { userId: reg.userId, role: 'dev' });
    await vault.grantAccess('owner', { targetType: 'secret', targetId: secret.id, principalType: 'user', principalId: reg.userId, level: 'read' });
    const group = await vault.createGroup('admin', { name: 'Ops' });
    await vault.addGroupMember('admin', group.id, reg.userId);

    await expect(vault.deleteUser('owner', reg.userId)).rejects.toMatchObject(forbidden);
    await expect(vault.deleteUser('admin', 'admin')).rejects.toMatchObject(forbidden);
    await expect(vault.deleteUser('admin', 'root')).rejects.toMatchObject(forbidden);
    // 'owner' is the project_admin of Shop: deleting them would orphan it.
    await expect(vault.deleteUser('admin', 'owner')).rejects.toMatchObject({ code: 'CONFLICT' });

    const tombstone = await vault.deleteUser('admin', reg.userId);
    expect(tombstone).toMatchObject({ status: 'deleted', email: `deleted+${reg.userId}@deleted.invalid`, revocationEpoch: 1 });
    const state = await store.read();
    expect(state.projects.has(reg.projectId)).toBe(false);
    expect(state.workspaces.has(reg.workspaceId)).toBe(false);
    expect(state.secrets.has(vaultSecret.id)).toBe(false);
    expect(state.projectMembers.some(({ userId }) => userId === reg.userId)).toBe(false);
    expect(state.groups.get(group.id)?.memberUserIds).toEqual([]);
    expect([...state.grants.values()].filter((g) => g.principalId === reg.userId).every((g) => g.revokedAt)).toBe(true);
    expect(state.secrets.has(secret.id)).toBe(true);
    expect((await vault.listUsers('admin')).some(({ id }) => id === reg.userId)).toBe(false);
    expect(await vault.getUserByEmail('gone@example.test')).toBeUndefined();
    await vault.registerUser({ email: 'gone@example.test', name: 'Back', passwordHash: 'h' });
    await expect(vault.deleteUser('admin', reg.userId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(store.readAudit().find(({ action }) => action === 'user.deleted'))
      .toMatchObject({ actorId: 'admin', meta: { personalProjectId: reg.projectId, secretsDestroyed: 1 } });
  });
});
