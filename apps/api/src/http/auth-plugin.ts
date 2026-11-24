import { DomainError } from '@passw-share/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ApiConfig } from '../config.js';
import type { AuthContext, AuthService } from '../services/auth-service.js';
import { readCookie } from './cookies.js';

export type AuthVia = 'cookie' | 'bearer';

export interface RequestAuth extends AuthContext {
  via: AuthVia;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: RequestAuth | null;
  }
}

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
export function registerAuth(app: FastifyInstance, auth: AuthService, config: ApiConfig): void {
  app.decorateRequest('auth', null);
  app.addHook('onRequest', async (request) => {
    const bearer = bearerToken(request);
    if (bearer !== undefined) {
      const context = bearer ? await auth.authenticate(bearer, 'access') : null;
      request.auth = context && { ...context, via: 'bearer' };
      return;
    }
    const cookie = readCookie(request.headers.cookie, config.cookieName);
    const context = cookie ? await auth.authenticate(cookie, 'cookie') : null;
    request.auth = context && { ...context, via: 'cookie' };
  });
}

export function requireAuth(request: FastifyRequest): RequestAuth {
  if (!request.auth) throw new DomainError('AUTHENTICATION_FAILED');
  return request.auth;
}
