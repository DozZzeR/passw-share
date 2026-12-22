/**
 * The only module in apps/web/src allowed to perform network I/O.
 * Cookie session (`credentials: 'include'`), JSON in/out, typed errors, global 401 hook.
 */
export const API_BASE = '/api';

/** Resolves the public API base URL of the exact server currently serving this Web Admin. */
export function resolvePublicApiBaseUrl(): string {
  const origin = typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : 'http://localhost';
  return new URL(API_BASE, origin).href.replace(/\/+$/, '');
}

export interface ApiIssue {
  path: string;
  code: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly retryAfterSeconds?: number,
    readonly issues?: readonly ApiIssue[],
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type QueryValue = string | number | boolean | undefined | null;

export interface RequestOptions {
  method?: HttpMethod;
  body?: unknown;
  query?: Readonly<Record<string, QueryValue>>;
  signal?: AbortSignal;
}

type UnauthorizedListener = () => void;
let unauthorizedListener: UnauthorizedListener | null = null;

/** Registers the session-drop handler; returns an unsubscribe function. */
export function setOnUnauthorized(listener: UnauthorizedListener | null): () => void {
  unauthorizedListener = listener;
  return () => {
    if (unauthorizedListener === listener) unauthorizedListener = null;
  };
}

/** A 401 here means "wrong credentials", not "session expired". */
const credentialPaths = new Set(['/auth/login']);
const errorCodePattern = /^[A-Z][A-Z_]{1,63}$/;

/** Strict API schemas reject empty or null params, so they are dropped instead of being sent. */
export function buildUrl(path: string, query?: RequestOptions['query']): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null || value === '') continue;
    params.append(key, String(value));
  }
  const search = params.toString();
  return `${API_BASE}${path}${search ? `?${search}` : ''}`;
}

async function readJson(response: Response): Promise<unknown> {
  const type = response.headers.get('content-type') ?? '';
  if (!type.toLowerCase().includes('application/json')) return undefined;
  try {
    return (await response.json()) as unknown;
  } catch {
    return undefined;
  }
}

function parseRetryAfter(header: string | null): number | undefined {
  const value = header?.trim();
  return value && /^\d+$/.test(value) ? Number.parseInt(value, 10) : undefined;
}

function isIssue(value: unknown): value is ApiIssue {
  if (typeof value !== 'object' || value === null) return false;
  const { path, code } = value as Record<string, unknown>;
  return typeof path === 'string' && typeof code === 'string';
}

function parseIssues(value: unknown): ApiIssue[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter(isIssue).map(({ path, code }) => ({ path, code }));
}

function fallbackCode(status: number): string {
  if (status >= 500) return 'INTERNAL_ERROR';
  if (status === 401) return 'AUTHENTICATION_FAILED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status === 429) return 'RATE_LIMITED';
  return 'BAD_REQUEST';
}

/** Never forwards raw bodies: only a well-formed error code, issue paths and Retry-After survive. */
function toApiError(response: Response, data: unknown): ApiError {
  const body = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
  const raw = body.error;
  const code = response.status < 500 && typeof raw === 'string' && errorCodePattern.test(raw)
    ? raw
    : fallbackCode(response.status);
  const retryAfter = response.status === 429 ? parseRetryAfter(response.headers.get('retry-after')) : undefined;
  return new ApiError(response.status, code, retryAfter, parseIssues(body.issues));
}

/**
 * Whether the server offers a download. The content type is checked too: a development server answers
 * any unknown path with the web app itself.
 */
export async function downloadExists(path: string, contentType: string): Promise<boolean> {
  try {
    const response = await fetch(path, { method: 'HEAD', cache: 'no-store' });
    return response.ok && (response.headers.get('content-type') ?? '').startsWith(contentType);
  } catch {
    return false;
  }
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const init: RequestInit = { method: options.method ?? 'GET', credentials: 'include', headers };
  if (options.signal) init.signal = options.signal;
  // Fastify rejects `Content-Type: application/json` with an empty body, so bodiless calls send no type.
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(buildUrl(path, options.query), init);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError(0, 'NETWORK_ERROR');
  }

  if (response.status === 204) return undefined as T;
  const data = await readJson(response);
  if (response.ok) {
    if (data === undefined) throw new ApiError(response.status, 'INTERNAL_ERROR');
    return data as T;
  }
  const error = toApiError(response, data);
  if (response.status === 401 && !credentialPaths.has(path)) unauthorizedListener?.();
  throw error;
}
