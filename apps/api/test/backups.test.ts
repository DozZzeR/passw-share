import { afterEach, describe, expect, it, vi } from 'vitest';
import { PASSWORD, ROOT, setup } from './helpers.js';

afterEach(() => vi.unstubAllEnvs());

describe('portable backups', () => {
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
      const url = '/projects/' + source + '/backup/export';
      expect((await t.call({ method:'POST',url,cookie:root.cookie,payload:{password:ROOT.password} })).statusCode).toBe(403);
      expect((await t.call({ method:'POST',url,bearer:alice.bearer,payload:{password:'wrong'} })).statusCode).toBe(403);
      const response = await t.call({ method:'POST',url,bearer:alice.bearer,payload:{password:PASSWORD} });
      expect(response.statusCode).toBe(200);
      const archive = response.json();
      expect(archive.entries).toHaveLength(1);
      const restore = () => t.call({ method:'POST',url:'/projects/' + target + '/backup/import',bearer:bob.bearer,payload:{password:PASSWORD,archive} });
      expect((await restore()).json()).toEqual({imported:1});
      expect((await restore()).json()).toEqual({imported:0});
      const layout = (await t.call({method:'GET',url:'/me/personal-layout',bearer:bob.bearer})).json();
      expect(layout.folders).toHaveLength(1);
      const restored = layout.folders[0].entries[0];
      expect(restored).not.toBe(secret.id);
      expect((await t.call({method:'POST',url:'/secrets/' + restored + '/reveal',bearer:bob.bearer})).json()).toEqual({password:'sample archive password'});
      expect(JSON.stringify(await t.store.readAudit())).not.toContain('sample archive password');
    } finally { await t.app.close(); }
  });
  it('restricts project backups to web and server operations to authorized administrators', async () => {
    const t = await setup();
    try {
      const root = await t.root();
      const other = await t.onboard(root,'other');
      const project = (await t.call({method:'POST',url:'/projects',cookie:root.cookie,payload:{name:'Team'}})).json();
      const url = '/projects/' + project.id + '/backup/export';
      expect((await t.call({method:'POST',url,cookie:root.cookie,payload:{password:ROOT.password}})).statusCode).toBe(200);
      expect((await t.call({method:'POST',url,bearer:root.bearer,payload:{password:ROOT.password}})).statusCode).toBe(403);
      expect((await t.call({method:'POST',url,cookie:other.cookie,payload:{password:PASSWORD}})).statusCode).toBe(403);
      for (const action of ['backup','restore']) {
        const request = {method:'POST' as const,url:'/admin/server-backups/authorize',payload:{action}};
        expect((await t.call({...request,bearer:other.bearer})).statusCode).toBe(403);
        expect((await t.call({...request,bearer:root.bearer})).statusCode).toBe(204);
      }
    } finally { await t.app.close(); }
  });
});
