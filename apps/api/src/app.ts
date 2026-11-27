import { VaultService } from '@passw-share/core';
import type { VaultCrypto, VaultStore } from '@passw-share/core';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import { resolveConfig } from './config.js';
import type { ApiConfig } from './config.js';
import { registerAuth } from './http/auth-plugin.js';
import { registerCsrf } from './http/csrf.js';
import { registerErrorHandler } from './http/error-handler.js';
import { auditRoutes } from './routes/audit.js';
import { authRoutes } from './routes/auth.js';
import { grantRoutes } from './routes/grants.js';
import { groupRoutes } from './routes/groups.js';
import { projectRoutes } from './routes/projects.js';
import { secretRoutes } from './routes/secrets.js';
import { userRoutes } from './routes/users.js';
import { workspaceRoutes } from './routes/workspaces.js';
import { AuditService } from './services/audit-service.js';
import type { AuditReader } from './services/audit-service.js';
import { AuthService } from './services/auth-service.js';
import type { ConnectCodeStore, InviteStore, SessionStore } from './services/auth-stores.js';
import { RateLimiter } from './services/rate-limiter.js';
import { SessionService } from './services/session-service.js';

export interface AppDeps {
  store: VaultStore & AuditReader;
  crypto: VaultCrypto;
  sessions?: SessionStore;
  invites?: InviteStore;
  connectCodes?: ConnectCodeStore;
  healthCheck?: () => Promise<void>;
  config?: Partial<ApiConfig>;
  now?: () => number;
  logger?: FastifyServerOptions['logger'];
  trustProxy?: FastifyServerOptions['trustProxy'];
}

/** Everything a route may use. Routes never see the store or any crypto module. */
export interface Services {
  config: ApiConfig;
  vault: VaultService;
  auth: AuthService;
  audit: AuditService;
  limiter: RateLimiter;
}

export type { ApiConfig } from './config.js';
export type { AuditReader } from './services/audit-service.js';
export type { ConnectCodeStore, InviteStore, SessionStore } from './services/auth-stores.js';

/** Builds a fully wired app without listening; callers decide whether to `listen()` or `inject()`. */
export function buildApp(deps: AppDeps): FastifyInstance {
  const config = resolveConfig(deps.config);
  const now = deps.now ?? Date.now;
  const vault = new VaultService(deps.store, deps.crypto);
  const limiter = new RateLimiter(now);
  const sessions = deps.sessions ?? new SessionService(config, now);
  const services: Services = {
    config, vault, limiter,
    auth: new AuthService(vault, sessions, limiter, config, now, deps.invites, deps.connectCodes),
    audit: new AuditService(vault, deps.store),
  };

  const app = Fastify({
    logger: deps.logger ?? false,
    bodyLimit: 64 * 1024,
    trustProxy: deps.trustProxy ?? false,
  });
  registerErrorHandler(app);
  registerAuth(app, services.auth, config);
  registerCsrf(app, config);
  app.addHook('onSend', async (_request, reply, payload) => {
    void reply.header('Cache-Control', 'no-store');
    return payload;
  });

  app.get('/health', async (_request, reply) => {
    try {
      await deps.healthCheck?.();
      return { status: 'ok' };
    } catch {
      return reply.status(503).send({ status: 'unavailable' });
    }
  });

  authRoutes(app, services);
  userRoutes(app, services);
  workspaceRoutes(app, services);
  projectRoutes(app, services);
  groupRoutes(app, services);
  secretRoutes(app, services);
  grantRoutes(app, services);
  auditRoutes(app, services);
  return app;
}
