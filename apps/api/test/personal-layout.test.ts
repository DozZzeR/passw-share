import { expect, it } from 'vitest';
import { setup } from './helpers.js';

it('isolates layout per account and rejects stale or ambiguous folder assignments', async () => {
  const { root, onboard, call, app } = await setup();
  try {
    const admin = await root();
    const other = await onboard(admin, 'other');
    const url = '/me/personal-layout';
    const payload = { version: 0, sort: 'title-desc', folders: [{ id: 'a', name: 'Archives', entries: ['s1'] }] };
    expect((await call({ method: 'GET', url })).statusCode).toBe(401);
    expect((await call({ method: 'PUT', url, cookie: admin.cookie, payload })).statusCode).toBe(200);
    expect((await call({ method: 'GET', url, cookie: other.cookie })).json()).toEqual({ version: 0, sort: 'title-asc', folders: [] });
    expect((await call({ method: 'PUT', url, bearer: admin.bearer, payload })).statusCode).toBe(409);
    const duplicate = { ...payload, version: 1, folders: [...payload.folders, { id: 'b', name: 'Other', entries: ['s1'] }] };
    expect((await call({ method: 'PUT', url, bearer: admin.bearer, payload: duplicate })).statusCode).toBe(400);
    // Manual order: entries keep the order they are saved in.
    const manual = { version: 1, sort: 'manual', folders: [{ id: 'a', name: 'Archives', entries: ['s2', 's1'] }] };
    const saved = await call({ method: 'PUT', url, bearer: admin.bearer, payload: manual });
    expect(saved.json()).toMatchObject({ version: 2, sort: 'manual', folders: [{ entries: ['s2', 's1'] }] });
    expect((await call({ method: 'PUT', url, bearer: admin.bearer, payload: { ...manual, version: 2, sort: 'random' } })).statusCode).toBe(400);
  } finally {
    await app.close();
  }
}, 30_000);
