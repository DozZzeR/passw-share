import type { FastifyInstance } from 'fastify';
import type { Services } from '../app.js';
import { requireAuth } from '../http/auth-plugin.js';
import { createWorkspaceBody } from './schemas.js';

export function workspaceRoutes(app: FastifyInstance, { vault }: Services): void {
  app.get('/workspaces', async (request) => vault.listWorkspaces(requireAuth(request).user.id));

  app.post('/workspaces', async (request, reply) => {
    const { user } = requireAuth(request);
    const body = createWorkspaceBody.parse(request.body);
    return reply.status(201).send(await vault.createWorkspace(user.id, body));
  });
}
