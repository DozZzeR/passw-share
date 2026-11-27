import { DomainError } from '@passw-share/core';
import type { FastifyInstance } from 'fastify';
import type { Services } from '../app.js';
import { requireAuth } from '../http/auth-plugin.js';
import { addGroupMemberBody, createGroupBody, idParams, memberParams } from './schemas.js';

export function groupRoutes(app: FastifyInstance, { vault, agents }: Services): void {
  app.get('/groups', async (request) => vault.listGroups(requireAuth(request).user.id));

  app.post('/groups', async (request, reply) => {
    const { user } = requireAuth(request);
    const body = createGroupBody.parse(request.body);
    return reply.status(201).send(await vault.createGroup(user.id, body));
  });

  app.post('/groups/:id/members', async (request) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    const { userId } = addGroupMemberBody.parse(request.body);
    if (await agents.isAgentUser(userId)) throw new DomainError('FORBIDDEN');
    return vault.addGroupMember(user.id, id, userId);
  });

  app.delete('/groups/:id/members/:userId', async (request) => {
    const { user } = requireAuth(request);
    const { id, userId } = memberParams.parse(request.params);
    return vault.removeGroupMember(user.id, id, userId);
  });
}
