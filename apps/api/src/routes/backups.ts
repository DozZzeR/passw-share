import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireHumanAuth } from '../http/auth-plugin.js';
import type { createBackupService } from '../services/backup-service.js';
import { archiveBody, passwordBody } from './backup-schema.js';
import { idParams } from './schemas.js';

export function backupRoutes(app: FastifyInstance, backups: ReturnType<typeof createBackupService>) {
  app.post('/admin/server-backups/authorize', async (req, reply) => {
    const { user } = requireHumanAuth(req);
    const { action } = z.object({ action: z.enum(['backup', 'restore']) }).strict().parse(req.body);
    await backups.authorizeServer(user, action);
    return reply.status(204).send();
  });
  const path = '/projects/:id/backup';
  app.get(path, async req => {
    const { user, via } = requireHumanAuth(req);
    const { id } = idParams.parse(req.params);
    return backups.rights(id, user.id, via !== 'cookie');
  });
  for (const action of ['export', 'import'] as const) {
    app.post(path + '/' + action, {
      bodyLimit: action === 'import' ? 16 * 1024 * 1024 : 8192,
      preParsing: async (req, _reply, payload) => {
        const { user, via } = requireHumanAuth(req);
        const { id: projectId } = idParams.parse(req.params);
        await backups.precheck(action, projectId, user.id, via !== 'cookie');
        return payload;
      },
    }, async req => {
      const { user, via } = requireHumanAuth(req);
      const { id: projectId } = idParams.parse(req.params);
      const { password, code, archive } = (action === 'import'
        ? passwordBody.extend({ archive: archiveBody }) : passwordBody.transform(body => ({ ...body, archive: undefined }))).parse(req.body);
      return backups.transfer(action, projectId, user.id, via !== 'cookie', password, archive, true, code);
    });
  }
}
