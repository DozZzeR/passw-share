import { DomainError, isPrivateProject, makeAuditEvent } from '@passw-share/core';
import type { VaultCrypto, VaultSnapshot, VaultStore } from '@passw-share/core';
import type { z } from 'zod';
import type { Services } from '../app.js';
import { hashToken, newId, verifyPassword } from '../security/auth-crypto.js';
import { archiveBody } from '../routes/backup-schema.js';
import { layoutBody } from '../routes/personal-layout.js';
import type { LayoutStore } from './personal-layout.js';

// Delegation requires both current project-admin membership and an explicit project:user assignment.
function rights(s: VaultSnapshot, projectId: string, userId: string, personalOnly: boolean) {
  const p = s.projects.get(projectId);
  if (!p || s.users.get(userId)?.status !== 'active') throw new DomainError('FORBIDDEN');
  if (isPrivateProject(s, p)) {
    const own = p.isPersonal && s.workspaces.get(p.workspaceId)?.ownerUserId === userId;
    return { export: own, import: own, scope: 'personal' as const };
  }
  const admin = s.projectMembers.some(m => m.projectId === projectId && m.userId === userId && m.role === 'project_admin');
  const allowed = (list?: string) => !personalOnly && (p.createdBy === userId ||
    (admin && (list ?? '').split(',').map(v => v.trim()).includes(projectId + ':' + userId)));
  return { export: allowed(process.env.PROJECT_BACKUP_ADMINS), import: allowed(process.env.PROJECT_RESTORE_ADMINS), scope: 'project' as const };
}

export function createBackupService(store: VaultStore, crypto: VaultCrypto, { vault, limiter, config }: Services, layouts: LayoutStore) {
  return {
    async authorizeServer(user: { id: string; systemRole: string }, action: 'backup' | 'restore') {
      const delegated = action === 'backup' ? process.env.SERVER_BACKUP_ADMINS : process.env.SERVER_RESTORE_ADMINS;
      if (user.systemRole !== 'super_admin' && !(user.systemRole === 'admin' &&
          (delegated ?? '').split(',').map(value => value.trim()).includes(user.id))) throw new DomainError('FORBIDDEN');
      await vault.recordAuditEvent({ actorId: user.id, targetId: user.id,
        action: action === 'backup' ? 'server.backup_requested' : 'server.restore_requested', meta: {} });
    },
    async rights(id: string, userId: string, personalOnly: boolean) {
      return rights(await store.read({ projects: [id] }), id, userId, personalOnly);
    },
    async transfer(action: 'import' | 'export', projectId: string, userId: string, personalOnly: boolean, password: string, archive?: z.infer<typeof archiveBody>) {
      await limiter.consume('backup:' + userId, config.loginLimit);
      const actor = await vault.getUser(userId);
      if (!actor || actor.status !== 'active' || !await verifyPassword(password, actor.passwordHash)) throw new DomainError('FORBIDDEN');
      return store.withLocks([`project:${projectId}`], async () => {
        const permission = rights(await store.read({ projects: [projectId] }), projectId, userId, personalOnly);
        if (!permission[action]) throw new DomainError('FORBIDDEN');
        const s = await store.read({ projects: [projectId], secrets: {}, envelopes: action === 'export' });
        const audit = (count: number) => makeAuditEvent({ id: newId(), occurredAt: new Date().toISOString(),
          actorId: userId, action: action === 'export' ? 'backup.exported' : 'backup.imported', targetId: projectId, meta: { count } });
        if (!archive) {
          if (s.secrets.size > 5000) throw new DomainError('INVALID_INPUT');
          const entries = [...s.secrets.values()].filter(e => e.projectId === projectId).map(e => ({
            id: e.id, title: e.title, domain: e.domain, url: e.url, username: e.username, categoryId: e.categoryId,
            payload: crypto.decryptSecret(e.id, e.envelope),
          }));
          const result = { version: 1, archiveId: newId(), scope: permission.scope, entries,
            categories: [...s.categories.values()].filter(c => c.projectId === projectId).map(({id,name,slug}) => ({id,name,slug})),
            layout: permission.scope === 'personal' ? await layouts.read(userId) : undefined };
          archiveBody.parse(result);
          if (Buffer.byteLength(JSON.stringify(result)) > 15 * 1024 * 1024) throw new DomainError('INVALID_INPUT');
          await store.commit({ audit: [audit(entries.length)] });
          return result;
        }
        if (permission.scope !== archive.scope) throw new DomainError('INVALID_INPUT');
        const mapped = (kind: string, source: string) => hashToken(JSON.stringify([projectId, archive.archiveId, kind, source]));
        const bySlug = new Map([...s.categories.values()].map(c => [c.slug,c]));
        const categories = archive.categories.map(c => bySlug.get(c.slug) ?? { ...c, projectId, id: mapped('category', c.id) });
        const categoryIds = new Map(archive.categories.map((c,i) => [c.id,categories[i]!.id]));
        const secrets = archive.entries.flatMap(({id: source,categoryId,payload,...details}) => {
          const id = mapped('entry',source);
          if (s.secrets.has(id)) return [];
          return [{ id, expected: null, value: { ...details, projectId, id, categoryId: categoryId ? categoryIds.get(categoryId) : undefined,
            createdBy: userId, updatedBy: userId, version: 1, envelopeRevision: 1, envelope: crypto.encryptSecret(id,payload) } }];
        });
        if (archive.layout && permission.scope === 'personal') {
          const current = await layouts.read(userId);
          const existing = new Set(current.folders.map(f => f.id));
          const valid = new Set(archive.entries.map(e => e.id));
          const folders = archive.layout.folders.map(f => ({ id: mapped('folder',f.id), name: f.name,
            entries: f.entries.filter(id => valid.has(id)).map(id => mapped('entry',id)) })).filter(f => !existing.has(f.id));
          const next = layoutBody.parse({ version: current.version, sort: current.version ? current.sort : archive.layout.sort,
            folders: [...current.folders,...folders] });
          if ((folders.length || !current.version) && !await layouts.save(userId,current.version,next)) throw new DomainError('VERSION_CONFLICT');
        }
        await store.commit({ categories: categories.filter(c => !s.categories.has(c.id)), secrets, audit: [audit(secrets.length)] });
        return { imported: secrets.length };
      });
    },
  };
}
