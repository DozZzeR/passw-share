import { DomainError } from '@passw-share/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ApiConfig } from '../config.js';
import { readCookie } from './cookies.js';

const mutating = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

function requestOrigin(request: FastifyRequest): string | undefined {
  const { origin, referer } = request.headers;
  if (typeof origin === 'string') return origin === 'null' ? undefined : origin;
  if (typeof referer !== 'string') return undefined;
  try {
    return new URL(referer).origin;
  } catch {
    return undefined;
  }
}

/**
 * Cookie-borne mutations must come from an allowed Origin (or Referer origin).
 * Bearer-authenticated requests are not ambient credentials and skip the check.
 */
export function registerCsrf(app: FastifyInstance, config: ApiConfig): void {
  const allowed = new Set(config.allowedOrigins);
  app.addHook('preHandler', async (request) => {
    if (!mutating.has(request.method) || request.headers.authorization !== undefined) return;
    if (!readCookie(request.headers.cookie, config.cookieName)) return;
    const origin = requestOrigin(request);
    if (!origin || !allowed.has(origin)) throw new DomainError('FORBIDDEN');
  });
}
