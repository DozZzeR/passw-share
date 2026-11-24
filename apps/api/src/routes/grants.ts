import type { FastifyInstance } from 'fastify';
import type { Services } from '../app.js';
import { requireAuth } from '../http/auth-plugin.js';
import { grantBody, idParams } from './schemas.js';

export function grantRoutes(app: FastifyInstance, { vault }: Services): void {
  app.post('/grants', async (request, reply) => {
    const { user } = requireAuth(request);
    const body = grantBody.parse(request.body);
    return reply.status(201).send(await vault.grantAccess(user.id, body));
  });

  app.delete('/grants/:id', async (request) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    return { revoked: await vault.revokeAccess(user.id, id) };
  });
}
