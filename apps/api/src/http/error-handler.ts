import { DomainError } from '@passw-share/core';
import type { DomainErrorCode } from '@passw-share/core';
import type { FastifyError, FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { RateLimitedError } from '../services/rate-limiter.js';

const statusByCode: Partial<Record<DomainErrorCode, number>> = {
  INVALID_INPUT: 400,
  AUTHENTICATION_FAILED: 401,
  FORBIDDEN: 403,
  // 403, not 401: a signed-in client must not drop its session over a missing or mistyped code.
  TOTP_REQUIRED: 403,
  TOTP_INVALID: 403,
  NOT_FOUND: 404,
  VERSION_CONFLICT: 409,
  DUPLICATE_EMAIL: 409,
  CONFLICT: 409,
};

interface ErrorBody {
  error: string;
  issues?: { path: string; code: string }[];
}

export function mapError(error: unknown): { status: number; body: ErrorBody; retryAfter?: number } {
  if (error instanceof RateLimitedError) {
    return { status: 429, body: { error: 'RATE_LIMITED' }, retryAfter: error.retryAfterSeconds };
  }
  const pgCode = (error as { code?: unknown } | null)?.code;
  if (pgCode === '55P03' || pgCode === '57014') {
    // lock_timeout / statement_timeout: the database is busy, the request is safe to retry.
    return { status: 503, body: { error: 'BUSY' }, retryAfter: 1 };
  }
  if (error instanceof ZodError) {
    // Only paths and issue codes: submitted values (passwords, tokens) are never echoed.
    const issues = error.issues.map(({ path, code }) => ({ path: path.join('.'), code }));
    return { status: 400, body: { error: 'INVALID_INPUT', issues } };
  }
  if (error instanceof DomainError) {
    const status = statusByCode[error.code];
    if (status) return { status, body: { error: error.code } };
    return { status: 500, body: { error: 'INTERNAL_ERROR' } };
  }
  const statusCode = (error as Partial<FastifyError> | null)?.statusCode;
  if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
    return { status: statusCode, body: { error: statusCode === 415 ? 'UNSUPPORTED_MEDIA_TYPE' : 'BAD_REQUEST' } };
  }
  return { status: 500, body: { error: 'INTERNAL_ERROR' } };
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler(async (error, request, reply) => {
    const { status, body, retryAfter } = mapError(error);
    if (status >= 500) request.log.error({ err: { name: (error as Error).name } }, 'request failed');
    if (retryAfter !== undefined) void reply.header('Retry-After', String(retryAfter));
    return reply.status(status).send(body);
  });
  app.setNotFoundHandler(async (_request, reply) => reply.status(404).send({ error: 'NOT_FOUND' }));
}
