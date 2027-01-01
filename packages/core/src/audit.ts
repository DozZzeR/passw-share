import { accessLevels, DomainError, projectRoles } from './types.js';
import type { AuditAction, AuditEvent, AuditMeta, AuditTargetType, Id } from './types.js';

type Validator = (value: unknown) => boolean;

function id(value: unknown): value is Id {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_:-]{0,127}$/.test(value);
}

const nullableId: Validator = (value) => value === null || id(value);
const optionalId: Validator = (value) => value === undefined || id(value);
const version: Validator = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const level: Validator = (value) => accessLevels.slice(1).some((candidate) => candidate === value);
const scope: Validator = (value) => value === 'project' || value === 'category' || value === 'secret';
const reason: Validator = (value) => value === 'manual' || value === 'moved' || value === 'deleted';
const teamWorkspaceKind: Validator = (value) => value === 'company' || value === 'client';
const role: Validator = (value) => projectRoles.some((candidate) => candidate === value);
const systemRole: Validator = (value) => value === 'super_admin' || value === 'admin' || value === 'user';
const userStatus: Validator = (value) => value === 'active' || value === 'disabled' || value === 'invited';
const secretMeta = { projectId: id, categoryId: nullableId, version };
const secretRevealMeta = { ...secretMeta, keyId: optionalId };
const grantMeta = { targetType: scope, targetId: id, level };
const managedStatus: Validator = (value) => value === 'active' || value === 'disabled';
const epoch: Validator = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const slug: Validator = (value) => typeof value === 'string' && /^[a-z0-9-]{1,200}$/.test(value);
const isoDate: Validator = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
// IPv4 / IPv6 (incl. v4-mapped) only: arbitrary header text never reaches the journal.
const ip: Validator = (value) => value === undefined ||
  (typeof value === 'string' && value.length <= 45 && /^[0-9A-Fa-f.:]+$/.test(value));
const clientType: Validator = (value) => value === undefined ||
  value === 'web' || value === 'extension' || value === 'connect_code';
const email: Validator = (value) => typeof value === 'string' && value.length <= 254 &&
  /^[^\s@]+@[^\s@]+$/.test(value);
const authMeta = { ip, clientType };
const bool: Validator = (value) => typeof value === 'boolean';
const ids: Validator = (value) => Array.isArray(value) && value.length <= 1000 && value.every(id);

const schemas: {
  [Action in AuditAction]: {
    target: AuditTargetType;
    fields: { [Field in keyof AuditMeta[Action]]: Validator };
  }
} = {
  'user.registered': { target: 'user', fields: { projectId: id } },
  'user.bootstrapped': { target: 'user', fields: { projectId: id } },
  'workspace.created': { target: 'workspace', fields: { kind: teamWorkspaceKind } },
  'project.created': { target: 'project', fields: { workspaceId: id } },
  'project.member_added': { target: 'project', fields: { userId: id, role } },
  'project.member_removed': { target: 'project', fields: { userId: id } },
  'project.role_requested': { target: 'project', fields: { requestId: id, userId: id, role } },
  'project.role_request_approved': { target: 'project', fields: { requestId: id, userId: id, role } },
  'project.role_request_rejected': { target: 'project', fields: { requestId: id, userId: id, role } },
  'secret.created': { target: 'secret', fields: secretMeta },
  'secret.updated': { target: 'secret', fields: secretMeta },
  'secret.revealed': { target: 'secret', fields: secretRevealMeta },
  'secret.deleted': { target: 'secret', fields: secretMeta },
  'secret.moved': {
    target: 'secret',
    fields: {
      fromProjectId: id, toProjectId: id, fromCategoryId: nullableId, toCategoryId: nullableId, version,
    },
  },
  'secret.dek_rotated': {
    target: 'secret', fields: { fromKekVersion: version, toKekVersion: version },
  },
  'grant.created': { target: 'grant', fields: grantMeta },
  'grant.revoked': { target: 'grant', fields: { ...grantMeta, reason } },
  'agent.key_issued': { target: 'agent_key', fields: { agentId: id } },
  'category.created': { target: 'category', fields: { projectId: id, slug } },
  'user.status_changed': { target: 'user', fields: { status: managedStatus, revocationEpoch: epoch } },
  'agent.created': { target: 'agent', fields: { userId: id } },
  'agent.status_changed': { target: 'agent', fields: { status: managedStatus } },
  'agent.key_created': { target: 'agent', fields: { keyId: id, expiresAt: isoDate } },
  'agent.key_revoked': { target: 'agent_key', fields: { agentId: id } },
  'user.password_changed': { target: 'user', fields: { revocationEpoch: epoch, via: (value) => value === 'self' || value === 'server' } },
  'user.totp_enabled': { target: 'user', fields: {} },
  'user.totp_disabled': { target: 'user', fields: { via: (value) => value === 'self' || value === 'server' } },
  'user.totp_recovery_used': { target: 'user', fields: { remaining: (value) => Number.isSafeInteger(value) && (value as number) >= 0 } },
  'auth.login': { target: 'user', fields: authMeta },
  'auth.login_failed': { target: 'user', fields: authMeta },
  'auth.password_accepted': { target: 'user', fields: authMeta },
  'auth.login_locked': { target: 'user', fields: { until: isoDate } },
  'auth.logout': { target: 'user', fields: {} },
  'auth.connect_code_issued': { target: 'user', fields: {} },
  'auth.refresh_replayed': { target: 'user', fields: {} },
  'user.invited': { target: 'user', fields: { email } },
  'user.invitation_revoked': { target: 'user', fields: { email } },
  'user.permissions_changed': { target: 'user', fields: { canCreateProjects: bool } },
  'user.role_changed': { target: 'user', fields: { previous: systemRole, current: systemRole } },
  'user.deleted': { target: 'user', fields: { personalProjectId: nullableId, secretsDestroyed: epoch } },
  'project.transferred': { target: 'project', fields: { toUserId: id, demotedUserIds: ids } },
  'project.transfer_requested': { target: 'project', fields: { toUserId: id, dueAt: isoDate } },
  'project.transfer_cancelled': { target: 'project', fields: { toUserId: id } },
  'project.updated': { target: 'project', fields: { fields: (value) => Array.isArray(value) && value.length <= 2 && value.every((f) => f === 'name' || f === 'description') } },
  'server.backup_requested': { target: 'user', fields: {} },
  'server.restore_requested': { target: 'user', fields: {} },
  'backup.exported': { target: 'project', fields: { count: epoch } },
  'backup.imported': { target: 'project', fields: { count: epoch } },
  'project.deleted': { target: 'project', fields: { secretsDestroyed: epoch } },
};

/** Events that may have no authenticated actor (the credential itself is what failed). */
const anonymousActions = new Set<AuditAction>([
  'auth.login_failed', 'auth.password_accepted', 'auth.login_locked', 'auth.refresh_replayed',
]);

interface AuditInput {
  id: Id;
  occurredAt: string;
  actorId: Id | null;
  action: AuditAction;
  targetId: Id;
  meta: unknown;
}

export function makeAuditEvent(input: AuditInput): AuditEvent {
  const { action, actorId, id: eventId, occurredAt, targetId, meta } = input;
  if (!Object.hasOwn(schemas, action) || !id(eventId) || !id(targetId) ||
      (actorId === null ? !anonymousActions.has(action) : !id(actorId)) ||
      typeof occurredAt !== 'string' || !Number.isFinite(Date.parse(occurredAt)) ||
      new Date(occurredAt).toISOString() !== occurredAt ||
      typeof meta !== 'object' || meta === null ||
      (Object.getPrototypeOf(meta) !== Object.prototype && Object.getPrototypeOf(meta) !== null)) {
    throw new DomainError('INVALID_AUDIT');
  }

  const schema: { target: AuditTargetType; fields: Record<string, Validator> } = action === 'user.status_changed' && Object.hasOwn(meta, 'previous')
    ? { target: 'user', fields: { previous: userStatus, current: userStatus, ...(Object.hasOwn(meta, "status") ? schemas["user.status_changed"].fields : {}) } }
    : action === 'user.invited' && !Object.hasOwn(meta, 'email') ? { target: 'user', fields: {} }
    : action === 'agent.key_revoked' && Object.hasOwn(meta, 'keyId')
      ? { target: 'agent', fields: { keyId: id } } : schemas[action];
  const allowed: Record<string, unknown> = {};
  for (const [key, validate] of Object.entries<Validator>(schema.fields)) {
    const property = Object.getOwnPropertyDescriptor(meta, key);
    if (!property) {
      if (validate(undefined)) continue;
      throw new DomainError('INVALID_AUDIT');
    }
    if (!Object.hasOwn(property, 'value') || !validate(property.value)) {
      throw new DomainError('INVALID_AUDIT');
    }
    if (property.value !== undefined) allowed[key] = property.value;
  }

  // The action's schema validates every field before this event is constructed.
  return Object.freeze({
    id: eventId, occurredAt, actorId, action, targetType: schema.target, targetId,
    meta: Object.freeze(allowed),
  }) as AuditEvent;
}
