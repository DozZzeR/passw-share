import { DomainError } from '@passw-share/core';
import type { FastifyInstance } from 'fastify';
import type { Services } from '../app.js';
import { requireAuth } from '../http/auth-plugin.js';
import { grantBody, idParams, listGrantsQuery } from './schemas.js';

export function grantRoutes(app: FastifyInstance, { vault, agents }: Services): void {
  app.get('/grants', async (request) => {
    const { user } = requireAuth(request);
    const filter = listGrantsQuery.parse(request.query);
    return vault.listGrants(user.id, filter);
  });

  app.post('/grants', async (request, reply) => {
    const { user } = requireAuth(request);
    const body = grantBody.parse(request.body);
    if (
      body.principalType === 'user' &&
      (body.level === 'write' || body.level === 'share') &&
      await agents.isAgentUser(body.principalId)
    ) {
      throw new DomainError('FORBIDDEN');
    }
    return reply.status(201).send(await vault.grantAccess(user.id, body));
  });

  app.delete('/grants/:id', async (request) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    return { revoked: await vault.revokeAccess(user.id, id) };
  });
}
