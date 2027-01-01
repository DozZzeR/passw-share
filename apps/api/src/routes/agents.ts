import type { FastifyInstance } from 'fastify';
import type { Services } from '../app.js';
import { requireHumanAuth } from '../http/auth-plugin.js';
import { agentKeyParams, agentParams, createAgentBody, createAgentKeyBody, idParams, statusBody } from './schemas.js';

export function agentRoutes(app: FastifyInstance, { agents }: Services): void {
  // Server admins see which agents exist and can switch one off; the rest is up to the project's admin.
  app.get('/admin/agents', async (request) => {
    const { user } = requireHumanAuth(request);
    return agents.listAgents(user.id);
  });

  app.patch('/admin/agents/:id/status', async (request) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    const { status } = statusBody.parse(request.body);
    return agents.setAgentStatus(user.id, id, status);
  });

  app.get('/projects/:id/agents', async (request) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    return agents.listProjectAgents(user.id, id);
  });

  app.post('/projects/:id/agents', async (request, reply) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    const body = createAgentBody.parse(request.body);
    return reply.status(201).send(await agents.createAgent(user.id, id, body));
  });

  app.patch('/projects/:id/agents/:agentId/status', async (request) => {
    const { user } = requireHumanAuth(request);
    const { id, agentId } = agentParams.parse(request.params);
    const { status } = statusBody.parse(request.body);
    return agents.setAgentStatus(user.id, agentId, status, id);
  });

  app.get('/projects/:id/agents/:agentId/keys', async (request) => {
    const { user } = requireHumanAuth(request);
    const { id, agentId } = agentParams.parse(request.params);
    return agents.listKeys(user.id, id, agentId);
  });

  app.post('/projects/:id/agents/:agentId/keys', async (request, reply) => {
    const { user } = requireHumanAuth(request);
    const { id, agentId } = agentParams.parse(request.params);
    const body = createAgentKeyBody.parse(request.body);
    return reply.status(201).send(await agents.createKey(user.id, id, agentId, body));
  });

  app.delete('/projects/:id/agents/:agentId/keys/:keyId', async (request) => {
    const { user } = requireHumanAuth(request);
    const { id, agentId, keyId } = agentKeyParams.parse(request.params);
    return agents.revokeKey(user.id, id, agentId, keyId);
  });
}
