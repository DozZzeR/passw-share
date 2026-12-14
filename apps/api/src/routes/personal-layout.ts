import { DomainError } from '@passw-share/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireHumanAuth } from '../http/auth-plugin.js';
import type { LayoutStore } from '../services/personal-layout.js';

const id = z.string().min(1).max(128);
export const layoutBody = z.object({
  version: z.number().int().min(0).max(2147483646),
  sort: z.enum(['title-asc', 'title-desc', 'manual']),
  folders: z.array(z.object({
    id, name: z.string().trim().min(1).max(80), entries: z.array(id).max(2000),
  }).strict()).max(100),
}).strict().refine(({ folders }) => {
  const entries = folders.flatMap((folder) => folder.entries);
  return new Set(entries).size === entries.length && new Set(folders.map((folder) => folder.id)).size === folders.length;
}, 'Folder IDs and entry assignments must be unique');

export function personalLayoutRoutes(app: FastifyInstance, layouts: LayoutStore) {
  app.get('/me/personal-layout', (req) => layouts.read(requireHumanAuth(req).user.id));
  app.put('/me/personal-layout', async (req) => {
    const user = requireHumanAuth(req).user.id;
    const { version, ...layout } = layoutBody.parse(req.body);
    const saved = await layouts.save(user, version, layout);
    if (!saved) throw new DomainError('VERSION_CONFLICT');
    return saved;
  });
}
