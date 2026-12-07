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
const userStatus: Validator = (value) => value === 'active' || value === 'disabled' || value === 'invited';
const secretMeta = { projectId: id, categoryId: nullableId, version };
const secretRevealMeta = { ...secretMeta, keyId: optionalId };
const grantMeta = { targetType: scope, targetId: id, level };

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
  'group.created': { target: 'group', fields: {} },
  'group.member_added': { target: 'group', fields: { userId: id } },
  'group.member_removed': { target: 'group', fields: { userId: id } },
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
  'user.status_changed': { target: 'user', fields: { previous: userStatus, current: userStatus } },
  'agent.key_issued': { target: 'agent_key', fields: { agentId: id } },
  'agent.key_revoked': { target: 'agent_key', fields: { agentId: id } },
  'auth.login': { target: 'user', fields: {} },
  'auth.login_failed': { target: 'user', fields: {} },
  'user.invited': { target: 'user', fields: {} },
};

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
      (actorId === null ? action !== 'auth.login_failed' : !id(actorId)) ||
      typeof occurredAt !== 'string' || !Number.isFinite(Date.parse(occurredAt)) ||
      new Date(occurredAt).toISOString() !== occurredAt ||
      typeof meta !== 'object' || meta === null ||
      (Object.getPrototypeOf(meta) !== Object.prototype && Object.getPrototypeOf(meta) !== null)) {
    throw new DomainError('INVALID_AUDIT');
  }

  const schema = schemas[action];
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
