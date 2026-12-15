import { describe, expect, it } from 'vitest';
import { InMemoryVaultStore, KeyRing, VaultService, createVaultCrypto } from '../src/index.js';
import type { User } from '../src/index.js';

const crypto = createVaultCrypto(new KeyRing({ 1: Buffer.alloc(32, 7) }, 1));
const user = (id: string, systemRole: User['systemRole'] = 'user'): User =>
  ({ id, email: `${id}@example.test`, name: id, passwordHash: 'hash', systemRole, status: 'active', canCreateProjects: true });

describe('narrowSnapshot via scoped store reads', () => {
  it('returns only the projects, secrets and grants a scope names', async () => {
    const store = new InMemoryVaultStore({ users: [user('owner'), user('friend')] });
    const vault = new VaultService(store, crypto);
    const a = await vault.createProject('owner', { name: 'A' });
    const b = await vault.createProject('owner', { name: 'B' });
    await vault.addProjectMember('owner', a.id, { userId: 'friend', role: 'viewer' });
    await vault.addProjectMember('owner', b.id, { userId: 'friend', role: 'viewer' });
    const cat = await vault.createCategory('owner', a.id, { name: 'Prod' });
    const s1 = await vault.createSecret('owner', { projectId: a.id, categoryId: cat.id, title: 'one', domain: 'Mail.Test', payload: { password: 'x' } });
    const s2 = await vault.createSecret('owner', { projectId: a.id, title: 'two', domain: 'other.test', payload: { password: 'y' } });
    const s3 = await vault.createSecret('owner', { projectId: b.id, title: 'three', domain: 'mail.test', payload: { password: 'z' } });
    await vault.grantAccess('owner', { targetType: 'secret', targetId: s2.id, principalType: 'user', principalId: 'friend', level: 'read' });
    await vault.grantAccess('owner', { targetType: 'project', targetId: b.id, principalType: 'user', principalId: 'friend', level: 'read' });

    const onlyA = await store.read({ projects: [a.id] });
    expect([...onlyA.projects.keys()]).toEqual([a.id]);
    expect([...onlyA.categories.keys()]).toEqual([cat.id]);
    expect(onlyA.secrets.size).toBe(0);
    expect([...onlyA.users.keys()].sort()).toEqual(['friend', 'owner']);
    expect([...onlyA.grants.values()].every((g) => g.targetType !== 'secret' && g.targetId !== b.id)).toBe(true);

    const byIds = await store.read({ projects: [a.id], secrets: { ids: [s2.id, s3.id] } });
    expect([...byIds.secrets.keys()]).toEqual([s2.id]);
    expect([...byIds.grants.values()].some((g) => g.targetId === s2.id)).toBe(true);

    const byDomain = await store.read({ projects: 'all', secrets: { domain: ' MAIL.test ' } });
    expect([...byDomain.secrets.keys()].sort()).toEqual([s1.id, s3.id].sort());
    expect([...byDomain.grants.values()].some((g) => g.targetId === s2.id)).toBe(false);
    expect([...byDomain.grants.values()].some((g) => g.targetId === b.id)).toBe(true);
  });
});
