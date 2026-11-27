import type { ChromeMessageSender } from '../shared/chrome.d.ts';
import type { DomainCandidate, ExtRequest, ExtResponse, SecretSummary } from '../shared/types.js';
import { extractFillableHostname } from '../shared/url.js';
import { ExtensionApiError } from './api-client.js';
import type { BackgroundApiClient } from './api-client.js';
import type { ClipboardManager } from './clipboard-manager.js';

function toCandidate({ id, title, username }: SecretSummary): DomainCandidate {
  return username !== undefined ? { id, title, username } : { id, title };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const contentScriptActions = new Set<ExtRequest['type']>(['GET_DOMAIN_CANDIDATES', 'REVEAL_FOR_FILL']);

/**
 * Central MV3 message router enforcing strict privilege separation:
 * - Popup-only actions reject any sender with `sender.tab` (compromised webpages cannot invoke them).
 * - Content-script actions derive hostname strictly from `sender.url` and re-verify domain ownership
 *   both before and after `POST /secrets/:id/reveal` (TOCTOU defence).
 */
export function createMessageRouter(
  runtimeId: string,
  client: BackgroundApiClient,
  clipboard: ClipboardManager,
) {
  return async function handleMessage(
    rawMessage: unknown,
    sender: ChromeMessageSender,
  ): Promise<ExtResponse> {
    if (sender.id !== runtimeId || !isObject(rawMessage) || typeof rawMessage.type !== 'string') {
      return { ok: false, error: 'FORBIDDEN' };
    }

    const message = rawMessage as ExtRequest;
    const fromContentScript = sender.tab !== undefined;
    if (fromContentScript && !contentScriptActions.has(message.type)) {
      return { ok: false, error: 'FORBIDDEN' };
    }

    try {
      switch (message.type) {
        case 'GET_STATUS':
          return { ok: true, data: await client.getStatus() };
        case 'SET_API_BASE_URL':
          await clipboard.flushNow();
          return { ok: true, data: { apiBaseUrl: await client.setApiBaseUrl(message.url) } };
        case 'LOGIN':
          await clipboard.flushNow();
          return { ok: true, data: { user: await client.login(message.email, message.password) } };
        case 'CONNECT_WITH_CODE': {
          const result = await client.connectWithCode(message.url, message.code);
          await clipboard.flushNow();
          return { ok: true, data: result };
        }
        case 'LOGOUT':
          await clipboard.flushNow();
          await client.logout();
          return { ok: true, data: null };
        case 'LIST_PROJECTS':
          return { ok: true, data: await client.listProjects() };
        case 'LIST_CATEGORIES':
          return { ok: true, data: await client.listCategories(message.projectId) };
        case 'LIST_SECRETS':
          return { ok: true, data: await client.listSecrets({ projectId: message.projectId, domain: message.domain }) };
        case 'REVEAL_SECRET':
          return { ok: true, data: await client.revealSecret(message.secretId) };
        case 'CREATE_SECRET':
          return { ok: true, data: await client.createSecret(message.input) };
        case 'SCHEDULE_CLIPBOARD_CLEAR':
          await clipboard.schedule(message.expectedValue, message.delayMs);
          return { ok: true, data: null };

        case 'GET_DOMAIN_CANDIDATES': {
          const hostname = extractFillableHostname(sender.url);
          if (!hostname) return { ok: true, data: [] };
          const secrets = await client.listSecrets({ domain: hostname });
          return { ok: true, data: secrets.map(toCandidate) };
        }

        case 'REVEAL_FOR_FILL': {
          const hostname = extractFillableHostname(sender.url);
          if (!hostname) return { ok: false, error: 'FORBIDDEN' };
          const before = await client.listSecrets({ domain: hostname });
          const match = before.find((secret) => secret.id === message.secretId);
          if (!match) return { ok: false, error: 'DOMAIN_MISMATCH' };

          const payload = await client.revealSecret(message.secretId);

          // Re-verify domain binding and exact secret version after reveal to block ABA/TOCTOU swaps.
          const after = await client.listSecrets({ domain: hostname });
          const stillMatches = after.find((secret) => secret.id === message.secretId);
          if (!stillMatches || stillMatches.version !== match.version) {
            return { ok: false, error: 'DOMAIN_MISMATCH' };
          }

          return { ok: true, data: { username: stillMatches.username ?? '', password: payload.password } };
        }

        case 'OFFSCREEN_CLEAR_CLIPBOARD':
          return { ok: false, error: 'FORBIDDEN' };
      }
    } catch (error) {
      if (error instanceof ExtensionApiError) {
        return {
          ok: false,
          error: error.code,
          ...(error.status !== undefined ? { status: error.status } : {}),
          ...(error.retryAfterSeconds !== undefined ? { retryAfterSeconds: error.retryAfterSeconds } : {}),
        };
      }
      if (error instanceof Error && /^[A-Z][A-Z_]{1,63}$/.test(error.message)) {
        return { ok: false, error: error.message };
      }
      return { ok: false, error: 'INTERNAL_ERROR' };
    }
  };
}
