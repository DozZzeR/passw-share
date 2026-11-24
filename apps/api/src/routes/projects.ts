import type { FastifyInstance } from 'fastify';
import type { Services } from '../app.js';
import { requireAuth } from '../http/auth-plugin.js';
import { addMemberBody, createCategoryBody, createProjectBody, idParams } from './schemas.js';

export function projectRoutes(app: FastifyInstance, { vault }: Services): void {
  app.get('/projects', async (request) => vault.listProjects(requireAuth(request).user.id));

  app.post('/projects', async (request, reply) => {
    const { user } = requireAuth(request);
    const body = createProjectBody.parse(request.body);
    return reply.status(201).send(await vault.createProject(user.id, body));
  });

  app.post('/projects/:id/categories', async (request, reply) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    const body = createCategoryBody.parse(request.body);
    return reply.status(201).send(await vault.createCategory(user.id, id, body));
  });

  app.post('/projects/:id/members', async (request, reply) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    const body = addMemberBody.parse(request.body);
    return reply.status(201).send(await vault.addProjectMember(user.id, id, body));
  });
}
