import { describe, expect, it } from 'vitest';
import {
  createVaultCrypto, DomainError, InMemoryVaultStore, KeyRing, SHARED_WORKSPACE_ID, VaultService,
} from '../src/index.js';

function makeVault() {
  const store = new InMemoryVaultStore();
  const crypto = createVaultCrypto(new KeyRing({ 1: Buffer.alloc(32, 3) }, 1));
  return { store, vault: new VaultService(store, crypto) };
}

describe('VaultService directory, groups, workspaces & bootstrap', () => {
  it('bootstraps super_admin only on an empty vault and serializes with registerUser', async () => {
    const { store, vault } = makeVault();
    const root = await vault.bootstrapSuperAdmin({ email: 'root@example.test', name: 'Root', passwordHash: 'h1' });
    const user = await vault.getUser(root.userId);
    expect(user?.systemRole).toBe('super_admin');
    expect(store.readAudit().some((event) => event.action === 'user.bootstrapped')).toBe(true);

    await expect(
      vault.bootstrapSuperAdmin({ email: 'other@example.test', name: 'Other', passwordHash: 'h2' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('creates company/client workspaces, hides other personal vaults even from super_admin', async () => {
    const { vault } = makeVault();
    const root = await vault.bootstrapSuperAdmin({ email: 'root@example.test', name: 'Root', passwordHash: 'h1' });
    const alice = await vault.registerUser({ email: 'alice@example.test', name: 'Alice', passwordHash: 'h2' });

    const clientWs = await vault.createWorkspace(root.userId, { name: 'Acme', kind: 'client' });
    expect(clientWs.kind).toBe('client');

    await expect(
      vault.createWorkspace(alice.userId, { name: 'Nope', kind: 'company' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // Regular user cannot create a project inside a foreign company/client workspace; with the
    // server-level right, a project without a workspace lands in the shared one.
    await expect(vault.createProject(alice.userId, { name: 'No right' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await vault.setUserPermissions(root.userId, alice.userId, { canCreateProjects: true });
    await expect(
      vault.createProject(alice.userId, { name: 'Injected', workspaceId: clientWs.id }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const ownTeamProject = await vault.createProject(alice.userId, { name: 'Alice Team' });
    expect(ownTeamProject.workspaceId).toBe(SHARED_WORKSPACE_ID);

    await expect(
      vault.createWorkspace(root.userId, { name: 'Bad', kind: 'personal' as 'company' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    const rootWorkspaces = await vault.listWorkspaces(root.userId);
    expect(rootWorkspaces.some((ws) => ws.id === alice.workspaceId)).toBe(false);
    expect(rootWorkspaces.some((ws) => ws.id === root.workspaceId)).toBe(true);
    expect(rootWorkspaces.some((ws) => ws.id === clientWs.id)).toBe(true);

    const aliceWorkspaces = await vault.listWorkspaces(alice.userId);
    expect(aliceWorkspaces.map((ws) => ws.id).sort()).toEqual([alice.workspaceId, ownTeamProject.workspaceId].sort());
  });

  it('manages project members, blocks removing last project_admin, and revokes project_role access immediately', async () => {
    const { store, vault } = makeVault();
    const root = await vault.bootstrapSuperAdmin({ email: 'root@example.test', name: 'Root', passwordHash: 'h1' });
    const dev = await vault.registerUser({ email: 'dev@example.test', name: 'Dev', passwordHash: 'h2' });
    const project = await vault.createProject(root.userId, { name: 'Backend' });
    const category = await vault.createCategory(root.userId, project.id, { name: 'DB' });
    const secret = await vault.createSecret(root.userId, {
      projectId: project.id, categoryId: category.id, title: 'PG', payload: { password: 'secret-value' },
    });

    await vault.addProjectMember(root.userId, project.id, { userId: dev.userId, role: 'dev' });
    await vault.grantAccess(root.userId, {
      targetType: 'category', targetId: category.id, projectId: project.id,
      principalType: 'project_role', principalId: `${project.id}:dev`, level: 'read',
    });

    expect((await vault.revealSecret(dev.userId, secret.id)).password).toBe('secret-value');
    expect((await vault.listCategories(dev.userId, project.id)).map((c) => c.id)).toEqual([category.id]);
    expect((await vault.listProjectMembers(dev.userId, project.id)).length).toBe(2);

    // Cannot remove the sole project_admin
    await expect(
      vault.removeProjectMember(root.userId, project.id, root.userId),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    // Removing dev immediately kills project_role access
    await vault.removeProjectMember(root.userId, project.id, dev.userId);
    await expect(vault.revealSecret(dev.userId, secret.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await vault.listProjectMembers(root.userId, project.id)).map((m) => m.userId)).toEqual([root.userId]);
    expect(store.readAudit().some((event) => event.action === 'project.member_removed')).toBe(true);
  });

  it('manages groups with immediate access grant/revoke and restricts listGrants & listUsers', async () => {
    const { store, vault } = makeVault();
    const root = await vault.bootstrapSuperAdmin({ email: 'root@example.test', name: 'Root', passwordHash: 'h1' });
    const qa = await vault.registerUser({ email: 'qa@example.test', name: 'QA', passwordHash: 'h2' });
    const project = await vault.createProject(root.userId, { name: 'Portal' });
    await vault.addProjectMember(root.userId, project.id, { userId: qa.userId, role: 'qa' });
    const secret = await vault.createSecret(root.userId, {
      projectId: project.id, title: 'Staging', payload: { password: 'qa-password' },
    });
    const personalSecret = await vault.createSecret(qa.userId, {
      projectId: qa.projectId, title: 'Private', payload: { password: 'my-private-password' },
    });
    await expect(vault.grantAccess(qa.userId, {
      targetType: 'secret', targetId: personalSecret.id,
      principalType: 'user', principalId: root.userId, level: 'read',
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const group = await vault.createGroup(root.userId, { name: 'QA Team' });
    const grant = await vault.grantAccess(root.userId, {
      targetType: 'project', targetId: project.id,
      principalType: 'group', principalId: group.id, level: 'read',
    });

    await expect(vault.revealSecret(qa.userId, secret.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await vault.addGroupMember(root.userId, group.id, qa.userId);
    expect((await vault.revealSecret(qa.userId, secret.id)).password).toBe('qa-password');
    expect((await vault.listGroups(qa.userId)).map((g) => g.id)).toEqual([group.id]);

    // QA has only 'read' on project, so cannot enumerate project grants; root sees project grant but NOT qa's personal grant
    expect(await vault.listGrants(qa.userId, { projectId: project.id })).toEqual([]);
    expect((await vault.listGrants(root.userId)).map((g) => g.id)).toEqual([grant.id]);

    // Removing from group revokes access immediately
    await vault.removeGroupMember(root.userId, group.id, qa.userId);
    await expect(vault.revealSecret(qa.userId, secret.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await vault.listGroups(qa.userId)).toEqual([]);

    // listUsers is admin-only
    expect((await vault.listUsers(root.userId)).length).toBe(2);
    await expect(vault.listUsers(qa.userId)).rejects.toBeInstanceOf(DomainError);
    expect(store.readAudit().some((event) => event.action === 'group.member_removed')).toBe(true);
  });
});
