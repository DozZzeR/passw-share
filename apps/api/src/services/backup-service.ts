import { DomainError, canCreateSecret, isPrivateProject, makeAuditEvent } from '@passw-share/core';
import type { AuditEvent, Category, VaultCrypto, VaultSnapshot, VaultStore } from '@passw-share/core';
import type { z } from 'zod';
import type { Services } from '../app.js';
import { hashToken, newId, verifyPassword } from '../security/auth-crypto.js';
import { archiveBody } from '../routes/backup-schema.js';
import { layoutBody } from '../routes/personal-layout.js';
import type { LayoutStore } from './personal-layout.js';

const MAX_FOLDERS = 100;
const MAX_FOLDER_ENTRIES = 2000;

function delegated(list: string | undefined, projectId: string, userId: string) {
  return (list ?? '').split(',').map(v => v.trim()).includes(projectId + ':' + userId);
}

/**
 * Personal: only the owner of the Personal vault. Shared projects: only a *current* project_admin who
 * created the project or is listed for it. `createdBy` alone never grants anything, so a creator who
 * handed the project over or left it loses access, and server admins get nothing by role.
 */
function rights(s: VaultSnapshot, projectId: string, userId: string, personalOnly: boolean, allowPersonalVaults = true) {
  const p = s.projects.get(projectId);
  if (!p || s.users.get(userId)?.status !== 'active') throw new DomainError('FORBIDDEN');
  if (isPrivateProject(s, p)) {
    const own = p.isPersonal && s.workspaces.get(p.workspaceId)?.ownerUserId === userId;
    if (!own) throw new DomainError('FORBIDDEN');
    return { export: true, import: allowPersonalVaults, scope: 'personal' as const };
  }
  const admin = s.projectMembers.some(m => m.projectId === projectId && m.userId === userId && m.role === 'project_admin');
  // Non-members get the same answer as unknown IDs, so the endpoint reveals nothing about other projects.
  if (!admin) throw new DomainError('FORBIDDEN');
  const allowed = (list?: string) => !personalOnly && (p.createdBy === userId || delegated(list, projectId, userId));
  return { export: allowed(process.env.PROJECT_BACKUP_ADMINS), import: allowed(process.env.PROJECT_RESTORE_ADMINS), scope: 'project' as const };
}

/** Same rule as core's createCategory, so imported slugs cannot dodge its uniqueness check. */
function normalizeSlug(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function createBackupService(store: VaultStore, crypto: VaultCrypto, { vault, limiter, config }: Services, layouts: LayoutStore) {
  return {
    async authorizeServer(user: { id: string; systemRole: string }, action: 'backup' | 'restore') {
      await limiter.consume('server-backup:' + user.id, config.loginLimit);
      const list = action === 'backup' ? process.env.SERVER_BACKUP_ADMINS : process.env.SERVER_RESTORE_ADMINS;
      if (user.systemRole !== 'super_admin' && !(user.systemRole === 'admin' &&
          (list ?? '').split(',').map(value => value.trim()).includes(user.id))) throw new DomainError('FORBIDDEN');
      await vault.recordAuditEvent({ actorId: user.id, targetId: user.id,
        action: action === 'backup' ? 'server.backup_requested' : 'server.restore_requested', meta: {} });
    },
    async rights(id: string, userId: string, personalOnly: boolean) {
      return rights(await store.read({ projects: [id] }), id, userId, personalOnly, config.allowPersonalVaults);
    },
    async precheck(action: 'import' | 'export', projectId: string, userId: string, personalOnly: boolean) {
      await limiter.consume('backup:' + userId, config.loginLimit);
      const permission = rights(await store.read({ projects: [projectId] }), projectId, userId, personalOnly, config.allowPersonalVaults);
      if (!permission[action]) throw new DomainError('FORBIDDEN');
    },
    async transfer(
      action: 'import' | 'export',
      projectId: string,
      userId: string,
      personalOnly: boolean,
      password: string,
      archive?: z.infer<typeof archiveBody>,
      prechecked = false,
    ) {
      if (!prechecked) await limiter.consume('backup:' + userId, config.loginLimit);
      const actor = await vault.getUser(userId);
      if (!actor || actor.status !== 'active' || !await verifyPassword(password, actor.passwordHash)) throw new DomainError('FORBIDDEN');
      return store.withLocks([`project:${projectId}`], async () => {
        const permission = rights(await store.read({ projects: [projectId] }), projectId, userId, personalOnly, config.allowPersonalVaults);
        if (!permission[action]) throw new DomainError('FORBIDDEN');
        const s = await store.read({ projects: [projectId], secrets: {}, envelopes: action === 'export' });
        const event = (action: AuditEvent['action'], targetId: string, meta: object) => makeAuditEvent({
          id: newId(), occurredAt: new Date().toISOString(), actorId: userId, action, targetId, meta,
        } as AuditEvent);
        if (!archive) {
          if (s.secrets.size > 5000) throw new DomainError('INVALID_INPUT');
          const entries = [...s.secrets.values()].filter(e => e.projectId === projectId).map(e => ({
            id: e.id, title: e.title, domain: e.domain, url: e.url, username: e.username, categoryId: e.categoryId,
            payload: crypto.decryptSecret(e.id, e.envelope),
          }));
          const result = { version: 1, archiveId: newId(), sourceId: projectId, scope: permission.scope, entries,
            categories: [...s.categories.values()].filter(c => c.projectId === projectId).map(({id,name,slug}) => ({id,name,slug})),
            layout: permission.scope === 'personal' ? await layouts.read(userId) : undefined };
          archiveBody.parse(result);
          if (Buffer.byteLength(JSON.stringify(result)) > 15 * 1024 * 1024) throw new DomainError('INVALID_INPUT');
          await store.commit({ audit: [event('backup.exported', projectId, { count: entries.length })] });
          return result;
        }
        if (permission.scope !== archive.scope) throw new DomainError('INVALID_INPUT');
        // Keyed by the source vault, not the export: successive snapshots of one vault map to the same
        // IDs here, so importing a newer one adds only what is missing instead of duplicating everything.
        const origin = archive.sourceId ?? archive.archiveId;
        const mapped = (kind: string, source: string) => hashToken(JSON.stringify([projectId, origin, kind, source]));

        // Categories: reuse the project's category with the same normalized slug (or deterministic ID), create the rest.
        const bySlug = new Map([...s.categories.values()].filter(c => c.projectId === projectId).map(c => [c.slug, c]));
        const created: Category[] = [];
        const categoryIds = new Map<string, string>();
        for (const c of archive.categories) {
          const slug = (normalizeSlug(c.slug) || normalizeSlug(c.name)).slice(0, 64).replace(/-+$/, '');
          const name = c.name.trim();
          if (!slug || !name) continue; // entries of an unusable category are imported uncategorized
          const mappedId = mapped('category', c.id);
          const existingById = s.categories.get(mappedId);
          let target = bySlug.get(slug) ?? (existingById?.projectId === projectId ? existingById : undefined);
          if (!target) {
            const id = existingById ? mapped('category-slug', `${c.id}:${slug}`) : mappedId;
            target = { id, projectId, name: name.slice(0, 200), slug };
            bySlug.set(slug, target);
            created.push(target);
          }
          categoryIds.set(c.id, target.id);
        }
        const scope: VaultSnapshot = { ...s, categories: new Map([...s.categories, ...created.map(c => [c.id, c] as const)]) };

        // Entries: an entry is already present when its original ID is in this vault (restore into the
        // source vault) or a previous import of this file created it, wherever it was moved since.
        const targetIds = archive.entries.map(e => mapped('entry', e.id));
        const elsewhere = targetIds.length
          ? (await store.read({ projects: 'all', secrets: { ids: targetIds } })).secrets : new Map();
        const placed = new Map<string, string>();
        const secrets = [];
        const audit: AuditEvent[] = [];
        let skipped = 0;
        for (const [i, { id: source, categoryId: sourceCategory, payload, ...details }] of archive.entries.entries()) {
          const id = targetIds[i]!;
          if (s.secrets.get(source)?.projectId === projectId || s.secrets.has(id) || elsewhere.has(id)) { skipped++; continue; }
          const categoryId = sourceCategory ? categoryIds.get(sourceCategory) : undefined;
          if (!canCreateSecret(scope, userId, { projectId, categoryId })) throw new DomainError('FORBIDDEN');
          const value = { ...details, projectId, id, categoryId, createdBy: userId, updatedBy: userId, version: 1,
            envelopeRevision: 1, envelope: crypto.encryptSecret(id, payload) };
          secrets.push({ id, expected: null, value });
          audit.push(event('secret.created', id, { projectId, categoryId: categoryId ?? null, version: 1 }));
          placed.set(source, id);
        }

        let foldersSkipped = 0;
        if (archive.layout && permission.scope === 'personal' && placed.size) {
          const current = await layouts.read(userId);
          const folders = current.folders.map(f => ({ ...f, entries: [...f.entries] }));
          const assigned = new Set(folders.flatMap(f => f.entries));
          const known = new Set(folders.map(f => f.id));
          // Folder IDs are client-made, so an original ID is trusted only in the vault the file came from.
          const sameVault = archive.sourceId === projectId || archive.entries.some(e => s.secrets.get(e.id)?.projectId === projectId);
          for (const f of archive.layout.folders) {
            const entries = f.entries.filter(source => placed.has(source) && !assigned.has(placed.get(source)!));
            if (!entries.length) continue;
            // A folder restored into the vault it came from, or imported before, receives its missing entries.
            let folder = folders.find(existing => (sameVault && existing.id === f.id) || existing.id === mapped('folder', f.id));
            if (!folder) {
              if (folders.length >= MAX_FOLDERS) { foldersSkipped++; continue; }
              folder = { id: mapped('folder', f.id), name: f.name, entries: [] };
              folders.push(folder);
            }
            for (const source of entries) {
              const id = placed.get(source)!;
              // A restored entry takes the place of its deleted original wherever the layout still lists it.
              const holder = folders.find(candidate => candidate.entries.includes(source));
              if (holder) holder.entries[holder.entries.indexOf(source)] = id;
              else if (folder.entries.length < MAX_FOLDER_ENTRIES) folder.entries.push(id);
              else continue;
              assigned.add(id);
            }
          }
          const next = layoutBody.parse({ version: current.version, sort: current.version ? current.sort : archive.layout.sort, folders: folders.filter(f => known.has(f.id) || f.entries.length) });
          if (!await layouts.save(userId, current.version, next)) throw new DomainError('VERSION_CONFLICT');
        }
        await store.commit({
          categories: created, secrets,
          audit: [
            ...created.map(c => event('category.created', c.id, { projectId, slug: c.slug })),
            ...audit,
            event('backup.imported', projectId, { count: secrets.length }),
          ],
        });
        return { imported: secrets.length, skipped, ...(foldersSkipped ? { foldersSkipped } : {}) };
      });
    },
  };
}
