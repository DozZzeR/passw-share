import type { FastifyInstance } from 'fastify';
import type { Services } from '../app.js';
import { requireAuth, requireHumanAuth } from '../http/auth-plugin.js';
import { idParams, permissionsBody, roleBody, statusBody } from './schemas.js';

export function userRoutes(app: FastifyInstance, { auth, vault }: Services): void {
  app.get('/me', async (request) => {
    const { user } = requireAuth(request);
    return { ...user, capabilities: await vault.getAccountCapabilities(user.id) };
  });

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

  app.patch('/admin/users/:id/role', async (request) => {
    const { user } = requireHumanAuth(request);
    const { id } = idParams.parse(request.params);
    const { systemRole } = roleBody.parse(request.body);
    return auth.setUserRole(user.id, id, systemRole);
  });

  app.delete('/admin/users/:id', async (request, reply) => {
    const { user } = requireAuth(request);
    const { id } = idParams.parse(request.params);
    await auth.deleteUser(user.id, id);
    return reply.status(204).send();
  });
}
