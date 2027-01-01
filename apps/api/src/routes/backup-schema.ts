import { z } from 'zod';
import { layoutBody } from './personal-layout.js';
import { createSecretBody, idParams } from './schemas.js';

const id = idParams.shape.id;
export const passwordBody = z.object({ password: z.string().min(1).max(1024), code: z.string().max(64).optional() }).strict();
const entry = createSecretBody.omit({ projectId: true }).extend({ id });
export const archiveBody = z.object({
  // sourceId names the exported vault; archives made before it existed fall back to archiveId.
  version: z.literal(1), archiveId: z.string().uuid(), sourceId: id.optional(), scope: z.enum(['personal', 'project']),
  entries: z.array(entry).max(5000),
  categories: z.array(z.object({ id, name: z.string().min(1).max(200), slug: z.string().min(1).max(64) }).strict()).max(5000),
  layout: layoutBody.optional(),
}).strict().superRefine((data, ctx) => {
  const categories = new Set(data.categories.map(c => c.id));
  if (new Set(data.entries.map(e => e.id)).size !== data.entries.length ||
      categories.size !== data.categories.length || new Set(data.categories.map(c => c.slug)).size !== categories.size ||
      data.entries.some(e => e.categoryId && !categories.has(e.categoryId))) {
    ctx.addIssue({ code: 'custom', message: 'Invalid archive references' });
  }
});
