import { DomainError } from '@passw-share/core';
import type { FastifyInstance } from 'fastify';
import type { Services } from '../app.js';
import { requireAuth } from '../http/auth-plugin.js';
import { addMemberBody, createCategoryBody, createProjectBody, idParams, memberParams } from './schemas.js';

export function projectRoutes(app: FastifyInstance, { vault, agents }: Services): void {
  app.get('/projects', async (request) => {
    const auth = requireAuth(request);
    const projects = await vault.listProjects(auth.user.id);
    return auth.via === 'agent_key' ? projects.filter((p) => !p.isPersonal) : projects;
  });

  app.post('/projects', async (request, reply) => {
    const { user } = requireAuth(request);
    const body = createProjectBody.parse(request.body);
    return reply.status(201).send(await vault.createProject(user.id, body));
  });

  app.get('/projects/:id/categories', async (request) => {
    const auth = requireAuth(request);
    const { id } = idParams.parse(request.params);
    if (auth.via === 'agent_key' && await agents.isPersonalProject(id)) {
      throw new DomainError('FORBIDDEN');
    }
    return vault.listCategories(auth.user.id, id);
  });

  app.post('/projects/:id/categories', async (request, reply) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    const body = createCategoryBody.parse(request.body);
    return reply.status(201).send(await vault.createCategory(user.id, id, body));
  });

  app.get('/projects/:id/members', async (request) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    return vault.listProjectMembers(user.id, id);
  });

  app.post('/projects/:id/members', async (request, reply) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    const body = addMemberBody.parse(request.body);
    if (await agents.isAgentUser(body.userId)) throw new DomainError('FORBIDDEN');
    return reply.status(201).send(await vault.addProjectMember(user.id, id, body));
  });

  app.delete('/projects/:id/members/:userId', async (request, reply) => {
    const { user } = requireAuth(request);
    const { id, userId } = memberParams.parse(request.params);
    await vault.removeProjectMember(user.id, id, userId);
    return reply.status(204).send();
  });
}
