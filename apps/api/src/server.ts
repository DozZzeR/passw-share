import { pathToFileURL } from 'node:url';
import { createVaultCrypto, DomainError, VaultService } from '@passw-share/core';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import { Pool } from 'pg';
import { buildApp } from './app.js';
import { PostgresLayoutStore } from './db/postgres-layout-store.js';
import { resolveConfig } from './config.js';
import { runMigrations } from './db/migrate.js';
import { PostgresRateLimiter } from './db/postgres-rate-limiter.js';
import { PostgresAgentStore } from './db/postgres-agent-store.js';
import { PostgresConnectCodeStore, PostgresInviteStore, PostgresSessionStore } from './db/postgres-auth-stores.js';
import { PostgresVaultStore } from './db/postgres-vault-store.js';
import { parseServerEnv, toFastifyTrustProxy } from './env.js';
import { hashPassword } from './security/auth-crypto.js';

export interface RunningServer {
  app: FastifyInstance;
  pool: Pool;
  address: string;
  close(): Promise<void>;
}

export interface StartServerOptions {
  env?: Readonly<Record<string, string | undefined>>;
  logger?: FastifyServerOptions['logger'];
}

/** Wires PostgreSQL stores, runs migrations, optionally bootstraps super_admin, and starts listening. */
export async function startServer(options: StartServerOptions = {}): Promise<RunningServer> {
  const settings = parseServerEnv(options.env ?? process.env);
  const pool = new Pool({ connectionString: settings.databaseUrl });
  let app: FastifyInstance | undefined;

  try {
    if (settings.runMigrations) await runMigrations(pool);

    const store = new PostgresVaultStore(pool);
    const crypto = createVaultCrypto(settings.keyRing);
    const config = resolveConfig(settings.apiConfig);
    const sessions = new PostgresSessionStore(pool, config);
    const invites = new PostgresInviteStore(pool, store);
    const connectCodes = new PostgresConnectCodeStore(pool);
    const agents = new PostgresAgentStore(pool);

    if (settings.bootstrapAdmin) {
      const vault = new VaultService(store, crypto);
      const passwordHash = await hashPassword(settings.bootstrapAdmin.password);
      try {
        await vault.bootstrapSuperAdmin({
          email: settings.bootstrapAdmin.email,
          name: settings.bootstrapAdmin.name,
          passwordHash,
        });
      } catch (error) {
        if (!(error instanceof DomainError && error.code === 'CONFLICT')) throw error;
      }
    }

    app = buildApp({
      layouts: new PostgresLayoutStore(pool),
      store, crypto, sessions, invites, connectCodes, agents, limiter: new PostgresRateLimiter(pool), config: settings.apiConfig,
      healthCheck: () => store.ping(),
      logger: options.logger ?? true,
      trustProxy: toFastifyTrustProxy(settings.trustProxy),
    });
    const address = await app.listen({ host: settings.host, port: settings.port });

    let closing: Promise<void> | undefined;
    const close = () => {
      closing ??= (async () => {
        await app?.close();
        await pool.end();
      })();
      return closing;
    };

    return { app, pool, address, close };
  } catch (error) {
    await app?.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
    throw error;
  }
}

const isEntrypoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  const server = await startServer();
  const shutdown = (signal: string) => {
    server.app.log.info({ signal }, 'shutting down');
    void server.close().finally(() => process.exit(0));
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}
