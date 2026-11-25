import type { ChromeStorageArea } from '../shared/chrome.d.ts';
import { validateApiBaseUrl } from '../shared/url.js';

const API_URL_KEY = 'passwshare_api_base_url';

export interface SettingsStore {
  getApiBaseUrl(): Promise<string | null>;
  setApiBaseUrl(rawUrl: string): Promise<string>;
}

/**
 * The ONLY module in apps/extension allowed to access `chrome.storage.local`.
 * Persists strictly the non-secret self-hosted server URL — never tokens, passwords, or secrets.
 */
export function createSettingsStore(localArea: ChromeStorageArea): SettingsStore {
  return {
    async getApiBaseUrl(): Promise<string | null> {
      const stored = await localArea.get(API_URL_KEY);
      const raw = stored[API_URL_KEY];
      if (typeof raw !== 'string') return null;
      try {
        return validateApiBaseUrl(raw);
      } catch {
        return null;
      }
    },
    async setApiBaseUrl(rawUrl: string): Promise<string> {
      const normalized = validateApiBaseUrl(rawUrl);
      await localArea.set({ [API_URL_KEY]: normalized });
      return normalized;
    },
  };
}
