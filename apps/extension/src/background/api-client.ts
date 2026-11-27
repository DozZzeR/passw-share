import type {
  Category, CreateSecretInput, Id, Project, PublicUser, SecretPayload, SecretSummary,
} from '../shared/types.js';
import { validateApiBaseUrl } from '../shared/url.js';
import type { SessionStore, StoredSession } from './session-store.js';
import type { SettingsStore } from './settings-store.js';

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
  method?: 'GET' | 'POST';
  body?: unknown;
  query?: Record<string, string | undefined>;
}

const errorCodePattern = /^[A-Z][A-Z_]{1,63}$/;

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
 * Binds sessions to `(apiBaseUrl, generation)` and coordinates single-flight + late-401 refresh
 * rotation so parallel requests never trigger backend refresh-replay revocation.
 */
export class BackgroundApiClient {
  #generation = 0;
  #refreshing: { apiBaseUrl: string; generation: number; promise: Promise<StoredSession | null> } | null = null;
  #writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly settings: SettingsStore,
    private readonly sessions: SessionStore,
  ) {}

  /** Serializes storage state transitions so concurrent login/connect/logout/setUrl never interleave. */
  #serializeWrite<T>(task: () => Promise<T>): Promise<T> {
    const next = this.#writeChain.then(task, task);
    this.#writeChain = next.then(() => undefined, () => undefined);
    return next;
  }

  async getStatus(): Promise<{ apiBaseUrl: string | null; user: PublicUser | null }> {
    const apiBaseUrl = await this.settings.getApiBaseUrl();
    const session = await this.sessions.get();
    if (!apiBaseUrl || !session || session.apiBaseUrl !== apiBaseUrl) {
      return { apiBaseUrl, user: null };
    }
    return { apiBaseUrl, user: session.user };
  }

  /** Updates the API URL and invalidates any previous session so old tokens are never sent to a new host. */
  setApiBaseUrl(rawUrl: string): Promise<string> {
    return this.#serializeWrite(async () => {
      const previous = await this.settings.getApiBaseUrl();
      const normalized = await this.settings.setApiBaseUrl(rawUrl);
      if (previous !== normalized) {
        this.#generation += 1;
        this.#refreshing = null;
        await this.sessions.clear();
      }
      return normalized;
    });
  }

  async login(email: string, password: string): Promise<PublicUser> {
    const baseUrl = await this.#requireBaseUrl();
    const generation = await this.#serializeWrite(async () => {
      const next = ++this.#generation;
      this.#refreshing = null;
      await this.sessions.clear();
      return next;
    });

    const response = await this.#rawFetch(buildUrl(baseUrl, '/auth/login'), {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, clientType: 'extension' }),
    });
    const data = await readJson(response);
    if (!response.ok) throw toError(response, data);

    const parsed = parseAuthPayload(data, response.status);
    return this.#serializeWrite(async () => {
      if (generation !== this.#generation) throw new ExtensionApiError('SESSION_SUPERSEDED', 401);
      await this.sessions.set({
        apiBaseUrl: baseUrl,
        generation,
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken,
        user: parsed.user,
      });
      return parsed.user;
    });
  }

  /**
   * Atomically exchanges a single-use connect code against `rawUrl` without clearing
   * an existing session if the code is invalid/expired, the payload is malformed, or network fails.
   */
  async connectWithCode(rawUrl: string, code: string): Promise<{ apiBaseUrl: string; user: PublicUser }> {
    const apiBaseUrl = validateApiBaseUrl(rawUrl);
    const startGeneration = this.#generation;

    const response = await this.#rawFetch(buildUrl(apiBaseUrl, '/auth/connect-codes/exchange'), {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    const data = await readJson(response);
    if (!response.ok) throw toError(response, data);

    const parsed = parseAuthPayload(data, response.status);
    return this.#serializeWrite(async () => {
      if (startGeneration !== this.#generation) throw new ExtensionApiError('SESSION_SUPERSEDED', 401);
      const previousSession = await this.sessions.get();
      const generation = this.#generation + 1;
      await this.sessions.set({
        apiBaseUrl,
        generation,
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken,
        user: parsed.user,
      });
      try {
        await this.settings.setApiBaseUrl(apiBaseUrl);
      } catch (error) {
        if (previousSession) await this.sessions.set(previousSession).catch(() => undefined);
        else await this.sessions.clear().catch(() => undefined);
        throw error;
      }
      this.#generation = generation;
      this.#refreshing = null;
      return { apiBaseUrl, user: parsed.user };
    });
  }

  async logout(): Promise<void> {
    const { baseUrl, session } = await this.#serializeWrite(async () => {
      const currentBase = await this.settings.getApiBaseUrl();
      const currentSession = await this.sessions.get();
      this.#generation += 1;
      this.#refreshing = null;
      await this.sessions.clear();
      return { baseUrl: currentBase, session: currentSession };
    });
    if (baseUrl && session && session.apiBaseUrl === baseUrl) {
      await this.#rawFetch(buildUrl(baseUrl, '/auth/logout'), {
        method: 'POST',
        headers: { Accept: 'application/json', Authorization: `Bearer ${session.accessToken}` },
      }).catch(() => undefined);
    }
  }

  listProjects(): Promise<Project[]> {
    return this.#authedRequest<Project[]>('/projects');
  }

  listCategories(projectId: Id): Promise<Category[]> {
    return this.#authedRequest<Category[]>(`/projects/${encodeURIComponent(projectId)}/categories`);
  }

  listSecrets(filter: { projectId?: Id; domain?: string }): Promise<SecretSummary[]> {
    return this.#authedRequest<SecretSummary[]>('/secrets', { query: filter });
  }

  revealSecret(secretId: Id): Promise<SecretPayload> {
    return this.#authedRequest<SecretPayload>(`/secrets/${encodeURIComponent(secretId)}/reveal`, { method: 'POST' });
  }

  createSecret(input: CreateSecretInput): Promise<SecretSummary> {
    return this.#authedRequest<SecretSummary>('/secrets', { method: 'POST', body: input });
  }

  async #requireBaseUrl(): Promise<string> {
    const baseUrl = await this.settings.getApiBaseUrl();
    if (!baseUrl) throw new ExtensionApiError('API_URL_NOT_CONFIGURED');
    return baseUrl;
  }

  async #authedRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const baseUrl = await this.#requireBaseUrl();
    const session = await this.#activeSession(baseUrl);
    const first = await this.#sendWithToken(baseUrl, path, options, session.accessToken);
    if (first.status !== 401) return this.#parseResponse<T>(first);

    // Handle 401: either reuse an already-rotated token from the same session (late 401)
    // or run a single-flight refresh rotation.
    const refreshed = await this.#refreshOrReuse(baseUrl, session);
    if (!refreshed || refreshed.apiBaseUrl !== baseUrl || refreshed.generation !== this.#generation) {
      throw new ExtensionApiError('AUTHENTICATION_FAILED', 401);
    }
    const second = await this.#sendWithToken(baseUrl, path, options, refreshed.accessToken);
    if (second.status === 401 && refreshed.generation === this.#generation) {
      await this.sessions.clear();
    }
    return this.#parseResponse<T>(second);
  }

  async #activeSession(baseUrl: string): Promise<StoredSession> {
    const session = await this.sessions.get();
    if (!session || session.apiBaseUrl !== baseUrl) {
      throw new ExtensionApiError('AUTHENTICATION_FAILED', 401);
    }
    // Sync generation after service-worker wakeups from chrome.storage.session.
    if (session.generation > this.#generation) this.#generation = session.generation;
    return session;
  }

  async #refreshOrReuse(baseUrl: string, failedSession: StoredSession): Promise<StoredSession | null> {
    if (failedSession.generation !== this.#generation || failedSession.apiBaseUrl !== baseUrl) return null;

    // If another request already finished rotating this exact session, reuse the newer token.
    const latest = await this.sessions.get();
    if (failedSession.generation !== this.#generation) return null;
    if (
      latest &&
      latest.apiBaseUrl === baseUrl &&
      latest.generation === failedSession.generation &&
      latest.accessToken !== failedSession.accessToken
    ) {
      return latest;
    }

    if (
      this.#refreshing &&
      this.#refreshing.apiBaseUrl === baseUrl &&
      this.#refreshing.generation === failedSession.generation
    ) {
      return this.#refreshing.promise;
    }

    let promise: Promise<StoredSession | null> | null = null;
    promise = (async (): Promise<StoredSession | null> => {
      try {
        const response = await this.#rawFetch(buildUrl(baseUrl, '/auth/refresh'), {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: failedSession.refreshToken }),
        });
        const data = await readJson(response);
        return await this.#serializeWrite(async () => {
          if (failedSession.generation !== this.#generation) return null;
          if (!response.ok) {
            await this.sessions.clear();
            return null;
          }
          const tokens = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : null;
          if (!tokens || !isNonEmptyString(tokens.accessToken) || !isNonEmptyString(tokens.refreshToken)) {
            return null;
          }
          const updated: StoredSession = {
            ...failedSession,
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
          };
          await this.sessions.set(updated);
          return updated;
        });
      } catch {
        return null;
      } finally {
        if (this.#refreshing?.promise === promise) this.#refreshing = null;
      }
    })();

    this.#refreshing = { apiBaseUrl: baseUrl, generation: failedSession.generation, promise };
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
