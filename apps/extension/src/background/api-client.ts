import type { SavedLayout } from '@passw-share/core';
import type {
  Category, CreateSecretInput, Id, ProfileStatus, Project, PublicUser, SecretPayload, SecretSummary,
  SessionStatus, UnlockMode, UpdateSecretInput,
} from '../shared/types.js';
import { validateApiBaseUrl } from '../shared/url.js';
import type { SessionStore, StoredSession } from './session-store.js';
import type { ProfileOptions, SettingsStore } from './settings-store.js';
import { createVaultLockManager } from './vault-lock.js';
import type { VaultLockManager } from './vault-lock.js';

export class ExtensionApiError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
    readonly retryAfterSeconds?: number,
  ) {
    super(code);
    this.name = 'ExtensionApiError';
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT';
  body?: unknown;
  query?: Record<string, string | undefined>;
  profileId?: Id;
  recordActivity?: boolean;
}

interface RefreshEntry {
  apiBaseUrl: string;
  generation: number;
  promise: Promise<StoredSession | null>;
}

const errorCodePattern = /^[A-Z][A-Z_]{1,63}$/;

function refreshDenied(status: number): boolean {
  return status === 401 || status === 403;
}

function parseRetryAfter(header: string | null): number | undefined {
  const value = header?.trim();
  return value && /^\d+$/.test(value) ? Number.parseInt(value, 10) : undefined;
}

async function readJson(response: Response): Promise<unknown> {
  const type = response.headers.get('content-type') ?? '';
  if (!type.toLowerCase().includes('application/json')) return undefined;
  try {
    return (await response.json()) as unknown;
  } catch {
    return undefined;
  }
}

function looksMissingApiPrefix(apiBaseUrl: string): boolean {
  try {
    const pathname = new URL(apiBaseUrl).pathname.replace(/\/+$/, '');
    return !/\/api(?:\/|$)/i.test(pathname);
  } catch {
    return false;
  }
}

function toAuthEndpointError(apiBaseUrl: string, response: Response, data: unknown): ExtensionApiError {
  if ((response.status === 404 || data === undefined) && looksMissingApiPrefix(apiBaseUrl)) {
    return new ExtensionApiError('API_PATH_HINT', response.status);
  }
  return toError(response, data);
}

function toError(response: Response, data: unknown): ExtensionApiError {
  const raw = typeof data === 'object' && data !== null ? (data as Record<string, unknown>).error : undefined;
  const code = response.status < 500 && typeof raw === 'string' && errorCodePattern.test(raw)
    ? raw
    : response.status === 401 ? 'AUTHENTICATION_FAILED'
    : response.status === 403 ? 'FORBIDDEN'
    : response.status === 429 ? 'RATE_LIMITED'
    : 'REQUEST_FAILED';
  return new ExtensionApiError(code, response.status, response.status === 429 ? parseRetryAfter(response.headers.get('retry-after')) : undefined);
}

function buildUrl(baseUrl: string, path: string, query?: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== '') params.append(key, value);
  }
  const qs = params.toString();
  return `${baseUrl}${path}${qs ? `?${qs}` : ''}`;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function parseAuthPayload(data: unknown, status: number): { user: PublicUser; accessToken: string; refreshToken: string } {
  if (typeof data !== 'object' || data === null) throw new ExtensionApiError('INTERNAL_ERROR', status);
  const obj = data as Record<string, unknown>;
  const user = obj.user as Record<string, unknown> | null | undefined;
  if (
    !isNonEmptyString(obj.accessToken) ||
    !isNonEmptyString(obj.refreshToken) ||
    typeof user !== 'object' ||
    user === null ||
    !isNonEmptyString(user.id) ||
    !isNonEmptyString(user.email) ||
    !isNonEmptyString(user.name) ||
    !isNonEmptyString(user.systemRole) ||
    !isNonEmptyString(user.status)
  ) {
    throw new ExtensionApiError('INTERNAL_ERROR', status);
  }
  return {
    user: user as unknown as PublicUser,
    accessToken: obj.accessToken,
    refreshToken: obj.refreshToken,
  };
}

/**
 * The ONLY module in `apps/extension/src` allowed to call `fetch(...)`.
 * Isolates sessions, generations, and single-flight refresh mutexes strictly per server profile
 * so tokens from one server can never be sent to another.
 */
export class BackgroundApiClient {
  readonly #generations = new Map<Id, number>();
  readonly #refreshing = new Map<Id, RefreshEntry>();
  readonly #lock: VaultLockManager;
  readonly #onSessionCleared?: () => Promise<void> | void;
  #selectionGeneration = 0;
  #unlocking: Promise<SessionStatus> | null = null;
  #writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly settings: SettingsStore,
    private readonly sessions: SessionStore,
    lock?: VaultLockManager,
    options?: { onSessionCleared?: () => Promise<void> | void },
  ) {
    this.#lock = lock ?? createVaultLockManager(settings, sessions);
    this.#onSessionCleared = options?.onSessionCleared;
  }

  async #notifySessionCleared(): Promise<void> {
    await this.#onSessionCleared?.();
  }

  selectionGeneration(): number {
    return this.#selectionGeneration;
  }

  #generationOf(profileId: Id): number {
    return this.#generations.get(profileId) ?? 0;
  }

  #bumpGeneration(profileId: Id): number {
    const next = this.#generationOf(profileId) + 1;
    this.#generations.set(profileId, next);
    return next;
  }

  /** Serializes storage state transitions so concurrent login/connect/logout/lock/refresh never interleave. */
  #serializeWrite<T>(task: () => Promise<T>): Promise<T> {
    const next = this.#writeChain.then(task, task);
    this.#writeChain = next.then(() => undefined, () => undefined);
    return next;
  }

  async getWebAppUrl(profileId: Id): Promise<string | null> {
    const base = await this.settings.getApiBaseUrl(profileId);
    if (!base) return null;
    const response = await this.#rawFetch(buildUrl(base, '/server-info'), { method: 'GET' });
    if (!response.ok) return null;
    const data = await readJson(response);
    if (!data || typeof data !== 'object' || !('webAppUrl' in data) || typeof data.webAppUrl !== 'string') return null;
    validateApiBaseUrl(data.webAppUrl);
    return new URL(data.webAppUrl).href;
  }

  async getStatus(): Promise<SessionStatus> {
    await this.#serializeWrite(() => this.#lock.ensureUnlocked());
    const state = await this.settings.load();
    const allSessions = await this.sessions.getAll();
    const locked = await this.#lock.isLocked();
    const profiles: ProfileStatus[] = state.profiles.map((profile) => {
      const s = allSessions[profile.id];
      const activeUser = !locked && s && s.apiBaseUrl === profile.apiBaseUrl ? s.user : null;
      return { ...profile, user: activeUser };
    });
    const active = profiles.find((p) => p.id === state.activeProfileId) ?? profiles[0] ?? null;
    return {
      apiBaseUrl: active?.apiBaseUrl ?? null,
      user: locked ? null : (active?.user ?? null),
      profiles,
      activeProfileId: active?.id ?? null,
      unlockMode: state.unlockMode,
      idleLockMinutes: state.idleLockMinutes,
      locked,
      hasEncryptedVault: state.encryptedVault !== null,
      savePromptEnabled: state.savePromptEnabled,
      neverSaveDomains: state.neverSaveDomains,
    };
  }

  /** Serializes idle alarm expiry check with all session/settings writes to prevent write-vs-clear races. */
  handleIdleAlarm(alarmName: string): Promise<void> {
    return this.#serializeWrite(async () => {
      const before = this.#lock.generation();
      await this.#lock.handleAlarm(alarmName);
      if (this.#lock.generation() !== before) {
        this.#refreshing.clear();
        this.#selectionGeneration += 1;
        for (const profileId of this.#generations.keys()) {
          this.#bumpGeneration(profileId);
        }
        await this.#notifySessionCleared();
      }
    });
  }

  /** Creates or updates a server profile URL and invalidates only that profile's session if the URL changed. */
  setApiBaseUrl(rawUrl: string, options?: ProfileOptions): Promise<string> {
    return this.#serializeWrite(async () => {
      const beforeState = await this.settings.load();
      const prevUrl = options?.profileId
        ? beforeState.profiles.find((p) => p.id === options.profileId)?.apiBaseUrl
        : undefined;
      const profile = await this.settings.setApiBaseUrl(rawUrl, options);
      this.#selectionGeneration += 1;
      if (prevUrl !== undefined && prevUrl !== profile.apiBaseUrl) {
        this.#bumpGeneration(profile.id);
        this.#refreshing.delete(profile.id);
        await this.sessions.delete(profile.id);
        await this.#lock.syncEncryptedVault(await this.sessions.getAll());
        await this.#notifySessionCleared();
      }
      return profile.apiBaseUrl;
    });
  }

  async switchProfile(profileId: Id): Promise<SessionStatus> {
    await this.#serializeWrite(async () => {
      await this.settings.setActiveProfile(profileId);
      this.#selectionGeneration += 1;
      await this.#notifySessionCleared();
    });
    return this.getStatus();
  }

  async removeProfile(profileId: Id): Promise<SessionStatus> {
    const removed = await this.#serializeWrite(async () => {
      const state = await this.settings.load();
      const target = state.profiles.find((p) => p.id === profileId);
      const existing = await this.sessions.get(profileId);
      this.#bumpGeneration(profileId);
      this.#refreshing.delete(profileId);
      this.#selectionGeneration += 1;
      await this.sessions.delete(profileId);
      await this.settings.removeProfile(profileId);
      await this.#lock.syncEncryptedVault(await this.sessions.getAll());
      await this.#notifySessionCleared();
      return { apiBaseUrl: target?.apiBaseUrl, session: existing };
    });
    if (removed.apiBaseUrl && removed.session && removed.session.apiBaseUrl === removed.apiBaseUrl) {
      await this.#rawFetch(buildUrl(removed.apiBaseUrl, '/auth/logout'), {
        method: 'POST',
        headers: { Accept: 'application/json', Authorization: `Bearer ${removed.session.accessToken}` },
      }).catch(() => undefined);
    }
    return this.getStatus();
  }

  async login(
    email: string,
    password: string,
    options: ProfileOptions & { url?: string; code?: string } = {},
  ): Promise<{ profileId: Id; apiBaseUrl: string; user: PublicUser }> {
    if (await this.#lock.isLocked()) throw new ExtensionApiError('LOCKED', 401);
    const resolved = await this.#resolveTargetForAuth(options);
    const startLockGen = this.#lock.generation();
    const startProfileGen = resolved.profileId ? this.#generationOf(resolved.profileId) : 0;

    const response = await this.#rawFetch(buildUrl(resolved.apiBaseUrl, '/auth/login'), {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, clientType: 'extension', ...(options.code ? { code: options.code } : {}) }),
    });
    const data = await readJson(response);
    if (!response.ok) throw toAuthEndpointError(resolved.apiBaseUrl, response, data);
    if (data === undefined && looksMissingApiPrefix(resolved.apiBaseUrl)) {
      throw new ExtensionApiError('API_PATH_HINT', response.status);
    }

    const parsed = parseAuthPayload(data, response.status);
    return this.#serializeWrite(async () => {
      if (startLockGen !== this.#lock.generation()) throw new ExtensionApiError('LOCKED', 401);
      if (resolved.profileId && startProfileGen !== this.#generationOf(resolved.profileId)) {
        throw new ExtensionApiError('SESSION_SUPERSEDED', 401);
      }
      const profile = await this.settings.setApiBaseUrl(resolved.apiBaseUrl, {
        ...(resolved.profileId ? { profileId: resolved.profileId } : {}),
        ...(options.label ? { label: options.label } : {}),
        ...(options.description !== undefined ? { description: options.description } : {}),
      });
      const generation = this.#bumpGeneration(profile.id);
      this.#refreshing.delete(profile.id);
      this.#selectionGeneration += 1;
      await this.sessions.set({
        profileId: profile.id,
        apiBaseUrl: profile.apiBaseUrl,
        generation,
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken,
        user: parsed.user,
      });
      await this.#lock.syncEncryptedVault(await this.sessions.getAll());
      await this.#lock.recordActivity();
      return { profileId: profile.id, apiBaseUrl: profile.apiBaseUrl, user: parsed.user };
    });
  }

  /**
   * Atomically exchanges a single-use connect code against `rawUrl` without clearing
   * any existing server profile session if the code is invalid/expired or network fails.
   */
  async connectWithCode(
    rawUrl: string,
    code: string,
    options: ProfileOptions = {},
  ): Promise<{ profileId: Id; apiBaseUrl: string; user: PublicUser }> {
    if (await this.#lock.isLocked()) throw new ExtensionApiError('LOCKED', 401);
    const resolved = await this.#resolveTargetForAuth({ url: rawUrl, ...(options.profileId ? { profileId: options.profileId } : {}) });
    const apiBaseUrl = resolved.apiBaseUrl;
    const startLockGen = this.#lock.generation();
    const startProfileGen = resolved.profileId ? this.#generationOf(resolved.profileId) : 0;

    const response = await this.#rawFetch(buildUrl(apiBaseUrl, '/auth/connect-codes/exchange'), {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    const data = await readJson(response);
    if (!response.ok) throw toAuthEndpointError(apiBaseUrl, response, data);
    if (data === undefined && looksMissingApiPrefix(apiBaseUrl)) {
      throw new ExtensionApiError('API_PATH_HINT', response.status);
    }

    const parsed = parseAuthPayload(data, response.status);
    return this.#serializeWrite(async () => {
      if (startLockGen !== this.#lock.generation()) throw new ExtensionApiError('LOCKED', 401);
      if (resolved.profileId && startProfileGen !== this.#generationOf(resolved.profileId)) {
        throw new ExtensionApiError('SESSION_SUPERSEDED', 401);
      }
      const profile = await this.settings.setApiBaseUrl(apiBaseUrl, {
        ...(resolved.profileId ? { profileId: resolved.profileId } : {}),
        ...(options.label ? { label: options.label } : {}),
        ...(options.description !== undefined ? { description: options.description } : {}),
      });
      const generation = this.#bumpGeneration(profile.id);
      this.#refreshing.delete(profile.id);
      this.#selectionGeneration += 1;
      await this.sessions.set({
        profileId: profile.id,
        apiBaseUrl: profile.apiBaseUrl,
        generation,
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken,
        user: parsed.user,
      });
      await this.#lock.syncEncryptedVault(await this.sessions.getAll());
      await this.#lock.recordActivity();
      return { profileId: profile.id, apiBaseUrl: profile.apiBaseUrl, user: parsed.user };
    });
  }

  /** Signs out strictly from the selected (or active) server profile, preserving all other profiles. */
  async logout(profileId?: Id): Promise<void> {
    const cleared = await this.#serializeWrite(async () => {
      const state = await this.settings.load();
      const targetId = profileId ?? state.activeProfileId;
      if (!targetId) return null;
      const profile = state.profiles.find((p) => p.id === targetId);
      const session = await this.sessions.get(targetId);
      this.#bumpGeneration(targetId);
      this.#refreshing.delete(targetId);
      this.#selectionGeneration += 1;
      await this.sessions.delete(targetId);
      await this.#lock.syncEncryptedVault(await this.sessions.getAll());
      await this.#notifySessionCleared();
      return { apiBaseUrl: profile?.apiBaseUrl, session };
    });
    if (cleared?.apiBaseUrl && cleared.session && cleared.session.apiBaseUrl === cleared.apiBaseUrl) {
      await this.#rawFetch(buildUrl(cleared.apiBaseUrl, '/auth/logout'), {
        method: 'POST',
        headers: { Accept: 'application/json', Authorization: `Bearer ${cleared.session.accessToken}` },
      }).catch(() => undefined);
    }
  }

  async setUnlockMode(mode: UnlockMode, options: { idleLockMinutes?: number; masterPassword?: string } = {}): Promise<SessionStatus> {
    await this.#serializeWrite(async () => {
      if (!await this.#lock.ensureUnlocked()) throw new ExtensionApiError('LOCKED', 401);
      const allSessions = await this.sessions.getAll();
      await this.#lock.setUnlockMode(mode, options, allSessions);
    });
    return this.getStatus();
  }

  unlockVault(masterPassword: string): Promise<SessionStatus> {
    if (this.#unlocking) return this.#unlocking;
    const run = (async (): Promise<SessionStatus> => {
      const startLockGen = this.#lock.generation();
      const entries = await this.#lock.unlockWithMasterPassword(masterPassword, startLockGen);
      const startProfileGens = new Map(entries.map((e) => [e.profileId, this.#generationOf(e.profileId)]));
      const merged = new Map(entries.map((e) => [e.profileId, e]));

      for (const entry of entries) {
        if (startLockGen !== this.#lock.generation()) throw new ExtensionApiError('LOCKED', 401);
        try {
          const response = await this.#rawFetch(buildUrl(entry.apiBaseUrl, '/auth/refresh'), {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ refreshToken: entry.refreshToken }),
          });
          const data = await readJson(response);
          if (refreshDenied(response.status)) {
            // Permanently revoked on server: drop from persisted bundle.
            merged.delete(entry.profileId);
            await this.#serializeWrite(async () => {
              if (startLockGen === this.#lock.generation()) {
                await this.#lock.persistRefreshEntries([...merged.values()]);
              }
            });
            continue;
          }
          if (!response.ok) {
            // Transient 5xx/rate-limit: preserve the encrypted refresh token for later retry.
            continue;
          }
          const tokens = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : null;
          if (!tokens || !isNonEmptyString(tokens.accessToken) || !isNonEmptyString(tokens.refreshToken)) continue;

          const nextAccess = tokens.accessToken;
          const nextRefresh = tokens.refreshToken;
          await this.#serializeWrite(async () => {
            if (startLockGen !== this.#lock.generation()) return;
            const currentSettings = await this.settings.load();
            const profile = currentSettings.profiles.find((p) => p.id === entry.profileId);
            if (!profile || profile.apiBaseUrl !== entry.apiBaseUrl) {
              merged.delete(entry.profileId);
              await this.#lock.persistRefreshEntries([...merged.values()]);
              return;
            }
            if (startProfileGens.get(entry.profileId) !== this.#generationOf(entry.profileId)) {
              return;
            }
            const generation = this.#bumpGeneration(entry.profileId);
            await this.sessions.set({
              profileId: entry.profileId,
              apiBaseUrl: entry.apiBaseUrl,
              generation,
              accessToken: nextAccess,
              refreshToken: nextRefresh,
              user: entry.user,
            });
            merged.set(entry.profileId, { ...entry, refreshToken: nextRefresh });
            await this.#lock.persistRefreshEntries([...merged.values()]);
          });
        } catch {
          // Transient network failure: preserve entry in merged so it is not lost.
        }
      }

      await this.#serializeWrite(async () => {
        if (startLockGen !== this.#lock.generation()) return;
        this.#selectionGeneration += 1;
        await this.#lock.recordActivity();
      });
      return this.getStatus();
    })().finally(() => {
      if (this.#unlocking === run) this.#unlocking = null;
    });
    this.#unlocking = run;
    return run;
  }

  async lockNow(): Promise<SessionStatus> {
    await this.#serializeWrite(async () => {
      this.#refreshing.clear();
      this.#selectionGeneration += 1;
      for (const profileId of this.#generations.keys()) {
        this.#bumpGeneration(profileId);
      }
      await this.#lock.lockNow();
      await this.#notifySessionCleared();
    });
    return this.getStatus();
  }

  async resetEncryptedVault(): Promise<SessionStatus> {
    await this.#serializeWrite(async () => {
      this.#refreshing.clear();
      this.#selectionGeneration += 1;
      for (const profileId of this.#generations.keys()) {
        this.#bumpGeneration(profileId);
      }
      await this.#lock.resetEncryptedVault();
      await this.#notifySessionCleared();
    });
    return this.getStatus();
  }

  async activeProfileId(): Promise<Id | null> {
    const state = await this.settings.load();
    return state.activeProfileId;
  }

  async activeProfileInfo(): Promise<{ id: Id; label: string } | null> {
    const state = await this.settings.load();
    const active = state.profiles.find((p) => p.id === state.activeProfileId) ?? state.profiles[0] ?? null;
    return active ? { id: active.id, label: active.label } : null;
  }

  async getSavePromptSettings(): Promise<{ savePromptEnabled: boolean; neverSaveDomains: string[] }> {
    const state = await this.settings.load();
    return { savePromptEnabled: state.savePromptEnabled, neverSaveDomains: state.neverSaveDomains };
  }

  async setSavePromptSettings(update: {
    enabled?: boolean;
    addNeverDomain?: string;
    removeNeverDomain?: string;
  }): Promise<SessionStatus> {
    await this.#serializeWrite(async () => {
      await this.settings.setSavePromptSettings(update);
    });
    return this.getStatus();
  }

  listProjects(profileId?: Id): Promise<Project[]> {
    return this.#authedRequest<Project[]>('/projects', { ...(profileId ? { profileId } : {}) });
  }

  listCategories(projectId: Id, profileId?: Id): Promise<Category[]> {
    return this.#authedRequest<Category[]>(`/projects/${encodeURIComponent(projectId)}/categories`, {
      ...(profileId ? { profileId } : {}),
    });
  }

  listSecrets(
    filter: { projectId?: Id; domain?: string },
    profileId?: Id,
    options?: { recordActivity?: boolean },
  ): Promise<SecretSummary[]> {
    return this.#authedRequest<SecretSummary[]>('/secrets', {
      query: filter,
      ...(profileId ? { profileId } : {}),
      ...(options?.recordActivity !== undefined ? { recordActivity: options.recordActivity } : {}),
    });
  }

  revealSecret(secretId: Id, profileId?: Id): Promise<SecretPayload> {
    return this.#authedRequest<SecretPayload>(`/secrets/${encodeURIComponent(secretId)}/reveal`, {
      method: 'POST',
      ...(profileId ? { profileId } : {}),
    });
  }

  createSecret(input: CreateSecretInput, profileId?: Id): Promise<SecretSummary> {
    return this.#authedRequest<SecretSummary>('/secrets', {
      method: 'POST',
      body: input,
      ...(profileId ? { profileId } : {}),
    });
  }

  /** What the server allows here, e.g. no import while ALLOW_PERSONAL_VAULTS=false. */
  backupRights(projectId: Id, profileId?: Id): Promise<{ export: boolean; import: boolean }> {
    return this.#authedRequest('/projects/' + encodeURIComponent(projectId) + '/backup', {
      ...(profileId ? { profileId } : {}), recordActivity: false,
    });
  }

  backup(input: { projectId: Id; action: 'import' | 'export'; password: string; code?: string; archive?: unknown }, profileId?: Id) {
    const { projectId, action, password, code, archive } = input;
    return this.#authedRequest('/projects/' + encodeURIComponent(projectId) + '/backup/' + (action === 'import' ? 'import' : 'export'), {
      profileId, method: 'POST', body: { password, code, archive },
    });
  }

  personalLayout(profileId: Id | undefined, layout?: SavedLayout): Promise<SavedLayout> {
    return this.#authedRequest('/me/personal-layout', {
      ...(profileId ? { profileId } : {}),
      ...(layout ? { method: 'PUT', body: layout } : { recordActivity: false }),
    });
  }

  updateSecret(secretId: Id, input: UpdateSecretInput, profileId?: Id): Promise<SecretSummary> {
    return this.#authedRequest<SecretSummary>(`/secrets/${encodeURIComponent(secretId)}`, {
      method: 'PATCH', body: input, ...(profileId ? { profileId } : {}),
    });
  }

  async #resolveTargetForAuth(options: { url?: string; profileId?: Id }): Promise<{ profileId?: Id; apiBaseUrl: string }> {
    const state = await this.settings.load();
    if (options.url) {
      const apiBaseUrl = validateApiBaseUrl(options.url);
      if (options.profileId) return { profileId: options.profileId, apiBaseUrl };
      const existingByUrl = state.profiles.find((p) => p.apiBaseUrl === apiBaseUrl);
      return existingByUrl ? { profileId: existingByUrl.id, apiBaseUrl } : { apiBaseUrl };
    }
    const targetId = options.profileId ?? state.activeProfileId;
    const found = targetId ? state.profiles.find((p) => p.id === targetId) : undefined;
    if (!found) throw new ExtensionApiError('API_URL_NOT_CONFIGURED');
    return { profileId: found.id, apiBaseUrl: found.apiBaseUrl };
  }

  async #authedRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const unlocked = await this.#serializeWrite(() => this.#lock.ensureUnlocked());
    if (!unlocked) {
      throw new ExtensionApiError('LOCKED', 401);
    }
    const startLockGen = this.#lock.generation();
    const state = await this.settings.load();
    const profileId = options.profileId ?? state.activeProfileId;
    const profile = profileId ? state.profiles.find((p) => p.id === profileId) : undefined;
    if (!profile) throw new ExtensionApiError('API_URL_NOT_CONFIGURED');

    const session = await this.#activeSession(profile.id, profile.apiBaseUrl);
    const shouldRecordActivity = options.recordActivity ?? true;
    const first = await this.#sendWithToken(profile.apiBaseUrl, path, options, session.accessToken);
    if (startLockGen !== this.#lock.generation()) throw new ExtensionApiError('LOCKED', 401);
    if (first.status !== 401) {
      const parsed = await this.#parseResponse<T>(first);
      if (startLockGen !== this.#lock.generation()) throw new ExtensionApiError('LOCKED', 401);
      if (shouldRecordActivity) await this.#lock.recordActivity();
      return parsed;
    }

    const refreshed = await this.#refreshOrReuse(profile.id, profile.apiBaseUrl, session, startLockGen);
    if (
      !refreshed ||
      startLockGen !== this.#lock.generation() ||
      refreshed.apiBaseUrl !== profile.apiBaseUrl ||
      refreshed.generation !== this.#generationOf(profile.id)
    ) {
      throw new ExtensionApiError('AUTHENTICATION_FAILED', 401);
    }

    const second = await this.#sendWithToken(profile.apiBaseUrl, path, options, refreshed.accessToken);
    if (startLockGen !== this.#lock.generation()) throw new ExtensionApiError('LOCKED', 401);
    if (second.status === 401) {
      await this.#serializeWrite(async () => {
        if (refreshed.generation === this.#generationOf(profile.id)) {
          await this.sessions.delete(profile.id);
          await this.#lock.syncEncryptedVault(await this.sessions.getAll());
          await this.#notifySessionCleared();
        }
      });
    }
    const parsed = await this.#parseResponse<T>(second);
    if (startLockGen !== this.#lock.generation()) throw new ExtensionApiError('LOCKED', 401);
    if (shouldRecordActivity) await this.#lock.recordActivity();
    return parsed;
  }

  async #activeSession(profileId: Id, apiBaseUrl: string): Promise<StoredSession> {
    const session = await this.sessions.get(profileId);
    if (!session || session.apiBaseUrl !== apiBaseUrl) {
      throw new ExtensionApiError('AUTHENTICATION_FAILED', 401);
    }
    if (session.generation > this.#generationOf(profileId)) {
      this.#generations.set(profileId, session.generation);
    }
    return session;
  }

  async #refreshOrReuse(
    profileId: Id,
    apiBaseUrl: string,
    failedSession: StoredSession,
    startLockGen: number,
  ): Promise<StoredSession | null> {
    if (
      startLockGen !== this.#lock.generation() ||
      failedSession.generation !== this.#generationOf(profileId) ||
      failedSession.apiBaseUrl !== apiBaseUrl
    ) {
      return null;
    }

    const latest = await this.sessions.get(profileId);
    if (startLockGen !== this.#lock.generation() || failedSession.generation !== this.#generationOf(profileId)) {
      return null;
    }
    if (
      latest &&
      latest.apiBaseUrl === apiBaseUrl &&
      latest.generation === failedSession.generation &&
      latest.accessToken !== failedSession.accessToken
    ) {
      return latest;
    }

    const activeRefresh = this.#refreshing.get(profileId);
    if (
      activeRefresh &&
      activeRefresh.apiBaseUrl === apiBaseUrl &&
      activeRefresh.generation === failedSession.generation
    ) {
      return activeRefresh.promise;
    }

    let promise: Promise<StoredSession | null> | null = null;
    promise = (async (): Promise<StoredSession | null> => {
      try {
        const response = await this.#rawFetch(buildUrl(apiBaseUrl, '/auth/refresh'), {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: failedSession.refreshToken }),
        });
        const data = await readJson(response);
        return await this.#serializeWrite(async () => {
          if (startLockGen !== this.#lock.generation() || failedSession.generation !== this.#generationOf(profileId)) {
            return null;
          }
          if (!response.ok) {
            if (!refreshDenied(response.status)) throw toError(response, data);
            await this.sessions.delete(profileId);
            await this.#lock.syncEncryptedVault(await this.sessions.getAll());
            await this.#notifySessionCleared();
            return null;
          }
          // 5xx, 429 or a proxy error page says nothing about the token: keep it and let the next call retry.
          if (!response.ok) return null;
          const tokens = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : null;
          if (!tokens || !isNonEmptyString(tokens.accessToken) || !isNonEmptyString(tokens.refreshToken)) {
            throw new ExtensionApiError('INTERNAL_ERROR', response.status);
          }
          const updated: StoredSession = {
            ...failedSession,
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
          };
          await this.sessions.set(updated);
          await this.#lock.syncEncryptedVault(await this.sessions.getAll());
          return updated;
        });
      } finally {
        if (this.#refreshing.get(profileId)?.promise === promise) {
          this.#refreshing.delete(profileId);
        }
      }
    })();

    this.#refreshing.set(profileId, { apiBaseUrl, generation: failedSession.generation, promise });
    return promise;
  }

  #sendWithToken(baseUrl: string, path: string, options: RequestOptions, accessToken: string): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
    };
    const init: RequestInit = { method: options.method ?? 'GET', credentials: 'omit', headers };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    return this.#rawFetch(buildUrl(baseUrl, path, options.query), init);
  }

  async #parseResponse<T>(response: Response): Promise<T> {
    if (response.status === 204) return undefined as T;
    const data = await readJson(response);
    if (!response.ok) throw toError(response, data);
    if (data === undefined) throw new ExtensionApiError('INTERNAL_ERROR', response.status);
    return data as T;
  }

  async #rawFetch(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, { ...init, credentials: 'omit', redirect: 'error' });
    } catch {
      throw new ExtensionApiError('NETWORK_ERROR');
    }
  }
}
