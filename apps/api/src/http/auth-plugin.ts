import { DomainError } from '@passw-share/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ApiConfig } from '../config.js';
import { AGENT_KEY_PREFIX } from '../services/agent-service.js';
import type { AgentAuthContext, AgentService } from '../services/agent-service.js';
import type { AuthContext, AuthService } from '../services/auth-service.js';
import { readCookie } from './cookies.js';

export type AuthVia = 'cookie' | 'bearer' | 'agent_key';

export interface HumanRequestAuth extends AuthContext {
  via: 'cookie' | 'bearer';
}

export interface AgentRequestAuth extends AgentAuthContext {
  via: 'agent_key';
}

export type RequestAuth = HumanRequestAuth | AgentRequestAuth;

declare module 'fastify' {
  interface FastifyRequest {
    auth: RequestAuth | null;
  }
}

/**
 * Default-deny route whitelist for AI agent API keys (`pws_ag_...`).
 * Enforced in `preHandler` before any route handler runs so agent keys can never
 * invoke mutations, sharing/grant routes, auth routes, or admin endpoints.
 */
const AGENT_ALLOWED_ROUTES = new Set<string>([
  'GET /me',
  'GET /projects',
  'GET /projects/:id/categories',
  'GET /secrets',
  'POST /secrets/:id/reveal',
]);

function bearerToken(request: FastifyRequest): string | undefined {
  const header = request.headers.authorization;
  if (header === undefined) return undefined;
  const match = /^Bearer ([A-Za-z0-9_-]{16,256})$/.exec(header);
  return match?.[1] ?? '';
}

/**
 * Resolves credentials on every request. An Authorization header takes precedence over the
 * cookie; a present-but-invalid bearer never falls back to the cookie.
 */
export function registerAuth(
  app: FastifyInstance,
  auth: AuthService,
  agents: AgentService,
  config: ApiConfig,
): void {
  app.decorateRequest('auth', null);
  app.addHook('onRequest', async (request) => {
    const bearer = bearerToken(request);
    if (bearer !== undefined) {
      if (bearer.startsWith(AGENT_KEY_PREFIX)) {
        const agentContext = await agents.authenticateKey(bearer);
        request.auth = agentContext && { ...agentContext, via: 'agent_key' };
        return;
      }
      const context = bearer ? await auth.authenticate(bearer, 'access') : null;
      request.auth = context && { ...context, via: 'bearer' };
      return;
    }
    const cookie = readCookie(request.headers.cookie, config.cookieName);
    const context = cookie ? await auth.authenticate(cookie, 'cookie') : null;
    request.auth = context && { ...context, via: 'cookie' };
  });

  app.addHook('preHandler', async (request) => {
    if (request.auth?.via !== 'agent_key') return;
    const routePattern = request.routeOptions?.url ?? '';
    const key = `${request.method} ${routePattern}`;
    if (!AGENT_ALLOWED_ROUTES.has(key)) {
      throw new DomainError('FORBIDDEN');
    }
  });
}

export function requireAuth(request: FastifyRequest): RequestAuth {
  if (!request.auth) throw new DomainError('AUTHENTICATION_FAILED');
  return request.auth;
}

export function requireHumanAuth(request: FastifyRequest): HumanRequestAuth {
  const auth = requireAuth(request);
  if (auth.via === 'agent_key') throw new DomainError('FORBIDDEN');
  return auth;
}
