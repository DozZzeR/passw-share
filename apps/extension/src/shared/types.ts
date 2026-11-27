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

export type UnlockMode = 'session' | 'idle_lock' | 'master_password';

export interface ServerProfile {
  id: Id;
  label: string;
  apiBaseUrl: string;
}

export interface ProfileStatus extends ServerProfile {
  user: PublicUser | null;
}

export interface SessionStatus {
  apiBaseUrl: string | null;
  user: PublicUser | null;
  profiles: ProfileStatus[];
  activeProfileId: Id | null;
  unlockMode: UnlockMode;
  idleLockMinutes: number;
  locked: boolean;
  hasEncryptedVault: boolean;
}

export type ExtRequest =
  | { type: 'GET_STATUS' }
  | { type: 'SET_API_BASE_URL'; url: string; label?: string; profileId?: Id }
  | { type: 'LOGIN'; email: string; password: string; url?: string; label?: string; profileId?: Id }
  | { type: 'CONNECT_WITH_CODE'; url: string; code: string; label?: string; profileId?: Id }
  | { type: 'LOGOUT'; profileId?: Id }
  | { type: 'SWITCH_PROFILE'; profileId: Id }
  | { type: 'REMOVE_PROFILE'; profileId: Id }
  | { type: 'SET_UNLOCK_MODE'; mode: UnlockMode; idleLockMinutes?: number; masterPassword?: string }
  | { type: 'UNLOCK_VAULT'; masterPassword: string }
  | { type: 'LOCK_NOW' }
  | { type: 'RESET_ENCRYPTED_VAULT' }
  | { type: 'LIST_PROJECTS'; profileId?: Id }
  | { type: 'LIST_CATEGORIES'; projectId: Id; profileId?: Id }
  | { type: 'LIST_SECRETS'; projectId?: Id; domain?: string; profileId?: Id }
  | { type: 'REVEAL_SECRET'; secretId: Id; profileId?: Id }
  | { type: 'CREATE_SECRET'; input: CreateSecretInput; profileId?: Id }
  | { type: 'SCHEDULE_CLIPBOARD_CLEAR'; expectedValue: string; delayMs?: number }
  | { type: 'GET_DOMAIN_CANDIDATES' }
  | { type: 'REVEAL_FOR_FILL'; secretId: Id }
  | { type: 'OFFSCREEN_CLEAR_CLIPBOARD'; expectedValue: string };

export type ExtResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number; retryAfterSeconds?: number };

export const CLIPBOARD_CLEAR_MS = 45_000;
export const AUTO_HIDE_MS = 30_000;
