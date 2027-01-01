import { formatWait } from '../../../shared/wait.mjs';
import { MASTER_PASSWORD_MIN_LENGTH } from '../shared/types.js';
import type { ExtRequest, ExtResponse } from '../shared/types.js';
import { extractFillableHostname, extractSafeTabOrigin, originPermissionPattern } from '../shared/url.js';

export class PopupError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
    readonly retryAfterSeconds?: number,
  ) {
    super(code);
    this.name = 'PopupError';
  }
}

export interface ActiveTabInfo {
  windowId?: number;
  title?: string;
  tabId?: number;
  url?: string;
  hostname?: string;
}

export interface PopupTransport {
  send<T>(message: ExtRequest): Promise<T>;
  getActiveTab(): Promise<ActiveTabInfo>;
  requestHostPermission(apiBaseUrl: string): Promise<boolean>;
}

export function createChromeTransport(): PopupTransport {
  return {
    async send<T>(message: ExtRequest): Promise<T> {
      if (typeof chrome === 'undefined') throw new PopupError('RUNTIME_UNAVAILABLE');
      const response = await chrome.runtime.sendMessage<ExtResponse<T>>(message);
      if (!response) throw new PopupError('NO_RESPONSE');
      if (!response.ok) throw new PopupError(response.error, response.status, response.retryAfterSeconds);
      return response.data;
    },

    async getActiveTab(): Promise<ActiveTabInfo> {
      if (typeof chrome === 'undefined' || !chrome.tabs) return {};
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const rawUrl = tab?.url;
        const url = extractSafeTabOrigin(rawUrl) ?? undefined;
        const hostname = extractFillableHostname(rawUrl) ?? undefined;
        return {
          ...(tab?.windowId !== undefined ? { windowId: tab.windowId } : {}),
          ...(url && tab?.title ? { title: tab.title } : {}),
          ...(typeof tab?.id === 'number' ? { tabId: tab.id } : {}),
          ...(url ? { url } : {}),
          ...(hostname ? { hostname } : {}),
        };
      } catch {
        return {};
      }
    },

    async requestHostPermission(apiBaseUrl: string): Promise<boolean> {
      if (typeof chrome === 'undefined' || !chrome.permissions) return true;
      try {
        return await chrome.permissions.request({ origins: [originPermissionPattern(apiBaseUrl)] });
      } catch {
        return false;
      }
    },
  };
}

export function formatPopupError(error: unknown): string {
  if (error instanceof PopupError) {
    if (error.code === 'HTTPS_REQUIRED') return 'Server URL must use HTTPS (or http://localhost for local dev).';
    if (error.code === 'INVALID_API_URL') return 'Enter a valid server URL (e.g. https://vault.example.com/api).';
    if (error.code === 'API_PATH_HINT') return 'Server returned a non-API response. Try adding /api to the Server API URL (e.g. http://localhost:8080/api).';
    if (error.code === 'INVALID_SECRET_URL') return 'Enter a valid HTTP(S) URL without embedded credentials.';
    if (error.code === 'INVALID_CONNECT_STRING') return 'Paste a valid connect string starting with passwshare://connect?...';
    if (error.code === 'INVALID_MASTER_PASSWORD') return 'Incorrect master password.';
    if (error.code === 'WEAK_MASTER_PASSWORD') return `Master password must be at least ${MASTER_PASSWORD_MIN_LENGTH} characters.`;
    if (error.code === 'LOCKED') return 'Vault is locked. Unlock with your master password or sign in again.';
    if (error.code === 'PROFILE_CHANGED') return 'Active server changed. Re-open the menu to fill.';
    if (error.code === 'PENDING_SAVE_EXPIRED') return 'Pending login expired or changed. Please re-enter the password if you still want to save it.';
    if (error.code === 'NETWORK_ERROR') return 'Cannot reach the server. Check its address and your connection.';
    if (error.code === 'AUTHENTICATION_FAILED') return 'Invalid credentials or session expired.';
    if (error.code === 'TOTP_REQUIRED') return 'Enter the code from your authenticator app.';
    if (error.code === 'TOTP_INVALID') return 'That code is wrong or already used. Wait for the next one and retry.';
    if (error.code === 'FORBIDDEN') return 'You do not have permission for this action.';
    if (error.code === 'RATE_LIMITED') {
      return error.retryAfterSeconds
        ? `Too many requests. Retry in ${formatWait(error.retryAfterSeconds)}.`
        : 'Too many requests. Please wait.';
    }
    return `Error: ${error.code}`;
  }
  return error instanceof Error ? error.message : 'Unexpected error.';
}
