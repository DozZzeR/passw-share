import type { SavedLayout } from '@passw-share/core';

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
  /** Short free text under the project name (optional). */
  description?: string;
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
  knownBy?: readonly { id: Id; name: string }[];
}

export interface SecretPayload {
  password: string;
  notes?: string;
  fields?: Record<string, string>;
  /** Login page, returned by an explicit reveal only (never in summaries); `domain` is its hostname. */
  url?: string;
}

/** Minimal metadata allowed to enter a webpage's content script (never includes password/url/notes). */
export interface DomainCandidate {
  id: Id;
  title: string;
  username?: string;
  serverLabel?: string;
}

/** Minimal probe response for showing the unobtrusive green corner indicator without allocating fill handles. */
export interface DomainProbeResult {
  hasCandidates: boolean;
  count: number;
  serverLabel?: string;
}

/** Ephemeral pending-save draft surfaced strictly to the trusted extension popup (never to content scripts). */
export interface PendingSaveSummary {
  id: Id;
  domain: string;
  origin: string;
  username: string;
  password: string;
  expiresAt: number;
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

export type UpdateSecretInput = Omit<CreateSecretInput, 'projectId' | 'categoryId'> & {
  expectedVersion: number;
  preserveUrl?: boolean;
  revokeShares?: boolean;
  /** IDs from `knownBy` as shown to the user; the server answers 409 if access changed since. */
  sharesSeen?: readonly Id[];
};

export interface ServerProfile {
  id: Id;
  label: string;
  apiBaseUrl: string;
  /** Free text the user keeps about this server. Stored only in the extension. */
  description?: string;
}

export const SERVER_DESCRIPTION_MAX = 500;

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
  savePromptEnabled?: boolean;
  neverSaveDomains?: string[];
}

/** Same minimum as the account password: the encrypted vault can be guessed offline. */
export const MASTER_PASSWORD_MIN_LENGTH = 12;

export type ExtRequest =
  | { type: 'GET_BACKUP_RIGHTS'; projectId: Id; profileId?: Id }
  | { type: 'VAULT_BACKUP'; action: 'import' | 'export'; projectId: Id; password: string; code?: string; archive?: unknown; profileId?: Id }
  | { type: 'GET_PERSONAL_LAYOUT'; profileId?: Id }
  | { type: 'SAVE_PERSONAL_LAYOUT'; layout: SavedLayout; profileId?: Id }
  | { type: 'GET_WEB_APP_URL'; profileId: Id }
  | { type: 'GET_STATUS' }
  | { type: 'SET_API_BASE_URL'; url: string; label?: string; description?: string; profileId?: Id }
  | { type: 'LOGIN'; email: string; password: string; code?: string; url?: string; label?: string; description?: string; profileId?: Id }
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
  | { type: 'UPDATE_SECRET'; secretId: Id; input: UpdateSecretInput; profileId?: Id }
  | { type: 'CREATE_SECRET'; input: CreateSecretInput; profileId?: Id; pendingSaveId?: Id; pendingSaveTabId?: number; pendingSaveOrigin?: string }
  | { type: 'SCHEDULE_CLIPBOARD_CLEAR'; expectedValue: string; delayMs?: number }
  | { type: 'SET_SAVE_PROMPT_SETTINGS'; enabled?: boolean; addNeverDomain?: string; removeNeverDomain?: string }
  | { type: 'GET_PENDING_SAVE'; tabId?: number; origin?: string }
  | { type: 'DISCARD_PENDING_SAVE'; pendingSaveId?: Id; tabId?: number; domain?: string; neverForDomain?: boolean }
  | { type: 'CHECK_DOMAIN_CANDIDATES' }
  | { type: 'GET_DOMAIN_CANDIDATES' }
  | { type: 'REVEAL_FOR_FILL'; secretId: Id }
  | { type: 'STAGE_PENDING_SAVE'; username: string; password: string }
  | { type: 'OFFSCREEN_CLEAR_CLIPBOARD'; digest: string; salt: string };

export type ExtResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number; retryAfterSeconds?: number };

export const CLIPBOARD_CLEAR_MS = 45_000;
export const AUTO_HIDE_MS = 30_000;
export const PENDING_SAVE_TTL_MS = 120_000;
