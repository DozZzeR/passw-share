import { KeyRing } from '@passw-share/core';
import { z } from 'zod';
import type { ApiConfig } from './config.js';

export interface BootstrapAdminConfig {
  email: string;
  name: string;
  password: string;
}

export type TrustProxySetting = boolean | number | string;
export type FastifyTrustProxy = boolean | string | ((address: string, hop: number) => boolean);

/**
 * Converts TRUST_PROXY into a Fastify trustProxy value.
 * `proxy-addr` numbers hops starting at 0 (0 = immediate peer), so N trusted hops is `hop < N`.
 */
export function toFastifyTrustProxy(setting: TrustProxySetting): FastifyTrustProxy {
  return typeof setting === 'number' ? (_address, hop) => hop < setting : setting;
}

export interface ServerEnv {
  host: string;
  port: number;
  databaseUrl: string;
  runMigrations: boolean;
  trustProxy: TrustProxySetting;
  keyRing: KeyRing;
  apiConfig: Partial<ApiConfig>;
  bootstrapAdmin?: BootstrapAdminConfig;
  /** Server-side limits so a stuck lock or query fails fast instead of pinning pool connections. */
  dbTimeouts: { statementMs: number; lockMs: number; idleInTransactionMs: number };
}

const blankToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const boolFlag = z.preprocess(
  blankToUndefined,
  z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
);

const trustProxySchema = z.string().trim().default('false').transform((value, ctx): TrustProxySetting => {
  if (value === 'false' || value === '') return false;
  if (value === 'true') return true;
  if (/^[1-9][0-9]*$/.test(value)) return Number.parseInt(value, 10);
  if (/^[0-9a-fA-F.:/,a-z,\s-]+$/.test(value)) return value;
  ctx.addIssue({ code: 'custom', message: 'invalid TRUST_PROXY setting' });
  return z.NEVER;
});

const baseEnvSchema = z.object({
  DATABASE_URL: z.string().trim().min(1).refine((url) => /^postgres(?:ql)?:\/\//.test(url), {
    message: 'must be a postgres:// or postgresql:// connection string',
  }),
  HOST: z.string().trim().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  KEK_ACTIVE_VERSION: z.coerce.number().int().positive(),
  ALLOWED_ORIGINS: z.preprocess(blankToUndefined, z.string().optional()),
  WEB_APP_URL: z.preprocess(blankToUndefined, z.url({ protocol: /^https?$/ }).refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return !url.username && !url.password && !url.search && !url.hash;
  }).optional()),
  SECURE_COOKIES: boolFlag,
  NEW_USERS_CAN_CREATE_PROJECTS: boolFlag,
  ALLOW_PERSONAL_VAULTS: boolFlag,
  RUN_MIGRATIONS: z.preprocess(
    blankToUndefined,
    z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
  ),
  TRUST_PROXY: trustProxySchema,
  DB_STATEMENT_TIMEOUT_MS: z.preprocess(blankToUndefined, z.coerce.number().int().min(0).default(15_000)),
  DB_LOCK_TIMEOUT_MS: z.preprocess(blankToUndefined, z.coerce.number().int().min(0).default(5_000)),
  BOOTSTRAP_ADMIN_EMAIL: z.preprocess(blankToUndefined, z.string().trim().email().optional()),
  BOOTSTRAP_ADMIN_NAME: z.preprocess(blankToUndefined, z.string().trim().min(1).max(200).optional()),
  BOOTSTRAP_ADMIN_PASSWORD: z.preprocess(blankToUndefined, z.string().min(12).max(1024).optional()),
});

const base64Pattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const MIN_DISTINCT_KEK_BYTES = 12;

function decodeKek(raw: string, varName: string): Buffer {
  const trimmed = raw.trim();
  let decoded: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    decoded = Buffer.from(trimmed, 'hex');
  } else if (base64Pattern.test(trimmed)) {
    decoded = Buffer.from(trimmed, 'base64');
  } else {
    throw new Error(`${varName} must be 64 hex chars or valid base64`);
  }
  if (decoded.length !== 32) {
    throw new Error(`${varName} must decode to exactly 32 bytes`);
  }
  // 32 random bytes virtually always hold 20+ distinct values; a handful means a placeholder
  // such as the all-zero key from .env.example or a repeated pattern typed by hand.
  if (new Set(decoded).size < MIN_DISTINCT_KEK_BYTES) {
    throw new Error(`${varName} looks like a placeholder, not a random key; generate one with: openssl rand -hex 32`);
  }
  return decoded;
}

function loadKeyRing(env: Readonly<Record<string, string | undefined>>, activeVersion: number): KeyRing {
  const keys: Record<number, Buffer> = {};
  for (const [name, value] of Object.entries(env)) {
    const match = /^KEK_V([1-9][0-9]*)$/.exec(name);
    if (!match || value === undefined || value.trim().length === 0) continue;
    const version = Number(match[1]);
    keys[version] = decodeKek(value, name);
  }
  if (!keys[activeVersion]) {
    throw new Error(`KEK_V${activeVersion} must be set because KEK_ACTIVE_VERSION=${activeVersion}`);
  }
  return new KeyRing(keys, activeVersion);
}

/** Parses and validates process environment into server settings and ApiConfig overrides. */
export function parseServerEnv(env: Readonly<Record<string, string | undefined>>): ServerEnv {
  const parsed = baseEnvSchema.parse(env);
  const keyRing = loadKeyRing(env, parsed.KEK_ACTIVE_VERSION);

  const apiConfig: Partial<ApiConfig> = {};
  if (parsed.WEB_APP_URL) apiConfig.webAppUrl = parsed.WEB_APP_URL;
  if (parsed.ALLOWED_ORIGINS !== undefined) {
    const origins = parsed.ALLOWED_ORIGINS.split(',').map((item) => item.trim()).filter(Boolean);
    if (origins.length === 0) throw new Error('ALLOWED_ORIGINS must contain at least one origin when set');
    apiConfig.allowedOrigins = origins;
  }
  if (parsed.SECURE_COOKIES !== undefined) {
    apiConfig.secureCookies = parsed.SECURE_COOKIES;
  }
  if (parsed.NEW_USERS_CAN_CREATE_PROJECTS !== undefined) {
    apiConfig.newUsersCanCreateProjects = parsed.NEW_USERS_CAN_CREATE_PROJECTS;
  }
  if (parsed.ALLOW_PERSONAL_VAULTS !== undefined) {
    apiConfig.allowPersonalVaults = parsed.ALLOW_PERSONAL_VAULTS;
  }

  const bootstrapCount = [
    parsed.BOOTSTRAP_ADMIN_EMAIL, parsed.BOOTSTRAP_ADMIN_NAME, parsed.BOOTSTRAP_ADMIN_PASSWORD,
  ].filter((value) => value !== undefined).length;
  if (bootstrapCount > 0 && bootstrapCount < 3) {
    throw new Error('BOOTSTRAP_ADMIN_EMAIL, BOOTSTRAP_ADMIN_NAME and BOOTSTRAP_ADMIN_PASSWORD must all be set together');
  }
  const bootstrapAdmin = bootstrapCount === 3 ? {
    email: parsed.BOOTSTRAP_ADMIN_EMAIL!,
    name: parsed.BOOTSTRAP_ADMIN_NAME!,
    password: parsed.BOOTSTRAP_ADMIN_PASSWORD!,
  } : undefined;

  return {
    host: parsed.HOST,
    port: parsed.PORT,
    databaseUrl: parsed.DATABASE_URL,
    runMigrations: parsed.RUN_MIGRATIONS,
    trustProxy: parsed.TRUST_PROXY,
    dbTimeouts: {
      statementMs: parsed.DB_STATEMENT_TIMEOUT_MS,
      lockMs: parsed.DB_LOCK_TIMEOUT_MS,
      idleInTransactionMs: Math.max(parsed.DB_STATEMENT_TIMEOUT_MS, 30_000),
    },
    keyRing,
    apiConfig,
    ...(bootstrapAdmin ? { bootstrapAdmin } : {}),
  };
}
