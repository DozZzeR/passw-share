import { projectRoles } from '@passw-share/core';
import { z } from 'zod';

const id = z.string().min(1).max(128);
const text = z.string().trim().min(1).max(200);
const optionalText = z.string().max(2048).optional();
const version = z.number().int().positive();
const email = z.string().trim().toLowerCase().email().max(254);
const password = z.string().min(12).max(1024);
/** A 6-digit authenticator code or a recovery code. */
const totp = z.string().max(64).optional();
const grantLevel = z.enum(['see', 'read', 'write', 'share']);
const projectRole = z.enum(projectRoles);

export const idParams = z.object({ id }).strict();
export const memberParams = z.object({ id, userId: id }).strict();

export const inviteBody = z.object({ email }).strict();
export const registerBody = z.object({ inviteToken: z.string().min(16).max(256), name: text, password }).strict();
export const loginBody = z.object({
  email,
  password: z.string().min(1).max(1024),
  clientType: z.enum(['web', 'extension']).default('web'),
  code: totp,
}).strict();
export const changePasswordBody = z.object({ currentPassword: z.string().min(1).max(1024), newPassword: password, code: totp }).strict();
export const totpSetupBody = z.object({ password: z.string().min(1).max(1024) }).strict();
export const totpEnableBody = z.object({ code: z.string().min(1).max(64) }).strict();
export const totpDisableBody = z.object({ password: z.string().min(1).max(1024), code: totp }).strict();
export const refreshBody = z.object({ refreshToken: z.string().min(16).max(256) }).strict();
export const loginLocksSeenBody = z.object({ lockedAt: z.string().datetime() }).strict();
export const connectCodeBody = z.object({ password: z.string().min(1).max(1024), code: totp }).strict();
export const connectCodeExchangeBody = z.object({ code: z.string().min(16).max(256) }).strict();
export const statusBody = z.object({ status: z.enum(['active', 'disabled']) }).strict();
export const permissionsBody = z.object({ canCreateProjects: z.boolean() }).strict();
export const roleBody = z.object({ systemRole: z.enum(['admin', 'user']) }).strict();
export const transferBody = z.object({ userId: id }).strict();

export const createWorkspaceBody = z.object({ name: text, kind: z.enum(['company', 'client']) }).strict();
const projectDescription = z.string().trim().max(500);
export const createProjectBody = z.object({ name: text, workspaceId: id.optional(), description: projectDescription.optional() }).strict();
export const updateProjectBody = z.object({ name: text.optional(), description: projectDescription.optional() }).strict()
  .refine((body) => body.name !== undefined || body.description !== undefined, 'Nothing to update');
export const createCategoryBody = z.object({ name: text, slug: z.string().max(64).optional() }).strict();
export const addMemberBody = z.object({ userId: id.optional(), email: email.optional(), role: projectRole }).strict()
  .refine((body) => Boolean(body.userId) !== Boolean(body.email), { path: ['email'], message: 'Provide either userId or email' });
export const checkMemberBody = z.object({ userId: id.optional(), email: email.optional() }).strict()
  .refine((body) => Boolean(body.userId) !== Boolean(body.email), { path: ['email'], message: 'Provide either userId or email' });
export const roleRequestParams = z.object({ id, requestId: id }).strict();

const payload = z.object({
  password: z.string().max(10_000),
  notes: z.string().max(10_000).optional(),
  fields: z.record(z.string().max(256), z.string().max(10_000)).optional(),
}).strict();

const metadata = {
  title: text,
  url: optionalText,
  domain: z.string().max(253).optional(),
  username: z.string().max(512).optional(),
};

export const listSecretsQuery = z.object({ projectId: id.optional(), domain: z.string().max(253).optional() }).strict();
export const createSecretBody = z.object({ ...metadata, projectId: id, categoryId: id.optional(), payload }).strict();
export const updateSecretBody = z.object({ ...metadata, preserveUrl: z.boolean().optional(), revokeShares: z.boolean().optional(), sharesSeen: z.array(id).max(500).optional(), expectedVersion: version, payload })
  .strict()
  .refine((data) => !(data.preserveUrl && data.url !== undefined), {
    path: ['url'],
    message: 'cannot combine preserveUrl with url',
  });
export const deleteSecretQuery = z.object({ expectedVersion: z.coerce.number().int().positive() }).strict();
export const moveSecretBody = z.object({
  expectedVersion: version,
  targetProjectId: id,
  targetCategoryId: id.optional(),
  preserveSecretGrants: z.boolean().optional(),
}).strict();
export const copySecretBody = z.object({
  targetProjectId: id,
  targetCategoryId: id.optional(),
}).strict();

export const grantBody = z.object({
  targetType: z.enum(['project', 'category', 'secret']),
  targetId: id,
  projectId: id.optional(),
  principalType: z.enum(['user', 'project_role']),
  principalId: id,
  level: grantLevel,
}).strict();

export const listGrantsQuery = z.object({
  projectId: id.optional(),
  targetType: z.enum(['project', 'category', 'secret']).optional(),
  targetId: id.optional(),
}).strict();

export const auditQuery = z.object({ limit: z.coerce.number().int().min(1).max(1000).default(200) }).strict();

export const createAgentBody = z.object({
  name: text,
  description: z.string().trim().max(500).optional(),
}).strict();

export const createAgentKeyBody = z.object({
  label: text,
  ttlDays: z.number().int().min(1).max(365).optional(),
}).strict();

export const agentParams = z.object({ id, agentId: id }).strict();
export const agentKeyParams = z.object({ id, agentId: id, keyId: id }).strict();
