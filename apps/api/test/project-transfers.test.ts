import { describe, expect, it } from 'vitest';
import { PASSWORD, setup } from './helpers.js';

const THREE_DAYS = 3 * 24 * 60 * 60 * 1000;

async function world() {
  let time = Date.now();
  const t = await setup({ newUsersCanCreateProjects: true }, () => time);
  const root = await t.root();
  const olga = await t.onboard(root, 'olga');
  const dan = await t.onboard(root, 'dan');
  const outsider = await t.onboard(root, 'oleg');
  const projectId = (await t.call({ method: 'POST', url: '/projects', cookie: olga.cookie, payload: { name: 'Infra' } }))
    .json<{ id: string }>().id;
  expect((await t.call({ method: 'POST', url: `/projects/${projectId}/members`, cookie: olga.cookie,
    payload: { userId: dan.userId, role: 'dev' } })).statusCode).toBe(201);
  const url = `/projects/${projectId}/transfer`;
  const request = () => t.call({ method: 'POST', url: `/admin/projects/${projectId}/transfer`, cookie: root.cookie,
    payload: { userId: dan.userId } });
  const adminId = async () => (await t.store.read({ projects: [projectId] })).projectMembers
    .filter((member) => member.projectId === projectId && member.role === 'project_admin').map((member) => member.userId);
  const actions = async () => (await t.store.readAudit()).map((event) => event.action).filter((action) => action.startsWith('project.transfer'));
  return { ...t, root, olga, dan, outsider, projectId, url, request, adminId, actions, pass: (ms: number) => { time += ms; } };
}

describe('a super admin transfers a project after a delay', () => {
  it('shows the pending transfer to members only, and lets the project admin cancel it', async () => {
    const w = await world();
    try {
      expect((await w.call({ method: 'GET', url: w.url, cookie: w.dan.cookie })).json()).toEqual({ transfer: null });
      expect((await w.request()).statusCode).toBe(202);

      const seen = async (cookie: string) => (await w.call({ method: 'GET', url: w.url, cookie })).json();
      expect(await seen(w.olga.cookie)).toMatchObject({ transfer: { toName: 'dan', requestedByName: 'Root', canCancel: true } });
      expect(await seen(w.dan.cookie)).toMatchObject({ transfer: { toUserId: w.dan.userId, canCancel: false } });
      expect((await w.call({ method: 'GET', url: w.url, cookie: w.outsider.cookie })).statusCode).toBe(403);
      expect((await w.call({ method: 'DELETE', url: w.url, cookie: w.outsider.cookie })).statusCode).toBe(403);
      expect((await w.call({ method: 'DELETE', url: w.url, cookie: w.dan.cookie })).statusCode).toBe(403);

      expect((await w.call({ method: 'DELETE', url: w.url, cookie: w.olga.cookie })).statusCode).toBe(204);
      expect((await w.call({ method: 'DELETE', url: w.url, cookie: w.olga.cookie })).statusCode).toBe(404);
      w.pass(THREE_DAYS);
      expect(await w.completeTransfers()).toBe(0);
      expect(await w.adminId()).toEqual([w.olga.userId]);
      expect(await w.actions()).toEqual(['project.transfer_requested', 'project.transfer_cancelled']);
    } finally { await w.app.close(); }
  }, 30_000);

  it('completes when due, leaving one admin', async () => {
    const w = await world();
    try {
      await w.request();
      w.pass(THREE_DAYS);
      expect(await w.completeTransfers()).toBe(1);
      expect(await w.adminId()).toEqual([w.dan.userId]);
      expect(await w.actions()).toEqual(['project.transfer_requested', 'project.transferred']);
    } finally { await w.app.close(); }
  }, 30_000);

  it('drops a due transfer when its target left the project', async () => {
    const w = await world();
    try {
      await w.request();
      expect((await w.call({ method: 'DELETE', url: `/projects/${w.projectId}/members/${w.dan.userId}`,
        cookie: w.olga.cookie })).statusCode).toBe(204);
      w.pass(THREE_DAYS);
      expect(await w.completeTransfers()).toBe(0);
      expect(await w.adminId()).toEqual([w.olga.userId]);
      expect(await w.actions()).toEqual(['project.transfer_requested', 'project.transfer_cancelled']);
    } finally { await w.app.close(); }
  }, 30_000);

  it('is overridden by the project admin handing the project over themselves', async () => {
    const w = await world();
    try {
      expect((await w.call({ method: 'POST', url: `/projects/${w.projectId}/members`, cookie: w.olga.cookie,
        payload: { userId: w.outsider.userId, role: 'dev' } })).statusCode).toBe(201);
      await w.request();
      expect((await w.call({ method: 'POST', url: w.url, cookie: w.olga.cookie,
        payload: { userId: w.outsider.userId } })).statusCode).toBe(204);
      w.pass(THREE_DAYS);
      expect(await w.completeTransfers()).toBe(0);
      expect(await w.adminId()).toEqual([w.outsider.userId]);
    } finally { await w.app.close(); }
  }, 30_000);

  it('is refused to plain server admins', async () => {
    const w = await world();
    try {
      expect((await w.call({ method: 'PATCH', url: `/admin/users/${w.outsider.userId}/role`, cookie: w.root.cookie,
        payload: { systemRole: 'admin' } })).statusCode).toBe(200);
      const admin = await w.login('oleg@example.test', PASSWORD);
      expect((await w.call({ method: 'POST', url: `/admin/projects/${w.projectId}/transfer`, cookie: admin.cookie,
        payload: { userId: w.dan.userId } })).statusCode).toBe(403);
    } finally { await w.app.close(); }
  }, 30_000);
});
