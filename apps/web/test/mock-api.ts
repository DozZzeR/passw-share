import { vi } from 'vitest';
import type {
  AccessGrant, AuditEvent, Group, Project, PublicUser, SecretSummary, Workspace,
} from '../src/shared/model/types';

/** Network-boundary mock: the only thing these tests fake is the global `fetch`. */
export interface MockCall {
  method: string;
  /** Path without the `/api` prefix, e.g. `/secrets/s1/reveal`. */
  path: string;
  search: string;
  body: unknown;
  init: RequestInit;
  headers: Record<string, string>;
}

export interface MockReply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** Raw non-JSON body, e.g. an HTML error page. */
  text?: string;
}

export type Route = MockReply | ((call: MockCall) => MockReply | Promise<MockReply>);

export const reply = (body: unknown, status = 200, headers: Record<string, string> = {}): MockReply =>
  ({ status, body, headers });
export const fail = (status: number, error: string, headers: Record<string, string> = {}): MockReply =>
  ({ status, body: { error }, headers });

function toResponse({ status = 200, body, headers = {}, text }: MockReply): Response {
  if (status === 204) return new Response(null, { status, headers });
  if (text !== undefined) return new Response(text, { status, headers: { 'content-type': 'text/html', ...headers } });
  return new Response(JSON.stringify(body ?? null), {
    status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

function matches(pattern: string, method: string, path: string): boolean {
  const [routeMethod, routePath = ''] = pattern.split(' ');
  if (routeMethod !== method) return false;
  const regex = new RegExp(`^${routePath.replace(/:[^/]+/g, '[^/]+')}$`);
  return regex.test(path);
}

/** Installs a fetch mock. Route keys look like `GET /secrets` or `POST /secrets/:id/reveal`. */
export function mockApi(initial: Record<string, Route>) {
  const routes: Record<string, Route> = { ...initial };
  const calls: MockCall[] = [];

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), 'http://localhost:5173');
    const method = init.method ?? 'GET';
    const path = url.pathname.replace(/^\/api/, '');
    const headers = { ...(init.headers as Record<string, string> | undefined) };
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : init.body;
    const call: MockCall = { method, path, search: url.search, body, init, headers };
    calls.push(call);
    const key = Object.keys(routes).find((pattern) => matches(pattern, method, path));
    const route = key ? routes[key] : undefined;
    if (!route) return toResponse(fail(404, 'NOT_FOUND'));
    return toResponse(typeof route === 'function' ? await route(call) : route);
  });
  vi.stubGlobal('fetch', fetchMock);

  return {
    calls,
    fetchMock,
    set(pattern: string, route: Route) {
      routes[pattern] = route;
    },
    callsTo(method: string, pathPrefix: string) {
      return calls.filter((call) => call.method === method && call.path.startsWith(pathPrefix));
    },
  };
}

/** A promise you resolve by hand, to hold a response in flight. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export const regularUser: PublicUser = {
  id: 'u1', email: 'dev@example.test', name: 'Dana Dev', systemRole: 'user', status: 'active',
};
export const adminUser: PublicUser = {
  id: 'a1', email: 'admin@example.test', name: 'Ada Admin', systemRole: 'admin', status: 'active',
};

export const workspaces: Workspace[] = [
  { id: 'w1', kind: 'personal', name: 'Personal', ownerUserId: 'u1' },
  { id: 'w2', kind: 'company', name: 'Acme', },
];

export const groups: Group[] = [
  { id: 'grp1', name: 'DevOps', memberUserIds: ['u1'] },
];

export const projects: Project[] = [
  { id: 'p1', workspaceId: 'w1', name: 'Personal', createdBy: 'u1', isPersonal: true },
  { id: 'p2', workspaceId: 'w2', name: 'Team Apollo', createdBy: 'u1', isPersonal: false },
];

export const secretsByProject: Record<string, SecretSummary[]> = {
  p1: [
    { id: 's1', projectId: 'p1', title: 'GitHub', domain: 'github.com', username: 'dana', version: 3 },
    { id: 's2', projectId: 'p1', title: 'AWS root', domain: 'aws.amazon.com', username: 'root', version: 1 },
  ],
  p2: [{ id: 's9', projectId: 'p2', title: 'Staging DB', domain: 'db.internal', username: 'app', version: 7 }],
};

export const sampleGrant: AccessGrant = {
  id: 'g1', targetType: 'project', targetId: 'p1', principalType: 'user', principalId: 'u2',
  level: 'read', grantedBy: 'u1', createdAt: '2026-11-22T10:00:00.000Z', revokedAt: null,
};

export const auditEvents: AuditEvent[] = [
  {
    id: 'e1', occurredAt: '2026-11-22T09:00:00.000Z', actorId: 'u1', action: 'secret.revealed',
    targetType: 'secret', targetId: 's1', meta: { projectId: 'p1', categoryId: null, version: 3 },
  },
];

/** Routes for a signed-in session with the standard fixtures. */
export function sessionRoutes(user: PublicUser): Record<string, Route> {
  return {
    'GET /me': reply(user),
    'GET /me/personal-layout': reply({ version: 0, sort: 'title-asc', folders: [] }),
    'GET /workspaces': reply(workspaces),
    'GET /groups': reply(groups),
    'GET /admin/agents': reply([]),
    'GET /projects': reply(projects),
    'GET /projects/:id/categories': reply([]),
    'GET /projects/:id/members': reply([]),
    'GET /projects/:id/transfer': reply({ transfer: null }),
    'GET /projects/:id/eligible-principals': reply({ members: [], groups: [], roles: [], agents: [] }),
    'GET /projects/:id/access': reply({ projectId: 'p2', members: [] }),
    'GET /grants': reply([]),
    'GET /secrets': (call) => {
      const projectId = new URLSearchParams(call.search).get('projectId');
      return reply(projectId ? secretsByProject[projectId] ?? [] : Object.values(secretsByProject).flat());
    },
    'POST /secrets/:id/reveal': (call) => reply({ password: `pw-for-${call.path.split('/')[2]}`, notes: 'n' }),
    'POST /auth/logout': { status: 204 },
  };
}
