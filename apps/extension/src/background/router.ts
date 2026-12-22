import type { ChromeMessageSender } from '../shared/chrome.d.ts';
import type { DomainCandidate, DomainProbeResult, ExtRequest, ExtResponse, Id, SecretSummary } from '../shared/types.js';
import { canonicalizeDomain, extractFillableHostname, extractSafeTabOrigin } from '../shared/url.js';
import { ExtensionApiError } from './api-client.js';
import type { BackgroundApiClient } from './api-client.js';
import type { ClipboardManager } from './clipboard-manager.js';
import type { PendingSaveStore } from './pending-save-store.js';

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

const contentScriptActions = new Set<ExtRequest['type']>([
  'CHECK_DOMAIN_CANDIDATES',
  'GET_DOMAIN_CANDIDATES',
  'REVEAL_FOR_FILL',
  'STAGE_PENDING_SAVE',
]);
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
  pendingSaves?: PendingSaveStore,
) {
  let handleSeq = 0;
  const fillHandles = new Map<string, FillHandleEntry>();

  const issueCandidate = (
    secret: SecretSummary,
    binding: Omit<FillHandleEntry, 'secretId'>,
    serverLabel?: string,
  ): DomainCandidate => {
    const handle = `fh_${++handleSeq}_${secret.id}`;
    fillHandles.set(handle, { ...binding, secretId: secret.id });
    if (fillHandles.size > MAX_FILL_HANDLES) {
      const oldest = fillHandles.keys().next().value;
      if (oldest !== undefined) fillHandles.delete(oldest);
    }
    return {
      id: handle,
      title: secret.title,
      ...(secret.username !== undefined ? { username: secret.username } : {}),
      ...(serverLabel ? { serverLabel } : {}),
    };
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
        case 'GET_BACKUP_RIGHTS': {
          const profileId = await requireExpectedProfile(message.profileId);
          return { ok: true, data: await client.backupRights(message.projectId, profileId) };
        }
        case 'VAULT_BACKUP': {
          const profileId = await requireExpectedProfile(message.profileId);
          return { ok: true, data: await client.backup(message, profileId) };
        }
        case 'GET_PERSONAL_LAYOUT':
        case 'SAVE_PERSONAL_LAYOUT': {
          const profileId = await requireExpectedProfile(message.profileId);
          return { ok: true, data: await client.personalLayout(profileId,
            message.type === 'SAVE_PERSONAL_LAYOUT' ? message.layout : undefined) };
        }
        case 'GET_WEB_APP_URL':
          await requireExpectedProfile(message.profileId);
          return { ok: true, data: await client.getWebAppUrl(message.profileId) };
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
                ...(typeof message.description === 'string' ? { description: message.description } : {}),
              }),
            },
          };
        case 'LOGIN': {
          const result = await client.login(message.email, message.password, {
            ...(message.code ? { code: message.code } : {}),
            ...(message.url ? { url: message.url } : {}),
            ...(message.label ? { label: message.label } : {}),
            ...(typeof message.description === 'string' ? { description: message.description } : {}),
            ...(message.profileId ? { profileId: message.profileId } : {}),
          });
          await clipboard.flushNow();
          return { ok: true, data: result };
        }
        case 'CONNECT_WITH_CODE': {
          const result = await client.connectWithCode(message.url, message.code, {
            ...(message.label ? { label: message.label } : {}),
            ...(typeof message.description === 'string' ? { description: message.description } : {}),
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
        case 'UPDATE_SECRET': {
          const profileId = await requireExpectedProfile(message.profileId);
          return { ok: true, data: await client.updateSecret(message.secretId, message.input, profileId) };
        }
        case 'CREATE_SECRET': {
          const profileId = await requireExpectedProfile(message.profileId);
          if (message.pendingSaveId && pendingSaves) {
            const activeProfileId = profileId ?? await client.activeProfileId();
            const safeOrigin = message.pendingSaveOrigin ? extractSafeTabOrigin(message.pendingSaveOrigin) : undefined;
            if (
              !activeProfileId ||
              (message.pendingSaveOrigin !== undefined && !safeOrigin) ||
              !await pendingSaves.hasActiveDraft(
                message.pendingSaveId,
                activeProfileId,
                message.pendingSaveTabId,
                safeOrigin ?? undefined,
              )
            ) {
              throw new ExtensionApiError('PENDING_SAVE_EXPIRED', 409);
            }
          }
          const created = await client.createSecret(message.input, profileId);
          if (message.pendingSaveId) {
            await pendingSaves?.clearById(message.pendingSaveId);
          }
          return { ok: true, data: created };
        }
        case 'SCHEDULE_CLIPBOARD_CLEAR':
          await clipboard.schedule(message.expectedValue, message.delayMs);
          return { ok: true, data: null };

        case 'SET_SAVE_PROMPT_SETTINGS': {
          const next = await client.setSavePromptSettings({
            ...(message.enabled !== undefined ? { enabled: message.enabled } : {}),
            ...(message.addNeverDomain !== undefined ? { addNeverDomain: message.addNeverDomain } : {}),
            ...(message.removeNeverDomain !== undefined ? { removeNeverDomain: message.removeNeverDomain } : {}),
          });
          if (message.enabled === false) await pendingSaves?.clearAll();
          if (message.addNeverDomain) await pendingSaves?.clearDomain(message.addNeverDomain);
          return { ok: true, data: next };
        }

        case 'GET_PENDING_SAVE': {
          if (!pendingSaves || typeof message.tabId !== 'number') return { ok: true, data: null };
          const safeOrigin = extractSafeTabOrigin(message.origin);
          if (!safeOrigin) return { ok: true, data: null };
          const status = await client.getStatus();
          if (status.locked || !status.user || !status.activeProfileId) return { ok: true, data: null };
          const draft = await pendingSaves.getForTab(message.tabId, status.activeProfileId, safeOrigin);
          if (draft && (!status.savePromptEnabled || status.neverSaveDomains?.includes(draft.domain))) {
            await pendingSaves.clearById(draft.id);
            return { ok: true, data: null };
          }
          return { ok: true, data: draft };
        }

        case 'DISCARD_PENDING_SAVE': {
          if (!pendingSaves) return { ok: true, data: null };
          const cleared = message.pendingSaveId
            ? await pendingSaves.clearById(message.pendingSaveId)
            : typeof message.tabId === 'number'
              ? await pendingSaves.clearTab(message.tabId)
              : null;
          if (message.neverForDomain) {
            const domain = cleared?.domain ?? canonicalizeDomain(message.domain);
            if (domain) {
              await client.setSavePromptSettings({ addNeverDomain: domain });
              await pendingSaves.clearDomain(domain);
            }
          }
          return { ok: true, data: null };
        }

        case 'CHECK_DOMAIN_CANDIDATES': {
          const empty: DomainProbeResult = { hasCandidates: false, count: 0 };
          const hostname = extractFillableHostname(sender.url);
          if (!hostname || !sender.url) return { ok: true, data: empty };
          const profile = await client.activeProfileInfo();
          if (!profile) return { ok: true, data: empty };
          try {
            const secrets = await client.listSecrets({ domain: hostname }, profile.id, { recordActivity: false });
            return {
              ok: true,
              data: {
                hasCandidates: secrets.length > 0,
                count: secrets.length,
                ...(secrets.length > 0 ? { serverLabel: profile.label } : {}),
              } satisfies DomainProbeResult,
            };
          } catch {
            return { ok: true, data: empty };
          }
        }

        case 'GET_DOMAIN_CANDIDATES': {
          const hostname = extractFillableHostname(sender.url);
          if (!hostname || !sender.url) return { ok: true, data: [] };
          const profile = await client.activeProfileInfo();
          if (!profile) return { ok: true, data: [] };
          const selectionGeneration = client.selectionGeneration();
          const secrets = await client.listSecrets({ domain: hostname }, profile.id);
          if (selectionGeneration !== client.selectionGeneration()) {
            return { ok: true, data: [] };
          }
          const binding = { tabId: sender.tab?.id, url: sender.url, profileId: profile.id, selectionGeneration };
          return { ok: true, data: secrets.map((secret) => issueCandidate(secret, binding, profile.label)) };
        }

        case 'STAGE_PENDING_SAVE': {
          const tabId = sender.tab?.id;
          const domain = extractFillableHostname(sender.url);
          const origin = extractSafeTabOrigin(sender.url);
          if (!pendingSaves || typeof tabId !== 'number' || !domain || !origin) {
            return { ok: true, data: null };
          }
          if (
            typeof message.password !== 'string' ||
            message.password.length === 0 ||
            message.password.length > 10_000 ||
            typeof message.username !== 'string' ||
            message.username.length > 512
          ) {
            return { ok: true, data: null };
          }
          const startEpoch = pendingSaves.epoch();
          const startTabEpoch = pendingSaves.tabEpoch(tabId);
          const startSelectionGen = client.selectionGeneration();
          const policy = await client.getSavePromptSettings();
          if (!policy.savePromptEnabled || policy.neverSaveDomains.includes(domain)) {
            return { ok: true, data: null };
          }
          const status = await client.getStatus();
          if (status.locked || !status.user || !status.activeProfileId) {
            return { ok: true, data: null };
          }
          const profileId = status.activeProfileId;
          const username = message.username.trim();
          const normalizedUser = username.toLowerCase();
          try {
            const existing = await client.listSecrets({ domain }, profileId, { recordActivity: false });
            if (existing.some((secret) => (secret.username ?? '').trim().toLowerCase() === normalizedUser)) {
              return { ok: true, data: null };
            }
          } catch {
            return { ok: true, data: null };
          }
          // Re-verify policy & unlocked state outside pendingSaves's queue (avoids deadlock with lockNow/clearAll).
          if (client.selectionGeneration() !== startSelectionGen) return { ok: true, data: null };
          const latestPolicy = await client.getSavePromptSettings();
          if (!latestPolicy.savePromptEnabled || latestPolicy.neverSaveDomains.includes(domain)) {
            return { ok: true, data: null };
          }
          const latestStatus = await client.getStatus();
          if (latestStatus.locked || !latestStatus.user || latestStatus.activeProfileId !== profileId) {
            return { ok: true, data: null };
          }
          await pendingSaves.stage(
            { tabId, profileId, domain, origin, username, password: message.password },
            { expectedEpoch: startEpoch, expectedTabEpoch: startTabEpoch },
          );
          return { ok: true, data: null };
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

          const before = await client.listSecrets({ domain: hostname }, handle.profileId);
          const match = before.find((secret) => secret.id === handle.secretId);
          if (!match) return { ok: false, error: 'DOMAIN_MISMATCH' };

          if (handle.selectionGeneration !== client.selectionGeneration()) {
            return { ok: false, error: 'PROFILE_CHANGED' };
          }
          const payload = await client.revealSecret(handle.secretId, handle.profileId);

          if (handle.selectionGeneration !== client.selectionGeneration()) {
            return { ok: false, error: 'PROFILE_CHANGED' };
          }
          const after = await client.listSecrets({ domain: hostname }, handle.profileId);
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
