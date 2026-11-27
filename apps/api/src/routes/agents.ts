import type { FastifyInstance } from 'fastify';
import type { Services } from '../app.js';
import { requireHumanAuth } from '../http/auth-plugin.js';
import { agentKeyParams, createAgentBody, createAgentKeyBody, idParams, statusBody } from './schemas.js';

export function agentRoutes(app: FastifyInstance, { agents }: Services): void {
  app.get('/admin/agents', async (request) => {
    const { user } = requireHumanAuth(request);
    return agents.listAgents(user.id);
  });

  app.post('/admin/agents', async (request, reply) => {
    const { user } = requireHumanAuth(request);
    const body = createAgentBody.parse(request.body);
    return reply.status(201).send(await agents.createAgent(user.id, body));
  });

  app.patch('/admin/agents/:id/status', async (request) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    const { status } = statusBody.parse(request.body);
    return agents.setAgentStatus(user.id, id, status);
  });

  app.get('/admin/agents/:id/keys', async (request) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    return agents.listKeys(user.id, id);
  });

  app.post('/admin/agents/:id/keys', async (request, reply) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    const body = createAgentKeyBody.parse(request.body);
    return reply.status(201).send(await agents.createKey(user.id, id, body));
  });

  app.delete('/admin/agents/:id/keys/:keyId', async (request) => {
    const { user } = requireHumanAuth(request);
    const { id, keyId } = agentKeyParams.parse(request.params);
    return agents.revokeKey(user.id, id, keyId);
  });
}
