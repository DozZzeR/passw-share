import { afterEach, describe, expect, it, vi } from 'vitest';
import { totpCode } from '../src/security/auth-crypto.js';
import { PASSWORD, ROOT, setup } from './helpers.js';

afterEach(() => vi.unstubAllEnvs());

type T = Awaited<ReturnType<typeof setup>>;
type C = { cookie: string; bearer: string; userId: string };

const exportVia = (t: T, c: C, projectId: string, password = PASSWORD, via: 'cookie' | 'bearer' = 'cookie') =>
  t.call({ method: 'POST', url: `/projects/${projectId}/backup/export`, [via]: c[via], payload: { password } });
const importVia = (t: T, c: C, projectId: string, archive: unknown, password = PASSWORD, via: 'cookie' | 'bearer' = 'cookie') =>
  t.call({ method: 'POST', url: `/projects/${projectId}/backup/import`, [via]: c[via], payload: { password, archive } });

async function teamProject(t: T, root: C, members: [C, string][]) {
  const project = (await t.call({ method: 'POST', url: '/projects', cookie: root.cookie, payload: { name: 'Team' } })).json<{ id: string }>();
  for (const [member, role] of members) {
    expect((await t.call({ method: 'POST', url: `/projects/${project.id}/members`, cookie: root.cookie,
      payload: { userId: member.userId, role } })).statusCode).toBe(201);
  }
  return project.id;
}

describe('portable backups', { timeout: 30_000 }, () => {
  it('isolates Personal, transfers folders and secrets across accounts and imports a file once', async () => {
    const t = await setup();
    try {
      const root = await t.root();
      const alice = await t.onboard(root,'alice');
      const bob = await t.onboard(root,'bob');
      const source = await t.personalProject(alice);
      const target = await t.personalProject(bob);
      const secret = await t.createSecret(alice,source,'sample archive password');
      await t.call({ method: 'PUT', url: '/me/personal-layout', bearer: alice.bearer,
        payload: { version: 0, sort: 'title-desc', folders: [{ id:'f', name:'Work', entries:[secret.id] }] } });
      expect((await exportVia(t, root, source, ROOT.password)).statusCode).toBe(403);
      expect((await exportVia(t, alice, source, 'wrong', 'bearer')).statusCode).toBe(403);
      const response = await exportVia(t, alice, source, PASSWORD, 'bearer');
      expect(response.statusCode).toBe(200);
      const archive = response.json();
      expect(archive.entries).toHaveLength(1);
      const restore = () => importVia(t, bob, target, archive, PASSWORD, 'bearer');
      expect((await restore()).json()).toEqual({ imported: 1, skipped: 0 });
      expect((await restore()).json()).toEqual({ imported: 0, skipped: 1 });
      const layout = (await t.call({method:'GET',url:'/me/personal-layout',bearer:bob.bearer})).json();
      expect(layout.folders).toHaveLength(1);
      const restored = layout.folders[0].entries[0];
      expect(restored).not.toBe(secret.id);
      expect((await t.call({method:'POST',url:'/secrets/' + restored + '/reveal',bearer:bob.bearer})).json()).toEqual({password:'sample archive password',url:'https://mail.example.test/login'});
      const audit = JSON.stringify(await t.store.readAudit());
      expect(audit).not.toContain('sample archive password');
      expect(audit).toContain('secret.created');
    } finally { await t.app.close(); }
  });

  it('asks for a two-factor code on export and import when the account has one', async () => {
    let time = 1_800_000_000_000;
    const t = await setup({}, () => time);
    try {
      const root = await t.root();
      const project = await teamProject(t, root, []);
      const post = (url: string, payload: unknown) => t.call({ method: 'POST', url, cookie: root.cookie, payload });
      const { secret } = (await post('/me/totp/setup', { password: ROOT.password })).json<{ secret: string }>();
      const nextCode = () => totpCode(secret, Math.floor((time += 30_000) / 30_000));
      expect((await post('/me/totp/enable', { code: nextCode() })).statusCode).toBe(200);

      const path = `/projects/${project}/backup`;
      expect((await post(`${path}/export`, { password: ROOT.password })).json()).toEqual({ error: 'TOTP_REQUIRED' });
      const exported = await post(`${path}/export`, { password: ROOT.password, code: nextCode() });
      expect(exported.statusCode).toBe(200);
      const body = { password: ROOT.password, archive: exported.json<unknown>() };
      expect((await post(`${path}/import`, body)).json()).toEqual({ error: 'TOTP_REQUIRED' });
      expect((await post(`${path}/import`, { ...body, code: nextCode() })).statusCode).toBe(200);
    } finally { await t.app.close(); }
  });

  it('imports successive exports of one vault without duplicating what an earlier one brought', async () => {
    const t = await setup();
    try {
      const root = await t.root();
      const alice = await t.onboard(root, 'alice');
      const bob = await t.onboard(root, 'bob');
      const source = await t.personalProject(alice);
      const target = await t.personalProject(bob);
      await t.createSecret(alice, source, 'first snapshot password');
      const monday = (await exportVia(t, alice, source, PASSWORD, 'bearer')).json();
      await t.createSecret(alice, source, 'added before second snapshot');
      const tuesday = (await exportVia(t, alice, source, PASSWORD, 'bearer')).json();
      expect(tuesday.archiveId).not.toBe(monday.archiveId);
      expect(tuesday.sourceId).toBe(source);
      expect((await importVia(t, bob, target, monday, PASSWORD, 'bearer')).json()).toEqual({ imported: 1, skipped: 0 });
      expect((await importVia(t, bob, target, tuesday, PASSWORD, 'bearer')).json()).toEqual({ imported: 1, skipped: 1 });
      // Archives made before sourceId existed still import (keyed by their archiveId as before).
      const legacy = { ...tuesday };
      delete legacy.sourceId;
      expect((await importVia(t, bob, target, { ...legacy, archiveId: '6f1d3c55-5d3f-4b8e-9d0e-0a6a3c2f9b12' },
        PASSWORD, 'bearer')).statusCode).toBe(200);
    } finally { await t.app.close(); }
  });

  it('restores only missing entries into the source vault and puts them back in their folder', async () => {
    const t = await setup();
    try {
      const root = await t.root();
      const alice = await t.onboard(root, 'alice');
      const personal = await t.personalProject(alice);
      const kept = await t.createSecret(alice, personal, 'kept-marker');
      const lost = await t.createSecret(alice, personal, 'lost-marker');
      await t.call({ method: 'PUT', url: '/me/personal-layout', bearer: alice.bearer,
        payload: { version: 0, sort: 'title-asc', folders: [{ id: 'f', name: 'Work', entries: [kept.id, lost.id] }] } });
      const archive = (await exportVia(t, alice, personal)).json();
      expect((await t.call({ method: 'DELETE', url: `/secrets/${lost.id}?expectedVersion=${lost.version}`, bearer: alice.bearer })).statusCode).toBe(204);
      expect((await importVia(t, alice, personal, archive)).json()).toEqual({ imported: 1, skipped: 1 });
      const listed = (await t.call({ method: 'GET', url: `/secrets?projectId=${personal}`, bearer: alice.bearer })).json<{ id: string }[]>();
      expect(listed).toHaveLength(2);
      const layout = (await t.call({ method: 'GET', url: '/me/personal-layout', bearer: alice.bearer })).json();
      expect(layout.folders).toHaveLength(1);
      expect(layout.folders[0].entries).toHaveLength(2);
      expect((await importVia(t, alice, personal, archive)).json()).toEqual({ imported: 0, skipped: 2 });
    } finally { await t.app.close(); }
  });

  it('skips entries a previous import created after they were moved, and leaves out folders over the limit', async () => {
    const t = await setup();
    try {
      const root = await t.root();
      const alice = await t.onboard(root, 'alice');
      const bob = await t.onboard(root, 'bob');
      const source = await t.personalProject(alice);
      const target = await t.personalProject(bob);
      const secret = await t.createSecret(alice, source, 'moved-marker');
      await t.call({ method: 'PUT', url: '/me/personal-layout', bearer: alice.bearer,
        payload: { version: 0, sort: 'title-asc', folders: [{ id: 'f', name: 'Work', entries: [secret.id] }] } });
      const archive = (await exportVia(t, alice, source)).json();
      const full = Array.from({ length: 100 }, (_, i) => ({ id: 'own' + i, name: 'Own ' + i, entries: [] }));
      expect((await t.call({ method: 'PUT', url: '/me/personal-layout', bearer: bob.bearer,
        payload: { version: 0, sort: 'title-asc', folders: full } })).statusCode).toBe(200);
      expect((await importVia(t, bob, target, archive)).json()).toEqual({ imported: 1, skipped: 0, foldersSkipped: 1 });
      const team = await teamProject(t, root, [[bob, 'lead']]);
      expect((await t.call({ method: 'POST', url: `/projects/${team}/transfer`, cookie: root.cookie,
        payload: { userId: bob.userId } })).statusCode).toBe(204);
      const imported = (await t.call({ method: 'GET', url: `/secrets?projectId=${target}`, bearer: bob.bearer })).json<{ id: string; version: number }[]>()[0]!;
      expect((await t.call({ method: 'POST', url: `/secrets/${imported.id}/move`, bearer: bob.bearer,
        payload: { expectedVersion: imported.version, targetProjectId: team } })).statusCode).toBe(200);
      expect((await importVia(t, bob, target, archive)).json()).toEqual({ imported: 0, skipped: 1 });
    } finally { await t.app.close(); }
  });

  it('grants project export and import only to the current project admin', async () => {
    const t = await setup();
    try {
      const root = await t.root();
      const bob = await t.onboard(root, 'bob');
      const carol = await t.onboard(root, 'carol');
      const outsider = await t.onboard(root, 'dave');
      const project = await teamProject(t, root, [[bob, 'lead'], [carol, 'viewer']]);
      await t.createSecret(root, project, 'team-marker');
      const archive = (await exportVia(t, root, project, ROOT.password)).json();
      expect(archive.scope).toBe('project');
      expect((await exportVia(t, root, project, ROOT.password, 'bearer')).statusCode).toBe(403);

      const rights = (c: C) => t.call({ method: 'GET', url: `/projects/${project}/backup`, cookie: c.cookie });
      for (const c of [bob, carol, outsider]) {
        expect((await rights(c)).statusCode).toBe(403);
        expect((await exportVia(t, c, project)).statusCode).toBe(403);
        expect((await importVia(t, c, project, archive)).statusCode).toBe(403);
      }

      // Both rights move with the project; the creator keeps neither.
      expect((await t.call({ method: 'POST', url: `/projects/${project}/transfer`, cookie: root.cookie,
        payload: { userId: bob.userId } })).statusCode).toBe(204);
      expect((await rights(bob)).json()).toEqual({ export: true, import: true, scope: 'project' });
      expect((await exportVia(t, bob, project)).statusCode).toBe(200);
      expect((await importVia(t, bob, project, archive)).json()).toEqual({ imported: 0, skipped: 1 });
      expect((await exportVia(t, root, project, ROOT.password)).statusCode).toBe(403);
      expect((await importVia(t, root, project, archive, ROOT.password)).statusCode).toBe(403);
    } finally { await t.app.close(); }
  });

  it('matches project categories by normalized slug and refuses a Personal archive in a project', async () => {
    const t = await setup();
    try {
      const root = await t.root();
      const alice = await t.onboard(root, 'alice');
      const project = await teamProject(t, root, []);
      const existing = (await t.call({ method: 'POST', url: `/projects/${project}/categories`, cookie: root.cookie,
        payload: { name: 'Foo Bar' } })).json<{ id: string; slug: string }>();
      expect(existing.slug).toBe('foo-bar');
      const archive = { version: 1, archiveId: '6f1d3c55-5d3f-4b8e-9d0e-0a6a3c2f9b11', scope: 'project',
        categories: [{ id: 'c1', name: ' Foo Bar ', slug: 'Foo Bar' }, { id: 'c2', name: 'Ops', slug: 'OPS' }],
        entries: [{ id: 'e1', title: 'One', categoryId: 'c1', payload: { password: 'one-marker' } },
          { id: 'e2', title: 'Two', categoryId: 'c2', payload: { password: 'two-marker' } }] };
      expect((await importVia(t, root, project, archive, ROOT.password)).json()).toEqual({ imported: 2, skipped: 0 });
      const categories = (await t.call({ method: 'GET', url: `/projects/${project}/categories`, cookie: root.cookie })).json<{ id: string; slug: string }[]>();
      expect(categories.map(c => c.slug).sort()).toEqual(['foo-bar', 'ops']);
      const listed = (await t.call({ method: 'GET', url: `/secrets?projectId=${project}`, cookie: root.cookie })).json<{ title: string; categoryId?: string }[]>();
      expect(listed.find(s => s.title === 'One')?.categoryId).toBe(existing.id);

      const personal = await t.personalProject(alice);
      await t.createSecret(alice, personal, 'alice-marker');
      const personalArchive = (await exportVia(t, alice, personal)).json();
      expect((await importVia(t, root, project, personalArchive, ROOT.password)).statusCode).toBe(400);
    } finally { await t.app.close(); }
  });

  it('restricts server operations to authorized administrators', async () => {
    const t = await setup();
    try {
      const root = await t.root();
      const other = await t.onboard(root,'other');
      for (const action of ['backup','restore']) {
        const request = {method:'POST' as const,url:'/admin/server-backups/authorize',payload:{action}};
        expect((await t.call({...request,bearer:other.bearer})).statusCode).toBe(403);
        expect((await t.call({...request,bearer:root.bearer})).statusCode).toBe(204);
      }
      // A plain server admin needs a delegation entry, separately for backup and restore.
      const user = (await t.store.read({ projects: [] })).users.get(other.userId)!;
      await t.store.commit({ users: [{ ...user, systemRole: 'admin' }], audit: [] });
      const authorize = (action: string) => t.call({ method: 'POST', url: '/admin/server-backups/authorize', bearer: other.bearer, payload: { action } });
      expect((await authorize('backup')).statusCode).toBe(403);
      vi.stubEnv('SERVER_BACKUP_ADMINS', other.userId);
      expect((await authorize('backup')).statusCode).toBe(204);
      expect((await authorize('restore')).statusCode).toBe(403);
      vi.unstubAllEnvs();
      vi.stubEnv('SERVER_RESTORE_ADMINS', other.userId);
      expect((await authorize('restore')).statusCode).toBe(204);
      expect((await authorize('backup')).statusCode).toBe(403);
    } finally { await t.app.close(); }
  });

  it('rejects unauthorized import pre-parsing and keeps category restore non-destructive on long/reused slugs', async () => {
    const t = await setup();
    try {
      const root = await t.root();
      const outsider = await t.onboard(root, 'outsider');
      const project = await teamProject(t, root, []);

      // Unauthorized caller gets 403 before schema validation even on malformed payload.
      expect((await t.call({ method: 'POST', url: `/projects/${project}/backup/import`, cookie: outsider.cookie, payload: { bad: true } })).statusCode).toBe(403);

      // Long names sharing the first 64 slug chars deduplicate cleanly without 500.
      const prefix = 'a'.repeat(64);
      const archiveId = '11111111-2222-4333-8444-555555555555';
      const archive1 = {
        version: 1, archiveId, scope: 'project',
        categories: [
          { id: 'c1', name: prefix + '-first', slug: '---' },
          { id: 'c2', name: prefix + '-second', slug: '----' },
        ],
        entries: [{ id: 'e1', title: 'S1', categoryId: 'c1', payload: { password: 'p1' } }],
      };
      expect((await importVia(t, root, project, archive1, ROOT.password)).json()).toEqual({ imported: 1, skipped: 0 });

      // Re-importing same archiveId + c1 with a different slug must not overwrite the existing category.
      const archive2 = {
        version: 1, archiveId, scope: 'project',
        categories: [{ id: 'c1', name: 'Renamed', slug: 'renamed' }],
        entries: [{ id: 'e2', title: 'S2', categoryId: 'c1', payload: { password: 'p2' } }],
      };
      expect((await importVia(t, root, project, archive2, ROOT.password)).json()).toEqual({ imported: 1, skipped: 0 });
      const cats = (await t.call({ method: 'GET', url: `/projects/${project}/categories`, cookie: root.cookie })).json<{ slug: string }[]>();
      expect(cats.map(c => c.slug)).toEqual([prefix]);
    } finally { await t.app.close(); }
  });
});
