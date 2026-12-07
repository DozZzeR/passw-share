import type { ChromeMessageSender } from '../shared/chrome.d.ts';
import type { DomainCandidate, ExtRequest, ExtResponse, Id, SecretSummary } from '../shared/types.js';
import { candidateDomains, extractFillableHostname } from '../shared/url.js';
import { ExtensionApiError } from './api-client.js';
import type { BackgroundApiClient } from './api-client.js';
import type { ClipboardManager } from './clipboard-manager.js';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

interface FillHandleEntry {
  tabId: number | undefined;
  url: string;
  profileId: Id;
  secretId: Id;
  selectionGeneration: number;
}

const contentScriptActions = new Set<ExtRequest['type']>(['GET_DOMAIN_CANDIDATES', 'REVEAL_FOR_FILL']);
const MAX_FILL_HANDLES = 500;

/**
 * Central MV3 message router enforcing strict privilege separation:
 * - Popup-only actions reject any sender with `sender.tab` and verify expected `profileId` when supplied.
 * - Content-script actions issue opaque per-menu fill handles bound to `(tabId, url, profileId, selectionGeneration)`
 *   and reject stale or unknown handles without touching `content/**`.
 */
export function createMessageRouter(
  runtimeId: string,
  client: BackgroundApiClient,
  clipboard: ClipboardManager,
) {
  let handleSeq = 0;
  const fillHandles = new Map<string, FillHandleEntry>();

  const issueCandidate = (
    secret: SecretSummary,
    binding: Omit<FillHandleEntry, 'secretId'>,
  ): DomainCandidate => {
    const handle = `fh_${++handleSeq}_${secret.id}`;
    fillHandles.set(handle, { ...binding, secretId: secret.id });
    if (fillHandles.size > MAX_FILL_HANDLES) {
      const oldest = fillHandles.keys().next().value;
      if (oldest !== undefined) fillHandles.delete(oldest);
    }
    return secret.username !== undefined
      ? { id: handle, title: secret.title, username: secret.username }
      : { id: handle, title: secret.title };
  };

  /** Saved logins for a page: exact host plus the bare domain for `www.` hosts, deduplicated. */
  const listForHost = async (hostname: string, profileId: Id): Promise<SecretSummary[]> => {
    const seen = new Map<Id, SecretSummary>();
    for (const domain of candidateDomains(hostname)) {
      for (const secret of await client.listSecrets({ domain }, profileId)) {
        if (!seen.has(secret.id)) seen.set(secret.id, secret);
      }
    }
    return [...seen.values()];
  };

  const requireExpectedProfile = async (expectedProfileId?: Id): Promise<Id | undefined> => {
    if (!expectedProfileId) return undefined;
    const active = await client.activeProfileId();
    if (active !== expectedProfileId) {
      throw new ExtensionApiError('PROFILE_CHANGED', 409);
    }
    return expectedProfileId;
  };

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
          return {
            ok: true,
            data: {
              apiBaseUrl: await client.setApiBaseUrl(message.url, {
                ...(message.profileId ? { profileId: message.profileId } : {}),
                ...(message.label ? { label: message.label } : {}),
              }),
            },
          };
        case 'LOGIN': {
          const result = await client.login(message.email, message.password, {
            ...(message.url ? { url: message.url } : {}),
            ...(message.label ? { label: message.label } : {}),
            ...(message.profileId ? { profileId: message.profileId } : {}),
          });
          await clipboard.flushNow();
          return { ok: true, data: result };
        }
        case 'CONNECT_WITH_CODE': {
          const result = await client.connectWithCode(message.url, message.code, {
            ...(message.label ? { label: message.label } : {}),
            ...(message.profileId ? { profileId: message.profileId } : {}),
          });
          await clipboard.flushNow();
          return { ok: true, data: result };
        }
        case 'LOGOUT':
          await clipboard.flushNow();
          await client.logout(message.profileId);
          return { ok: true, data: null };
        case 'SWITCH_PROFILE':
          await clipboard.flushNow();
          return { ok: true, data: await client.switchProfile(message.profileId) };
        case 'REMOVE_PROFILE':
          await clipboard.flushNow();
          return { ok: true, data: await client.removeProfile(message.profileId) };
        case 'SET_UNLOCK_MODE':
          return {
            ok: true,
            data: await client.setUnlockMode(message.mode, {
              ...(message.idleLockMinutes !== undefined ? { idleLockMinutes: message.idleLockMinutes } : {}),
              ...(message.masterPassword !== undefined ? { masterPassword: message.masterPassword } : {}),
            }),
          };
        case 'UNLOCK_VAULT':
          return { ok: true, data: await client.unlockVault(message.masterPassword) };
        case 'LOCK_NOW':
          await clipboard.flushNow();
          return { ok: true, data: await client.lockNow() };
        case 'RESET_ENCRYPTED_VAULT':
          await clipboard.flushNow();
          return { ok: true, data: await client.resetEncryptedVault() };
        case 'LIST_PROJECTS': {
          const profileId = await requireExpectedProfile(message.profileId);
          return { ok: true, data: await client.listProjects(profileId) };
        }
        case 'LIST_CATEGORIES': {
          const profileId = await requireExpectedProfile(message.profileId);
          return { ok: true, data: await client.listCategories(message.projectId, profileId) };
        }
        case 'LIST_SECRETS': {
          const profileId = await requireExpectedProfile(message.profileId);
          return {
            ok: true,
            data: await client.listSecrets({ projectId: message.projectId, domain: message.domain }, profileId),
          };
        }
        case 'REVEAL_SECRET': {
          const profileId = await requireExpectedProfile(message.profileId);
          return { ok: true, data: await client.revealSecret(message.secretId, profileId) };
        }
        case 'CREATE_SECRET': {
          const profileId = await requireExpectedProfile(message.profileId);
          return { ok: true, data: await client.createSecret(message.input, profileId) };
        }
        case 'SCHEDULE_CLIPBOARD_CLEAR':
          await clipboard.schedule(message.expectedValue, message.delayMs);
          return { ok: true, data: null };

        case 'GET_DOMAIN_CANDIDATES': {
          const hostname = extractFillableHostname(sender.url);
          if (!hostname || !sender.url) return { ok: true, data: [] };
          const profileId = await client.activeProfileId();
          if (!profileId) return { ok: true, data: [] };
          const selectionGeneration = client.selectionGeneration();
          const secrets = await listForHost(hostname, profileId);
          if (selectionGeneration !== client.selectionGeneration()) {
            return { ok: true, data: [] };
          }
          const binding = { tabId: sender.tab?.id, url: sender.url, profileId, selectionGeneration };
          return { ok: true, data: secrets.map((secret) => issueCandidate(secret, binding)) };
        }

        case 'REVEAL_FOR_FILL': {
          const hostname = extractFillableHostname(sender.url);
          if (!hostname || !sender.url) return { ok: false, error: 'FORBIDDEN' };
          const handle = fillHandles.get(message.secretId);
          // Handles live in service-worker RAM; Chrome stops an idle worker after ~30 s. The content
          // script answers FILL_EXPIRED by fetching a fresh list instead of showing an error.
          // Profile switches, logout and lock do not drop handles: they bump the selection generation,
          // so such handles still exist and fail below with PROFILE_CHANGED.
          if (!handle) return { ok: false, error: 'FILL_EXPIRED' };
          if (
            handle.tabId !== sender.tab?.id ||
            handle.url !== sender.url ||
            handle.selectionGeneration !== client.selectionGeneration()
          ) {
            return { ok: false, error: 'PROFILE_CHANGED' };
          }

          const before = await listForHost(hostname, handle.profileId);
          const match = before.find((secret) => secret.id === handle.secretId);
          if (!match) return { ok: false, error: 'DOMAIN_MISMATCH' };

          if (handle.selectionGeneration !== client.selectionGeneration()) {
            return { ok: false, error: 'PROFILE_CHANGED' };
          }
          const payload = await client.revealSecret(handle.secretId, handle.profileId);

          if (handle.selectionGeneration !== client.selectionGeneration()) {
            return { ok: false, error: 'PROFILE_CHANGED' };
          }
          const after = await listForHost(hostname, handle.profileId);
          if (handle.selectionGeneration !== client.selectionGeneration()) {
            return { ok: false, error: 'PROFILE_CHANGED' };
          }
          const stillMatches = after.find((secret) => secret.id === handle.secretId);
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
