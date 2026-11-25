import type { ChromeStorageArea } from '../shared/chrome.d.ts';
import type { PublicUser } from '../shared/types.js';

const SESSION_KEY = 'passwshare_session';

export interface StoredSession {
  apiBaseUrl: string;
  generation: number;
  accessToken: string;
  refreshToken: string;
  user: PublicUser;
}

export interface SessionStore {
  get(): Promise<StoredSession | null>;
  set(session: StoredSession): Promise<void>;
  clear(): Promise<void>;
}

function isStoredSession(value: unknown): value is StoredSession {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.apiBaseUrl === 'string' &&
    typeof candidate.generation === 'number' &&
    typeof candidate.accessToken === 'string' &&
    typeof candidate.refreshToken === 'string' &&
    typeof candidate.user === 'object' && candidate.user !== null;
}

/** Stores bearer/refresh tokens strictly in RAM-only `chrome.storage.session`. */
export function createSessionStore(sessionArea: ChromeStorageArea): SessionStore {
  return {
    async get(): Promise<StoredSession | null> {
      const stored = await sessionArea.get(SESSION_KEY);
      const value = stored[SESSION_KEY];
      return isStoredSession(value) ? value : null;
    },
    async set(session: StoredSession): Promise<void> {
      await sessionArea.set({ [SESSION_KEY]: session });
    },
    async clear(): Promise<void> {
      await sessionArea.remove(SESSION_KEY);
    },
  };
}
