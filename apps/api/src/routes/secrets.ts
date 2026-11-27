import { DomainError } from '@passw-share/core';
import type { FastifyInstance } from 'fastify';
import type { Services } from '../app.js';
import { requireAuth } from '../http/auth-plugin.js';
import {
  createSecretBody, deleteSecretQuery, idParams, listSecretsQuery, moveSecretBody, updateSecretBody,
} from './schemas.js';

export function secretRoutes(app: FastifyInstance, { vault, agents, limiter, config }: Services): void {
  app.get('/secrets', async (request) => {
    const auth = requireAuth(request);
    const { projectId, domain } = listSecretsQuery.parse(request.query);
    const secrets = await vault.listSecrets(auth.user.id, projectId, domain);
    if (auth.via !== 'agent_key') return secrets;
    const filtered = [];
    for (const secret of secrets) {
      if (!await agents.isPersonalProject(secret.projectId)) filtered.push(secret);
    }
    return filtered;
  });

  app.post('/secrets', async (request, reply) => {
    const { user } = requireAuth(request);
    const body = createSecretBody.parse(request.body);
    return reply.status(201).send(await vault.createSecret(user.id, body));
  });

  app.patch('/secrets/:id', async (request) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    return vault.updateSecret(user.id, id, updateSecretBody.parse(request.body));
  });

  app.delete('/secrets/:id', async (request, reply) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    const { expectedVersion } = deleteSecretQuery.parse(request.query);
    await vault.deleteSecret(user.id, id, expectedVersion);
    return reply.status(204).send();
  });

  app.post('/secrets/:id/reveal', async (request) => {
    const auth = requireAuth(request);
    const { id } = idParams.parse(request.params);
    if (auth.via === 'agent_key') {
      limiter.consume(`agent-reveal:${auth.agentId}`, config.agentRevealLimit);
      const visibleSecrets = await vault.listSecrets(auth.user.id);
      const match = visibleSecrets.find((s) => s.id === id);
      if (!match || await agents.isPersonalProject(match.projectId)) throw new DomainError('FORBIDDEN');
    } else {
      limiter.consume(`reveal:${auth.user.id}`, config.revealLimit);
    }
    return vault.revealSecret(
      auth.user.id,
      id,
      auth.via === 'agent_key' ? { keyId: auth.keyId } : undefined,
    );
  });

  app.post('/secrets/:id/move', async (request) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    const { expectedVersion, targetProjectId, targetCategoryId, preserveSecretGrants } =
      moveSecretBody.parse(request.body);
    return vault.moveSecret(user.id, id, {
      expectedVersion, projectId: targetProjectId, categoryId: targetCategoryId, preserveSecretGrants,
    });
  });
}
