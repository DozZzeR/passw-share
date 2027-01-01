import { DomainError } from '@passw-share/core';
import type { FastifyInstance } from 'fastify';
import type { Services } from '../app.js';
import { requireAuth, requireHumanAuth } from '../http/auth-plugin.js';
import {
  addMemberBody, checkMemberBody, createCategoryBody, createProjectBody, idParams, memberParams, roleRequestParams, transferBody,
  updateProjectBody,
} from './schemas.js';

export function projectRoutes(app: FastifyInstance, { vault, agents, roleRequests, transfers }: Services): void {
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

  // Shows the project admin who they are about to let in; the email stays out of the URL.
  app.post('/projects/:id/members/check', async (request) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    return vault.describeCandidate(user.id, id, checkMemberBody.parse(request.body));
  });

  // Member managers propose members, project admins approve.
  app.get('/projects/:id/role-requests', async (request) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    return roleRequests.list(user.id, id);
  });

  app.post('/projects/:id/role-requests', async (request, reply) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    const body = addMemberBody.parse(request.body);
    if (body.userId && await agents.isAgentUser(body.userId)) throw new DomainError('FORBIDDEN');
    return reply.status(201).send(await roleRequests.request(user.id, id, body));
  });

  app.post('/projects/:id/role-requests/:requestId/approve', async (request, reply) => {
    const { user } = requireHumanAuth(request);
    const { id, requestId } = roleRequestParams.parse(request.params);
    return reply.status(201).send(await roleRequests.approve(user.id, id, requestId));
  });

  app.delete('/projects/:id/role-requests/:requestId', async (request, reply) => {
    const { user } = requireHumanAuth(request);
    const { id, requestId } = roleRequestParams.parse(request.params);
    await roleRequests.reject(user.id, id, requestId);
    return reply.status(204).send();
  });

  // The project admin hands the project to another member and becomes lead.
  app.post('/projects/:id/transfer', async (request, reply) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    const { userId } = transferBody.parse(request.body);
    await transfers.transferNow(user.id, id, userId);
    return reply.status(204).send();
  });

  // A super admin's pending transfer: every member sees it, the project admin may cancel it.
  app.get('/projects/:id/transfer', async (request) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    return { transfer: await transfers.pending(user.id, id) };
  });

  app.delete('/projects/:id/transfer', async (request, reply) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    await transfers.cancel(user.id, id);
    return reply.status(204).send();
  });

  app.get('/projects/:id/eligible-principals', async (request) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    const principals = await vault.listEligiblePrincipals(user.id, id);
    return { ...principals, agents: await agents.listActiveAgents(id) };
  });

  app.get('/projects/:id/access', async (request) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    return vault.explainProjectAccess(user.id, id);
  });

  // Server administration: shared projects and their members, never their secrets.
  app.get('/admin/projects', async (request) => {
    const projects = await vault.listManagedProjects(requireAuth(request).user.id);
    const pending = await transfers.byProject();
    return projects.map((project) => {
      const transfer = pending.get(project.id);
      return transfer ? { ...project, transfer } : project;
    });
  });

  // A super admin's transfer takes effect after TRANSFER_DELAY_MS unless it is cancelled.
  app.post('/admin/projects/:id/transfer', async (request, reply) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    const { userId } = transferBody.parse(request.body);
    if (await agents.isAgentUser(userId)) throw new DomainError('FORBIDDEN');
    return reply.status(202).send(await transfers.request(user.id, id, userId));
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
