import { DomainError } from '@passw-share/core';
import type { FastifyInstance } from 'fastify';
import type { Services } from '../app.js';
import { requireAuth, requireHumanAuth } from '../http/auth-plugin.js';
import {
  addMemberBody, createCategoryBody, createProjectBody, idParams, memberParams, transferBody, updateProjectBody,
} from './schemas.js';

export function projectRoutes(app: FastifyInstance, { vault, agents }: Services): void {
  app.get('/projects', async (request) => {
    const auth = requireAuth(request);
    return vault.listProjectsWithCapabilities(auth.user.id, auth.via === 'agent_key');
  });

  app.post('/projects', async (request, reply) => {
    const { user } = requireAuth(request);
    const body = createProjectBody.parse(request.body);
    return reply.status(201).send(await vault.createProject(user.id, body));
  });

  app.patch('/projects/:id', async (request) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    return vault.updateProject(user.id, id, updateProjectBody.parse(request.body));
  });

  app.get('/projects/:id/categories', async (request) => {
    const auth = requireAuth(request);
    const { id } = idParams.parse(request.params);
    return vault.listCategories(auth.user.id, id, auth.via === 'agent_key');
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
    return vault.listProjectMemberDetails(user.id, id);
  });

  app.post('/projects/:id/members', async (request, reply) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    const body = addMemberBody.parse(request.body);
    if (body.userId && await agents.isAgentUser(body.userId)) throw new DomainError('FORBIDDEN');
    return reply.status(201).send(await vault.addProjectMember(user.id, id, body));
  });

  app.get('/projects/:id/eligible-principals', async (request) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    const principals = await vault.listEligiblePrincipals(user.id, id);
    const activeAgents = await agents.listActiveAgentsForPicker();
    return { ...principals, agents: activeAgents };
  });

  app.get('/projects/:id/access', async (request) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    return vault.explainProjectAccess(user.id, id);
  });

  // Server administration: shared projects and their members, never their secrets.
  app.get('/admin/projects', async (request) => vault.listManagedProjects(requireAuth(request).user.id));

  app.post('/admin/projects/:id/transfer', async (request) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    const { userId } = transferBody.parse(request.body);
    if (await agents.isAgentUser(userId)) throw new DomainError('FORBIDDEN');
    return vault.transferProject(user.id, id, userId);
  });

  app.delete('/admin/projects/:id', async (request, reply) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    await vault.deleteProject(user.id, id);
    return reply.status(204).send();
  });

  app.delete('/projects/:id/members/:userId', async (request, reply) => {
    const { user } = requireAuth(request);
    const { id, userId } = memberParams.parse(request.params);
    await vault.removeProjectMember(user.id, id, userId);
    return reply.status(204).send();
  });
}
