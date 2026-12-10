import type { ChromeStorageArea } from '../shared/chrome.d.ts';
import { SERVER_DESCRIPTION_MAX } from '../shared/types.js';
import type { Id, ServerProfile, UnlockMode } from '../shared/types.js';
import { canonicalizeDomain, validateApiBaseUrl } from '../shared/url.js';
import { isEncryptedTokenVault } from './vault-crypto.js';
import type { EncryptedTokenVault } from './vault-crypto.js';

const LEGACY_API_URL_KEY = 'passwshare_api_base_url';
const SETTINGS_KEY = 'passwshare_settings_v2';
export const DEFAULT_PROFILE_ID = 'default';
export const DEFAULT_IDLE_LOCK_MINUTES = 15;

export function layoutCacheStorage() {
  return typeof chrome === 'undefined' ? undefined : chrome.storage?.local;
}

export interface PersistedSettings {
  profiles: ServerProfile[];
  activeProfileId: Id | null;
  unlockMode: UnlockMode;
  idleLockMinutes: number;
  encryptedVault: EncryptedTokenVault | null;
  savePromptEnabled: boolean;
  neverSaveDomains: string[];
}

export interface ProfileOptions {
  profileId?: Id;
  label?: string;
  description?: string;
}

function cleanDescription(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().slice(0, SERVER_DESCRIPTION_MAX);
  return trimmed || undefined;
}

function withDescription(profile: ServerProfile, description: string | undefined): ServerProfile {
  const next: ServerProfile = { id: profile.id, label: profile.label, apiBaseUrl: profile.apiBaseUrl };
  if (description) next.description = description;
  return next;
}

export interface SettingsStore {
  load(): Promise<PersistedSettings>;
  getApiBaseUrl(profileId?: Id): Promise<string | null>;
  /** `description`: undefined keeps the current one, an empty string clears it. */
  setApiBaseUrl(rawUrl: string, options?: ProfileOptions): Promise<ServerProfile>;
  setActiveProfile(profileId: Id): Promise<ServerProfile>;
  removeProfile(profileId: Id): Promise<PersistedSettings>;
  setUnlockSettings(update: {
    unlockMode: UnlockMode;
    idleLockMinutes?: number;
    encryptedVault?: EncryptedTokenVault | null;
  }): Promise<PersistedSettings>;
  setEncryptedVault(vault: EncryptedTokenVault | null): Promise<void>;
  setSavePromptSettings(update: {
    enabled?: boolean;
    addNeverDomain?: string;
    removeNeverDomain?: string;
  }): Promise<PersistedSettings>;
}

function defaultLabelForUrl(apiBaseUrl: string): string {
  try {
    return new URL(apiBaseUrl).host;
  } catch {
    return 'Server';
  }
}

function isUnlockMode(value: unknown): value is UnlockMode {
  return value === 'session' || value === 'idle_lock' || value === 'master_password';
}

function sanitizeDomains(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<string>();
  for (const item of raw) {
    const normalized = canonicalizeDomain(item);
    if (normalized) unique.add(normalized);
    if (unique.size >= 500) break;
  }
  return [...unique].sort();
}

function sanitizeProfile(raw: unknown): ServerProfile | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.id !== 'string' || !item.id || typeof item.apiBaseUrl !== 'string') return null;
  try {
    const apiBaseUrl = validateApiBaseUrl(item.apiBaseUrl);
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : defaultLabelForUrl(apiBaseUrl);
    return withDescription({ id: item.id, label, apiBaseUrl }, cleanDescription(item.description));
  } catch {
    return null;
  }
}

function makeProfileId(): Id {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return `srv_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The ONLY module in apps/extension allowed to access `chrome.storage.local`.
 * Stores non-secret server profiles, unlock mode preferences, and — exclusively in
 * `master_password` mode — an AES-256-GCM encrypted refresh-token bundle (never plaintext tokens).
 */
export function createSettingsStore(localArea: ChromeStorageArea): SettingsStore {
  const persist = async (next: PersistedSettings): Promise<PersistedSettings> => {
    await localArea.set({ [SETTINGS_KEY]: next });
    return next;
  };

  const load = async (): Promise<PersistedSettings> => {
    const stored = await localArea.get([SETTINGS_KEY, LEGACY_API_URL_KEY]);
    const rawV2 = stored[SETTINGS_KEY];
    if (typeof rawV2 === 'object' && rawV2 !== null) {
      const candidate = rawV2 as Record<string, unknown>;
      const profiles = Array.isArray(candidate.profiles)
        ? candidate.profiles.map(sanitizeProfile).filter((p): p is ServerProfile => p !== null)
        : [];
      const activeProfileId = typeof candidate.activeProfileId === 'string' &&
        profiles.some((p) => p.id === candidate.activeProfileId)
        ? candidate.activeProfileId
        : (profiles[0]?.id ?? null);
      const unlockMode = isUnlockMode(candidate.unlockMode) ? candidate.unlockMode : 'session';
      const rawMinutes = typeof candidate.idleLockMinutes === 'number' && Number.isFinite(candidate.idleLockMinutes)
        ? Math.min(240, Math.max(1, Math.round(candidate.idleLockMinutes)))
        : DEFAULT_IDLE_LOCK_MINUTES;
      const encryptedVault = isEncryptedTokenVault(candidate.encryptedVault) ? candidate.encryptedVault : null;
      const savePromptEnabled = typeof candidate.savePromptEnabled === 'boolean' ? candidate.savePromptEnabled : true;
      const neverSaveDomains = sanitizeDomains(candidate.neverSaveDomains);
      return {
        profiles, activeProfileId, unlockMode, idleLockMinutes: rawMinutes, encryptedVault,
        savePromptEnabled, neverSaveDomains,
      };
    }

    // One-time migration from legacy single-server `passwshare_api_base_url` key.
    const legacy = stored[LEGACY_API_URL_KEY];
    if (typeof legacy === 'string') {
      try {
        const apiBaseUrl = validateApiBaseUrl(legacy);
        const migrated: PersistedSettings = {
          profiles: [{ id: DEFAULT_PROFILE_ID, label: defaultLabelForUrl(apiBaseUrl), apiBaseUrl }],
          activeProfileId: DEFAULT_PROFILE_ID,
          unlockMode: 'session',
          idleLockMinutes: DEFAULT_IDLE_LOCK_MINUTES,
          encryptedVault: null,
          savePromptEnabled: true,
          neverSaveDomains: [],
        };
        await persist(migrated);
        await localArea.remove(LEGACY_API_URL_KEY);
        return migrated;
      } catch {
        // Ignore invalid legacy URL.
      }
    }

    return {
      profiles: [],
      activeProfileId: null,
      unlockMode: 'session',
      idleLockMinutes: DEFAULT_IDLE_LOCK_MINUTES,
      encryptedVault: null,
      savePromptEnabled: true,
      neverSaveDomains: [],
    };
  };

  return {
    load,

    async getApiBaseUrl(profileId?: Id): Promise<string | null> {
      const state = await load();
      const targetId = profileId ?? state.activeProfileId;
      if (!targetId) return null;
      return state.profiles.find((p) => p.id === targetId)?.apiBaseUrl ?? null;
    },

    async setApiBaseUrl(rawUrl: string, options: ProfileOptions = {}): Promise<ServerProfile> {
      const apiBaseUrl = validateApiBaseUrl(rawUrl);
      const state = await load();
      const label = options.label?.trim() || defaultLabelForUrl(apiBaseUrl);

      // Update existing profile by explicit id, or reuse a profile with the exact same apiBaseUrl.
      const existingById = options.profileId
        ? state.profiles.find((p) => p.id === options.profileId)
        : undefined;
      const existingByUrl = !options.profileId
        ? state.profiles.find((p) => p.apiBaseUrl === apiBaseUrl)
        : undefined;
      const target = existingById ?? existingByUrl;

      let profile: ServerProfile;
      let profiles: ServerProfile[];
      if (target) {
        profile = withDescription({
          id: target.id,
          label: options.label?.trim() ? options.label.trim() : target.label,
          apiBaseUrl,
        }, options.description === undefined ? target.description : cleanDescription(options.description));
        profiles = state.profiles.map((p) => (p.id === target.id ? profile : p));
      } else {
        const id = state.profiles.length === 0 ? DEFAULT_PROFILE_ID : makeProfileId();
        profile = withDescription({ id, label, apiBaseUrl }, cleanDescription(options.description));
        profiles = [...state.profiles, profile];
      }

      await persist({ ...state, profiles, activeProfileId: profile.id });
      return profile;
    },

    async setActiveProfile(profileId: Id): Promise<ServerProfile> {
      const state = await load();
      const found = state.profiles.find((p) => p.id === profileId);
      if (!found) throw new Error('PROFILE_NOT_FOUND');
      await persist({ ...state, activeProfileId: found.id });
      return found;
    },

    async removeProfile(profileId: Id): Promise<PersistedSettings> {
      const state = await load();
      const profiles = state.profiles.filter((p) => p.id !== profileId);
      const activeProfileId = state.activeProfileId === profileId
        ? (profiles[0]?.id ?? null)
        : state.activeProfileId;
      return persist({ ...state, profiles, activeProfileId });
    },

    async setUnlockSettings(update): Promise<PersistedSettings> {
      const state = await load();
      const idleLockMinutes = update.idleLockMinutes !== undefined
        ? Math.min(240, Math.max(1, Math.round(update.idleLockMinutes)))
        : state.idleLockMinutes;
      const encryptedVault = update.encryptedVault !== undefined
        ? update.encryptedVault
        : (update.unlockMode === 'master_password' ? state.encryptedVault : null);
      return persist({
        ...state,
        unlockMode: update.unlockMode,
        idleLockMinutes,
        encryptedVault,
      });
    },

    async setEncryptedVault(vault: EncryptedTokenVault | null): Promise<void> {
      const state = await load();
      await persist({ ...state, encryptedVault: vault });
    },

    async setSavePromptSettings(update): Promise<PersistedSettings> {
      const state = await load();
      const domains = new Set(state.neverSaveDomains);
      const toAdd = canonicalizeDomain(update.addNeverDomain);
      if (toAdd && domains.size < 500) domains.add(toAdd);
      const toRemove = canonicalizeDomain(update.removeNeverDomain);
      if (toRemove) domains.delete(toRemove);
      return persist({
        ...state,
        savePromptEnabled: update.enabled ?? state.savePromptEnabled,
        neverSaveDomains: [...domains].sort(),
      });
    },
  };
}
