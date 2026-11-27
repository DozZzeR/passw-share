export type Id = string;

export interface PublicUser {
  id: Id;
  email: string;
  name: string;
  systemRole: 'super_admin' | 'admin' | 'user';
  status: 'invited' | 'active' | 'disabled';
}

export interface Project {
  id: Id;
  workspaceId: Id;
  name: string;
  createdBy: Id;
  isPersonal: boolean;
}

export interface Category {
  id: Id;
  projectId: Id;
  name: string;
  slug: string;
}

export interface SecretSummary {
  id: Id;
  projectId: Id;
  categoryId?: Id;
  title: string;
  domain?: string;
  username?: string;
  version: number;
}

export interface SecretPayload {
  password: string;
  notes?: string;
  fields?: Record<string, string>;
}

/** Minimal metadata allowed to enter a webpage's content script (never includes password/url/notes). */
export interface DomainCandidate {
  id: Id;
  title: string;
  username?: string;
}

export interface CreateSecretInput {
  projectId: Id;
  categoryId?: Id;
  title: string;
  url?: string;
  domain?: string;
  username?: string;
  payload: SecretPayload;
}

export interface SessionStatus {
  apiBaseUrl: string | null;
  user: PublicUser | null;
}

export type ExtRequest =
  | { type: 'GET_STATUS' }
  | { type: 'SET_API_BASE_URL'; url: string }
  | { type: 'LOGIN'; email: string; password: string }
  | { type: 'CONNECT_WITH_CODE'; url: string; code: string }
  | { type: 'LOGOUT' }
  | { type: 'LIST_PROJECTS' }
  | { type: 'LIST_CATEGORIES'; projectId: Id }
  | { type: 'LIST_SECRETS'; projectId?: Id; domain?: string }
  | { type: 'REVEAL_SECRET'; secretId: Id }
  | { type: 'CREATE_SECRET'; input: CreateSecretInput }
  | { type: 'SCHEDULE_CLIPBOARD_CLEAR'; expectedValue: string; delayMs?: number }
  | { type: 'GET_DOMAIN_CANDIDATES' }
  | { type: 'REVEAL_FOR_FILL'; secretId: Id }
  | { type: 'OFFSCREEN_CLEAR_CLIPBOARD'; expectedValue: string };

export type ExtResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number; retryAfterSeconds?: number };

export const CLIPBOARD_CLEAR_MS = 45_000;
export const AUTO_HIDE_MS = 30_000;
