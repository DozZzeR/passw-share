import { InMemoryVaultStore, KeyRing, VaultService, createVaultCrypto } from '@passw-share/core';
import type { User } from '@passw-share/core';
import { Pool } from 'pg';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { expect } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AppDeps } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { PostgresRoleRequestStore } from '../src/db/postgres-role-request-store.js';
import { PostgresProjectTransferStore } from '../src/db/postgres-project-transfer-store.js';
import { MemoryProjectTransferStore, ProjectTransferService } from '../src/services/project-transfers.js';
import { PostgresVaultStore } from '../src/db/postgres-vault-store.js';
import { PostgresInviteStore } from '../src/db/postgres-auth-stores.js';
import { PostgresLoginGuardStore } from '../src/db/postgres-login-guard-store.js';
import { PostgresTotpStore } from '../src/db/postgres-totp-store.js';
import { MemoryLoginGuardStore } from '../src/services/login-guard.js';
import { MemoryTotpStore } from '../src/services/totp-store.js';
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

/**
 * PG_SUITE_URL=postgres://… runs every API test against PostgresVaultStore, each setup() in its own
 * throwaway schema, so the scoped SQL reads are checked by the same suite as the in-memory store.
 */
const PG_SUITE_URL = process.env.PG_SUITE_URL;
let schemaSeq = 0;

async function vaultStore(root: User) {
  if (!PG_SUITE_URL) return { pg: { loginGuard: new MemoryLoginGuardStore() }, store: new InMemoryVaultStore({ users: [root] }), transferStore: new MemoryProjectTransferStore(), totpStore: new MemoryTotpStore() };
  const schema = `t_${process.pid}_${Date.now()}_${schemaSeq += 1}`;
  const admin = new Pool({ connectionString: PG_SUITE_URL, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();
  const pool = new Pool({ connectionString: PG_SUITE_URL, options: `-c search_path=${schema}`, max: 20 });
  await runMigrations(pool);
  const store = new PostgresVaultStore(pool);
  await store.commit({ users: [root], audit: [] });
  return { store, pg: { invites: new PostgresInviteStore(pool, store), loginGuard: new PostgresLoginGuardStore(pool) }, roleRequests: new PostgresRoleRequestStore(pool), transferStore: new PostgresProjectTransferStore(pool), totpStore: new PostgresTotpStore(pool) };
}

export async function setup(config: Partial<ApiConfig> = {}, now?: () => number, logger?: AppDeps['logger']) {
  const { store, pg, roleRequests, transferStore, totpStore } = await vaultStore({
    id: ROOT.id, email: ROOT.email, name: 'Root', passwordHash: await hashPassword(ROOT.password),
    systemRole: 'super_admin', status: 'active',
  });
  const crypto = createVaultCrypto(new KeyRing({ 1: Buffer.alloc(32, 7) }, 1));
  const app = buildApp({
    store, crypto, totp: totpStore, transfers: transferStore, ...(roleRequests ? { roleRequests } : {}), ...pg, ...(now ? { now } : {}), ...(logger ? { logger } : {}),
    config: { allowedOrigins: [ORIGIN], secureCookies: false, ...config },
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

  /** What the server's timer runs. */
  const completeTransfers = () => new ProjectTransferService(new VaultService(store, crypto), transferStore, now).completeDue();
  const root = () => login(ROOT.email, ROOT.password);
  return { app, store, crypto, totpStore, call, login, invite, onboard, root, personalProject, createSecret, completeTransfers, loginGuard: pg.loginGuard };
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
