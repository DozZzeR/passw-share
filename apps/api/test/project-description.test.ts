import { expect, it } from 'vitest';
import { setup } from './helpers.js';

it('creates and edits a project description; owners only, personal vaults keep their name', async () => {
  const { call, root, onboard, app } = await setup({ newUsersCanCreateProjects: true });
  try {
    const admin = await root();
    const alice = await onboard(admin, 'alina');
    const bob = await onboard(admin, 'boris');
    const created = await call({ method: 'POST', url: '/projects', bearer: alice.bearer,
      payload: { name: 'Shop', description: '  Online shop accounts ' } });
    expect(created.statusCode).toBe(201);
    const shop = created.json<{ id: string; description?: string }>();
    expect(shop.description).toBe('Online shop accounts');

    const listed = await call({ method: 'GET', url: '/projects', bearer: alice.bearer });
    expect(listed.json<{ id: string; description?: string }[]>().find((p) => p.id === shop.id)?.description).toBe('Online shop accounts');

    const url = `/projects/${shop.id}`;
    expect((await call({ method: 'PATCH', url, bearer: bob.bearer, payload: { description: 'x' } })).statusCode).toBe(403);
    expect((await call({ method: 'PATCH', url, bearer: alice.bearer, payload: {} })).statusCode).toBe(400);
    expect((await call({ method: 'PATCH', url, bearer: alice.bearer, payload: { description: 'y'.repeat(501) } })).statusCode).toBe(400);
    const edited = await call({ method: 'PATCH', url, bearer: alice.bearer, payload: { name: 'Store', description: '' } });
    expect(edited.json()).toMatchObject({ id: shop.id, name: 'Store' });
    expect(edited.json<{ description?: string }>().description).toBeUndefined();

    const personal = (await call({ method: 'GET', url: '/projects', bearer: alice.bearer }))
      .json<{ id: string; isPersonal: boolean }[]>().find((p) => p.isPersonal)!;
    const own = `/projects/${personal.id}`;
    expect((await call({ method: 'PATCH', url: own, bearer: alice.bearer, payload: { description: 'Mine' } })).json())
      .toMatchObject({ description: 'Mine' });
    expect((await call({ method: 'PATCH', url: own, bearer: alice.bearer, payload: { name: 'Renamed' } })).statusCode).toBe(403);
    expect((await call({ method: 'PATCH', url: own, bearer: admin.bearer, payload: { description: 'Nope' } })).statusCode).toBe(403);
  } finally {
    await app.close();
  }
}, 30_000);
