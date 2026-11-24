import type { FastifyInstance } from 'fastify';
import type { Services } from '../app.js';
import { requireAuth } from '../http/auth-plugin.js';
import {
  createSecretBody, deleteSecretQuery, idParams, listSecretsQuery, moveSecretBody, updateSecretBody,
} from './schemas.js';

export function secretRoutes(app: FastifyInstance, { vault, limiter, config }: Services): void {
  app.get('/secrets', async (request) => {
    const { user } = requireAuth(request);
    const { projectId, domain } = listSecretsQuery.parse(request.query);
    return vault.listSecrets(user.id, projectId, domain);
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
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    limiter.consume(`reveal:${user.id}`, config.revealLimit);
    return vault.revealSecret(user.id, id);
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
