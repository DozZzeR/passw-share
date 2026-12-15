import { DomainError } from '@passw-share/core';
import type { FastifyInstance } from 'fastify';
import type { Services } from '../app.js';
import { requireAuth, requireHumanAuth } from '../http/auth-plugin.js';
import {
  copySecretBody, createSecretBody, deleteSecretQuery, idParams, listSecretsQuery, moveSecretBody, updateSecretBody,
} from './schemas.js';

export function secretRoutes(app: FastifyInstance, { vault, limiter, config }: Services): void {
  app.get('/secrets', async (request) => {
    const auth = requireAuth(request);
    const { projectId, domain } = listSecretsQuery.parse(request.query);
    return vault.listSecretsWithCapabilities(auth.user.id, projectId, domain, auth.via === 'agent_key');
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
      await limiter.consume(`agent-reveal:${auth.agentId}`, config.agentRevealLimit);
    } else {
      await limiter.consume(`reveal:${auth.user.id}`, config.revealLimit);
    }
    try {
      return await vault.revealSecret(auth.user.id, id, auth.via === 'agent_key' ? { keyId: auth.keyId } : undefined);
    } catch (error) {
      if (auth.via === 'agent_key' && error instanceof DomainError && error.code === 'NOT_FOUND') {
        throw new DomainError('FORBIDDEN');
      }
      throw error;
    }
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

  app.post('/secrets/:id/copy', async (request, reply) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    await limiter.consume(`reveal:${user.id}`, config.revealLimit);
    const { targetProjectId, targetCategoryId } = copySecretBody.parse(request.body);
    return reply.status(201).send(await vault.copySecret(user.id, id, {
      projectId: targetProjectId, categoryId: targetCategoryId,
    }));
  });
}
