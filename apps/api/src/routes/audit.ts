import type { FastifyInstance } from 'fastify';
import type { Services } from '../app.js';
import { requireAuth } from '../http/auth-plugin.js';
import { auditQuery } from './schemas.js';

export function auditRoutes(app: FastifyInstance, { audit }: Services): void {
  app.get('/audit-logs', async (request) => {
    const { user } = requireAuth(request);
    const { limit } = auditQuery.parse(request.query);
    return audit.list(user.id, limit);
  });
}
