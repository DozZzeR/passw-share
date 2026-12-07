import type { ChromeStorageArea } from '../shared/chrome.d.ts';
import type { Id, PublicUser } from '../shared/types.js';
import { DEFAULT_PROFILE_ID } from './settings-store.js';

const LEGACY_SESSION_KEY = 'passwshare_session';
const SESSIONS_KEY = 'passwshare_sessions_v2';
const LAST_ACTIVITY_KEY = 'passwshare_last_activity_at';
const VAULT_KEY_KEY = 'passwshare_vault_key';

/** Raw AES key of the master-password vault, kept in RAM-only session storage so an idle SW restart does not lock. */
export interface StoredVaultKey {
  keyB64: string;
  saltB64: string;
}

export interface StoredSession {
  profileId: Id;
  apiBaseUrl: string;
  generation: number;
  accessToken: string;
  refreshToken: string;
  user: PublicUser;
}

export interface SessionStore {
  get(profileId: Id): Promise<StoredSession | null>;
  getAll(): Promise<Record<Id, StoredSession>>;
  set(session: StoredSession): Promise<void>;
  delete(profileId: Id): Promise<void>;
  clearAll(): Promise<void>;
  getLastActivityAt(): Promise<number | null>;
  setLastActivityAt(timestampMs: number): Promise<void>;
  getVaultKey(): Promise<StoredVaultKey | null>;
  setVaultKey(key: StoredVaultKey | null): Promise<void>;
}

function isStoredSession(value: unknown, fallbackProfileId?: Id): value is StoredSession {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  const hasProfile = typeof candidate.profileId === 'string' || fallbackProfileId !== undefined;
  return hasProfile &&
    typeof candidate.apiBaseUrl === 'string' &&
    typeof candidate.generation === 'number' &&
    typeof candidate.accessToken === 'string' &&
    typeof candidate.refreshToken === 'string' &&
    typeof candidate.user === 'object' && candidate.user !== null;
}

/**
 * Stores bearer/refresh tokens for all active server profiles strictly in RAM-only `chrome.storage.session`.
 * Automatically migrates legacy single-server `passwshare_session` into `default` profile on first read.
 */
export function createSessionStore(sessionArea: ChromeStorageArea): SessionStore {
  const loadMap = async (): Promise<Record<Id, StoredSession>> => {
    const stored = await sessionArea.get([SESSIONS_KEY, LEGACY_SESSION_KEY]);
    const rawV2 = stored[SESSIONS_KEY];
    if (typeof rawV2 === 'object' && rawV2 !== null) {
      const map: Record<Id, StoredSession> = {};
      for (const [profileId, entry] of Object.entries(rawV2 as Record<string, unknown>)) {
        if (isStoredSession(entry, profileId)) {
          map[profileId] = { ...entry, profileId };
        }
      }
      return map;
    }

    const legacy = stored[LEGACY_SESSION_KEY];
    if (isStoredSession(legacy, DEFAULT_PROFILE_ID)) {
      const migrated: Record<Id, StoredSession> = {
        [DEFAULT_PROFILE_ID]: { ...legacy, profileId: DEFAULT_PROFILE_ID },
      };
      await sessionArea.set({ [SESSIONS_KEY]: migrated });
      await sessionArea.remove(LEGACY_SESSION_KEY);
      return migrated;
    }

    return {};
  };

  return {
    async get(profileId: Id): Promise<StoredSession | null> {
      const all = await loadMap();
      return all[profileId] ?? null;
    },

    getAll: loadMap,

    async set(session: StoredSession): Promise<void> {
      const all = await loadMap();
      all[session.profileId] = session;
      await sessionArea.set({ [SESSIONS_KEY]: all });
    },

    async delete(profileId: Id): Promise<void> {
      const all = await loadMap();
      if (!(profileId in all)) return;
      delete all[profileId];
      await sessionArea.set({ [SESSIONS_KEY]: all });
    },

    async clearAll(): Promise<void> {
      await sessionArea.remove([SESSIONS_KEY, LEGACY_SESSION_KEY, LAST_ACTIVITY_KEY, VAULT_KEY_KEY]);
    },

    async getLastActivityAt(): Promise<number | null> {
      const stored = await sessionArea.get(LAST_ACTIVITY_KEY);
      const ts = stored[LAST_ACTIVITY_KEY];
      return typeof ts === 'number' && Number.isFinite(ts) ? ts : null;
    },

    async setLastActivityAt(timestampMs: number): Promise<void> {
      await sessionArea.set({ [LAST_ACTIVITY_KEY]: timestampMs });
    },
  
    async getVaultKey(): Promise<StoredVaultKey | null> {
      const stored = await sessionArea.get(VAULT_KEY_KEY);
      const raw = stored[VAULT_KEY_KEY] as Partial<StoredVaultKey> | undefined;
      return raw && typeof raw.keyB64 === 'string' && typeof raw.saltB64 === 'string'
        ? { keyB64: raw.keyB64, saltB64: raw.saltB64 }
        : null;
    },

    async setVaultKey(key: StoredVaultKey | null): Promise<void> {
      if (key) await sessionArea.set({ [VAULT_KEY_KEY]: key });
      else await sessionArea.remove(VAULT_KEY_KEY);
    },
  };
}
