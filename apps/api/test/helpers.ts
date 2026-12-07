import { InMemoryVaultStore, KeyRing, createVaultCrypto } from '@passw-share/core';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { expect } from 'vitest';
import { buildApp } from '../src/app.js';
import type { ApiConfig } from '../src/config.js';
import { hashPassword } from '../src/security/auth-crypto.js';

export const ORIGIN = 'https://vault.example.test';
export const FOREIGN = 'https://evil.example.test';
export const ROOT = { id: 'root', email: 'root@example.test', password: 'root-password-123' };
export const PASSWORD = 'correct-horse-battery';

export interface Call {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  url: string;
  cookie?: string;
  bearer?: string;
  payload?: unknown;
  origin?: string | null;
}

export interface Client {
  userId: string;
  cookie: string;
  bearer: string;
  refreshToken: string;
}

export async function setup(config: Partial<ApiConfig> = {}) {
  const store = new InMemoryVaultStore({
    users: [{
      id: ROOT.id, email: ROOT.email, name: 'Root', passwordHash: await hashPassword(ROOT.password),
      systemRole: 'super_admin', status: 'active',
    }],
  });
  const crypto = createVaultCrypto(new KeyRing({ 1: Buffer.alloc(32, 7) }, 1));
  const app = buildApp({
    store, crypto, config: { allowedOrigins: [ORIGIN], secureCookies: false, ...config },
  });

  /** Cookie mutations default to the allowed Origin; pass `origin: null` to omit it. */
  function call({ method, url, cookie, bearer, payload, origin }: Call): Promise<LightMyRequestResponse> {
    const headers: Record<string, string> = {};
    if (cookie) headers.cookie = cookie;
    if (bearer) headers.authorization = `Bearer ${bearer}`;
    const resolvedOrigin = origin === undefined ? (cookie ? ORIGIN : undefined) : origin;
    if (resolvedOrigin) headers.origin = resolvedOrigin;
    return app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
  }

  async function login(email: string, password: string): Promise<Client & { userId: string }> {
    // Web logins get only a cookie and extension logins only tokens, so a test client holds one of each.
    const web = await call({ method: 'POST', url: '/auth/login', payload: { email, password, clientType: 'web' } });
    expect(web.statusCode).toBe(200);
    const response = await call({ method: 'POST', url: '/auth/login', payload: { email, password, clientType: 'extension' } });
    expect(response.statusCode).toBe(200);
    expect(response.headers['set-cookie']).toBeUndefined();
    const body = response.json<{ user: { id: string }; accessToken: string; refreshToken: string }>();
    return { userId: body.user.id, cookie: cookieFrom(web), bearer: body.accessToken, refreshToken: body.refreshToken };
  }

  async function invite(admin: Client, email: string): Promise<string> {
    const response = await call({ method: 'POST', url: '/auth/invitations', cookie: admin.cookie, payload: { email } });
    expect(response.statusCode).toBe(201);
    return response.json<{ inviteToken: string }>().inviteToken;
  }

  async function onboard(admin: Client, name: string): Promise<Client> {
    const email = `${name}@example.test`;
    const inviteToken = await invite(admin, email);
    const registered = await call({ method: 'POST', url: '/auth/register', payload: { inviteToken, name, password: PASSWORD } });
    expect(registered.statusCode).toBe(201);
    return login(email, PASSWORD);
  }

  async function personalProject(client: Client): Promise<string> {
    const response = await call({ method: 'GET', url: '/projects', bearer: client.bearer });
    const project = response.json<{ id: string; isPersonal: boolean }[]>().find((candidate) => candidate.isPersonal);
    if (!project) throw new Error('personal project missing');
    return project.id;
  }

  async function createSecret(client: Client, projectId: string, password = 'p@ss-marker-42') {
    const response = await call({
      method: 'POST', url: '/secrets', bearer: client.bearer,
      payload: { projectId, title: 'Mail', url: 'https://mail.example.test/login', domain: 'mail.example.test', username: 'ops', payload: { password } },
    });
    expect(response.statusCode).toBe(201);
    return response.json<{ id: string; version: number }>();
  }

  const root = () => login(ROOT.email, ROOT.password);
  return { app, store, call, login, invite, onboard, root, personalProject, createSecret };
}

export function cookieFrom(response: LightMyRequestResponse): string {
  const header = response.headers['set-cookie'];
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) throw new Error('no cookie set');
  return value.split(';')[0] ?? '';
}

/** A fresh random 32-byte KEK as hex (tests may not import node:crypto, see .critic.json). */
export function randomKekHex(): string {
  return Buffer.from(Array.from({ length: 32 }, () => Math.floor(Math.random() * 256))).toString('hex');
}

export function statuses(responses: readonly LightMyRequestResponse[]): number[] {
  return responses.map((response) => response.statusCode).sort();
}

export type TestApp = FastifyInstance;
