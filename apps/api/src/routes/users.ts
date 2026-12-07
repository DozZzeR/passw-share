import type { FastifyInstance } from 'fastify';
import type { Services } from '../app.js';
import { requireAuth } from '../http/auth-plugin.js';
import { idParams, permissionsBody, statusBody } from './schemas.js';

export function userRoutes(app: FastifyInstance, { auth }: Services): void {
  app.get('/me', async (request) => requireAuth(request).user);

  app.get('/admin/users', async (request) => auth.listUsers(requireAuth(request).user.id));

  app.patch('/admin/users/:id/status', async (request) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    const { status } = statusBody.parse(request.body);
    return auth.setUserStatus(user.id, id, status);
  });

  app.patch('/admin/users/:id/permissions', async (request) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    return auth.setUserPermissions(user.id, id, permissionsBody.parse(request.body));
  });

  app.delete('/admin/users/:id', async (request, reply) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    await auth.deleteUser(user.id, id);
    return reply.status(204).send();
  });
}
