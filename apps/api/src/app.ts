import { createBackupService } from './services/backup-service.js';
import { backupRoutes } from './routes/backups.js';
import { VaultService } from '@passw-share/core';
import type { VaultCrypto, VaultStore } from '@passw-share/core';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import { resolveConfig } from './config.js';
import type { ApiConfig } from './config.js';
import { registerAuth } from './http/auth-plugin.js';
import { registerCsrf } from './http/csrf.js';
import { registerErrorHandler } from './http/error-handler.js';
import { agentRoutes } from './routes/agents.js';
import { auditRoutes } from './routes/audit.js';
import { authRoutes } from './routes/auth.js';
import { grantRoutes } from './routes/grants.js';
import { projectRoutes } from './routes/projects.js';
import { secretRoutes } from './routes/secrets.js';
import { userRoutes } from './routes/users.js';
import { personalLayoutRoutes } from './routes/personal-layout.js';
import { MemoryLayoutStore } from './services/personal-layout.js';
import { MemoryRoleRequestStore, RoleRequestService } from './services/role-requests.js';
import type { RoleRequestStore } from './services/role-requests.js';
import { MemoryProjectTransferStore, ProjectTransferService } from './services/project-transfers.js';
import type { ProjectTransferStore } from './services/project-transfers.js';
import type { LayoutStore } from './services/personal-layout.js';
import { workspaceRoutes } from './routes/workspaces.js';
import { AgentService } from './services/agent-service.js';
import { InMemoryAgentStore } from './services/agent-stores.js';
import type { AgentStore } from './services/agent-stores.js';
import { AuditService } from './services/audit-service.js';
import type { AuditReader } from './services/audit-service.js';
import { LoginGuard, MemoryLoginGuardStore } from './services/login-guard.js';
import type { LoginGuardStore } from './services/login-guard.js';
import { AuthService } from './services/auth-service.js';
import type { ConnectCodeStore, InviteStore, SessionStore } from './services/auth-stores.js';
import type { RequestLimiter } from './services/rate-limiter.js';
import { RateLimiter } from './services/rate-limiter.js';
import type { RateLimitStore } from './services/rate-limiter.js';
import { SessionService } from './services/session-service.js';
import { TotpService } from './services/totp-service.js';
import { MemoryTotpStore } from './services/totp-store.js';
import type { TotpStore } from './services/totp-store.js';

export interface AppDeps {
  layouts?: LayoutStore;
  roleRequests?: RoleRequestStore;
  transfers?: ProjectTransferStore;
  store: VaultStore & AuditReader;
  crypto: VaultCrypto;
  limiter?: RequestLimiter;
  sessions?: SessionStore;
  invites?: InviteStore;
  connectCodes?: ConnectCodeStore;
  agents?: AgentStore;
  totp?: TotpStore;
  loginGuard?: LoginGuardStore;
  /** Shared counters (PostgreSQL) so limits hold across replicas; defaults to process memory. */
  rateLimits?: RateLimitStore;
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
  totp: TotpService;
  loginGuard: LoginGuard;
  agents: AgentService;
  audit: AuditService;
  limiter: RequestLimiter;
  roleRequests: RoleRequestService;
  transfers: ProjectTransferService;
}

export type { ApiConfig } from './config.js';
export type { AgentStore } from './services/agent-stores.js';
export type { TotpStore } from './services/totp-store.js';
export type { AuditReader } from './services/audit-service.js';
export type { RateLimitStore } from './services/rate-limiter.js';
export type { ConnectCodeStore, InviteStore, SessionStore } from './services/auth-stores.js';

/** Builds a fully wired app without listening; callers decide whether to `listen()` or `inject()`. */
/** Request lines keep the path only: a query names the sites people look up passwords for. */
function withoutQueryStrings(logger: NonNullable<FastifyServerOptions['logger']>): NonNullable<FastifyServerOptions['logger']> {
  if (logger === false) return false;
  const options = logger === true ? {} : logger;
  return {
    ...options,
    serializers: {
      ...options.serializers,
      req: (request) => ({
        method: request.method, url: request.url.split('?', 1)[0]!, host: request.host,
        remoteAddress: request.ip, remotePort: request.socket.remotePort ?? 0,
      }),
    },
  };
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const config = resolveConfig(deps.config);
  const now = deps.now ?? Date.now;
  const vault = new VaultService(deps.store, deps.crypto, { allowPersonalVaults: config.allowPersonalVaults });
  const limiter = deps.limiter ?? new RateLimiter(deps.rateLimits, now);
  const sessions = deps.sessions ?? new SessionService(config, now);
  const agentStore = deps.agents ?? new InMemoryAgentStore((event) => deps.store.commit({ audit: [event] }));
  const agents = new AgentService(vault, now, agentStore);
  const totp = new TotpService(vault, deps.totp ?? new MemoryTotpStore(), deps.crypto, limiter, config, now);
  const loginGuard = new LoginGuard(vault, deps.loginGuard ?? new MemoryLoginGuardStore(), config.loginLock, now);
  const auth = new AuthService(vault, sessions, limiter, config, totp, loginGuard, now, deps.invites, deps.connectCodes, {
    isAgentUser: (userId) => agents.isAgentUser(userId),
    onUserDisabled: (userId, epoch) => agents.revokeAllKeysForUser(userId, epoch),
  });
  const services: Services = {
    config, vault, limiter, auth, totp, loginGuard, agents,
    audit: new AuditService(vault, deps.store),
    roleRequests: new RoleRequestService(vault, deps.roleRequests ?? new MemoryRoleRequestStore(), () => deps.crypto.generateId(), now),
    transfers: new ProjectTransferService(vault, deps.transfers ?? new MemoryProjectTransferStore(), now),
  };

  const app = Fastify({
    logger: withoutQueryStrings(deps.logger ?? false),
    bodyLimit: 64 * 1024,
    trustProxy: deps.trustProxy ?? false,
  });
  registerErrorHandler(app);
  registerAuth(app, services.auth, services.agents, config);
  registerCsrf(app, config);
  app.addHook('onSend', async (_request, reply, payload) => {
    void reply.header('Cache-Control', 'no-store');
    return payload;
  });

  app.get('/server-info', async () => ({
    webAppUrl: config.webAppUrl ?? (config.allowedOrigins.length === 1 ? config.allowedOrigins[0] : null),
  }));

  app.get('/health', async (_request, reply) => {
    try {
      await deps.healthCheck?.();
      return { status: 'ok' };
    } catch {
      return reply.status(503).send({ status: 'unavailable' });
    }
  });

  authRoutes(app, services);
  agentRoutes(app, services);
  userRoutes(app, services);
  const layouts = deps.layouts ?? new MemoryLayoutStore();
  personalLayoutRoutes(app, layouts);
  backupRoutes(app, createBackupService(deps.store, deps.crypto, services, layouts));
  workspaceRoutes(app, services);
  projectRoutes(app, services);
  secretRoutes(app, services);
  grantRoutes(app, services);
  auditRoutes(app, services);
  return app;
}
