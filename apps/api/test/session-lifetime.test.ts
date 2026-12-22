import { describe, expect, it } from 'vitest';
import { ROOT, setup } from './helpers.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

describe('session lifetime', () => {
  it('keeps a web session while it is used and ends it after an idle hour', async () => {
    let clock = Date.now();
    const { call, root } = await setup({}, () => clock);
    const { cookie } = await root();
    for (let i = 0; i < 3; i += 1) {
      clock += 50 * MINUTE;
      expect((await call({ method: 'GET', url: '/me', cookie })).statusCode).toBe(200);
    }
    clock += 61 * MINUTE;
    expect((await call({ method: 'GET', url: '/me', cookie })).statusCode).toBe(401);
  }, 30_000);

  it('slides a client session by its refreshes, ends it after an idle week', async () => {
    let clock = Date.now();
    const { call, root } = await setup({}, () => clock);
    let { refreshToken } = await root();
    const refresh = () => call({ method: 'POST', url: '/auth/refresh', payload: { refreshToken } });
    for (let i = 0; i < 3; i += 1) {
      clock += 6 * DAY;
      const response = await refresh();
      expect(response.statusCode).toBe(200);
      refreshToken = response.json<{ refreshToken: string }>().refreshToken;
    }
    clock += 8 * DAY;
    expect((await refresh()).statusCode).toBe(401);
  }, 30_000);

  it('ends an active session at the absolute cap', async () => {
    let clock = Date.now();
    const { call, root } = await setup({}, () => clock);
    const client = await root();
    const { cookie } = client;
    let { refreshToken } = client;
    const login = await call({ method: 'POST', url: '/auth/login', payload: { email: ROOT.email, password: ROOT.password } });
    expect(login.headers['set-cookie']).toMatch(/Max-Age=7776000/);
    const refresh = () => call({ method: 'POST', url: '/auth/refresh', payload: { refreshToken } });
    for (let day = 6; day < 90; day += 6) {
      clock += 6 * DAY;
      const response = await refresh();
      expect(response.statusCode).toBe(200);
      refreshToken = response.json<{ refreshToken: string }>().refreshToken;
    }
    clock += 6 * DAY;
    expect((await refresh()).statusCode).toBe(401);
    expect((await call({ method: 'GET', url: '/me', cookie })).statusCode).toBe(401);
  }, 30_000);
});
