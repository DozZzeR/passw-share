// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { clipboardDigest } from '../src/shared/clipboard-digest.js';
import { BackgroundApiClient } from '../src/background/api-client.js';
import { CLIPBOARD_ALARM_NAME, createClipboardManager } from '../src/background/clipboard-manager.js';
import { createPendingSaveStore, PENDING_SAVE_ALARM_NAME } from '../src/background/pending-save-store.js';
import { createMessageRouter } from '../src/background/router.js';
import { createSessionStore } from '../src/background/session-store.js';
import { createSettingsStore, DEFAULT_PROFILE_ID } from '../src/background/settings-store.js';
import { createVaultLockManager, IDLE_LOCK_ALARM_NAME } from '../src/background/vault-lock.js';
import { clearClipboardIfMatching } from '../src/offscreen/clipboard.js';
import type { ChromeStorageArea } from '../src/shared/chrome.d.ts';
import type { PublicUser } from '../src/shared/types.js';
import { originPermissionPattern, parseConnectString, validateApiBaseUrl } from '../src/shared/url.js';

function memoryStorage(): ChromeStorageArea & { dump(): Record<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    async get(keys) {
      if (!keys) return Object.fromEntries(data);
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of list) if (data.has(k)) out[k] = data.get(k);
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) data.set(k, v);
    },
    async remove(keys) {
      for (const k of (Array.isArray(keys) ? keys : [keys])) data.delete(k);
    },
    dump: () => Object.fromEntries(data),
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const RUNTIME_ID = 'ext-runtime-1';
const sampleUser: PublicUser = {
  id: 'u1', email: 'alice@example.test', name: 'Alice', systemRole: 'user', status: 'active',
};

describe('Server profile description', () => {
  it('keeps the description through URL and name changes and clears it with an empty string', async () => {
    const store = createSettingsStore(memoryStorage());
    const created = await store.setApiBaseUrl('https://a.test/api', { label: 'A', description: '  Team vault  ' });
    expect(created.description).toBe('Team vault');
    const moved = await store.setApiBaseUrl('https://b.test/api', { profileId: created.id, label: 'B' });
    expect(moved).toEqual({ id: created.id, label: 'B', apiBaseUrl: 'https://b.test/api', description: 'Team vault' });
    const cleared = await store.setApiBaseUrl('https://b.test/api', { profileId: created.id, description: '' });
    expect(cleared).not.toHaveProperty('description');
    expect((await store.load()).profiles).toEqual([cleared]);
  });
});

describe('Background Service Worker isolation, refresh mutex & domain binding', () => {
  it('enforces HTTPS for non-local servers and clears session when switching servers', async () => {
    expect(() => validateApiBaseUrl('http://vault.example.com/api')).toThrow('HTTPS_REQUIRED');
    expect(validateApiBaseUrl('https://vault.example.com/api/')).toBe('https://vault.example.com/api');
    expect(validateApiBaseUrl('http://localhost:8080/api/')).toBe('http://localhost:8080/api');
    // Chrome match patterns must omit port numbers so optional_host_permissions accepts localhost:8080.
    expect(originPermissionPattern('http://localhost:8080/api')).toBe('http://localhost/*');
    expect(originPermissionPattern('https://vault.example.com:8443/api')).toBe('https://vault.example.com/*');

    const local = memoryStorage();
    const session = memoryStorage();
    const client = new BackgroundApiClient(createSettingsStore(local), createSessionStore(session));
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      user: sampleUser, accessToken: 'tok-1', refreshToken: 'ref-1',
    })));

    await client.setApiBaseUrl('https://vault-a.example.test/api');
    await client.login('alice@example.test', 'pw');
    // Tokens live strictly in session storage, never in local storage.
    expect(JSON.stringify(local.dump())).not.toContain('tok-1');
    expect(JSON.stringify(local.dump())).not.toContain('ref-1');
    expect(JSON.stringify(session.dump())).toContain('tok-1');

    // Switching API URL on the same profile must wipe its tokens so they are never sent to vault-b.
    await client.setApiBaseUrl('https://vault-b.example.test/api', { profileId: DEFAULT_PROFILE_ID });
    expect(await client.getStatus()).toMatchObject({ apiBaseUrl: 'https://vault-b.example.test/api', user: null });
    expect(await createSessionStore(session).getAll()).toEqual({});
  });

  it('preserves the session on transient refresh failures and clears it on definitive 401/403', async () => {
    const sessions = createSessionStore(memoryStorage());
    const client = new BackgroundApiClient(createSettingsStore(memoryStorage()), sessions);
    let refreshMode: '503' | '429' | 'network' | '401' = '503';
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).endsWith('/auth/login')) return jsonResponse({
        user: sampleUser, accessToken: 'test-access', refreshToken: 'test-refresh',
      });
      if (String(url).endsWith('/auth/refresh')) {
        if (refreshMode === 'network') throw new TypeError('connection reset');
        if (refreshMode === '429') {
          return new Response(JSON.stringify({ error: 'RATE_LIMITED' }), {
            status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '12' },
          });
        }
        return jsonResponse({}, refreshMode === '503' ? 503 : 401);
      }
      return jsonResponse({}, 401);
    }));
    await client.login('user@example.test', 'test-password', { url: 'https://vault.example.test/api' });

    await expect(client.listProjects()).rejects.toMatchObject({ status: 503 });
    expect(await sessions.get(DEFAULT_PROFILE_ID)).toMatchObject({ refreshToken: 'test-refresh' });

    refreshMode = '429';
    await expect(client.listProjects()).rejects.toMatchObject({ code: 'RATE_LIMITED', status: 429, retryAfterSeconds: 12 });
    expect(await sessions.get(DEFAULT_PROFILE_ID)).toMatchObject({ refreshToken: 'test-refresh' });

    // Lost response after server-side refresh: session is kept until retry receives definitive 401.
    refreshMode = 'network';
    await expect(client.listProjects()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    expect(await sessions.get(DEFAULT_PROFILE_ID)).toMatchObject({ refreshToken: 'test-refresh' });

    refreshMode = '401';
    await expect(client.listProjects()).rejects.toMatchObject({ code: 'AUTHENTICATION_FAILED', status: 401 });
    expect(await sessions.get(DEFAULT_PROFILE_ID)).toBeNull();
  });

  it('uses a single-flight refresh mutex and reuses already-rotated tokens on late 401s', async () => {
    const local = memoryStorage();
    const session = memoryStorage();
    const client = new BackgroundApiClient(createSettingsStore(local), createSessionStore(session));

    let refreshCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/auth/login')) {
        return jsonResponse({ user: sampleUser, accessToken: 'at-1', refreshToken: 'rt-1' });
      }
      if (url.endsWith('/auth/refresh')) {
        refreshCount += 1;
        await new Promise((r) => setTimeout(r, 10));
        return jsonResponse({ accessToken: 'at-2', refreshToken: 'rt-2' });
      }
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (auth === 'Bearer at-1') return jsonResponse({ error: 'AUTHENTICATION_FAILED' }, 401);
      if (auth === 'Bearer at-2') return jsonResponse([{ id: 'p1', workspaceId: 'w1', name: 'P', createdBy: 'u1', isPersonal: true }]);
      return jsonResponse({ error: 'UNEXPECTED' }, 500);
    });
    vi.stubGlobal('fetch', fetchMock);

    await client.setApiBaseUrl('https://vault.example.test/api');
    await client.login('alice@example.test', 'pw');

    // 5 parallel requests all hit 401 on at-1 -> must trigger EXACTLY ONE /auth/refresh.
    const results = await Promise.all(Array.from({ length: 5 }, () => client.listProjects()));
    expect(results).toHaveLength(5);
    expect(refreshCount).toBe(1);
    expect(results.every((list) => list[0]?.id === 'p1')).toBe(true);
    // Every fetch must omit cookies and block redirects so POST bodies/tokens cannot be replayed.
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.credentials).toBe('omit');
      expect(init?.redirect).toBe('error');
    }
  });

  it('keeps the session when /auth/refresh fails with 5xx and drops it only on 401', async () => {
    const local = memoryStorage();
    const session = memoryStorage();
    const client = new BackgroundApiClient(createSettingsStore(local), createSessionStore(session));
    let refreshStatus = 503;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/auth/login')) return jsonResponse({ user: sampleUser, accessToken: 'at-1', refreshToken: 'rt-1' });
      if (url.endsWith('/auth/refresh')) return jsonResponse({ error: 'X' }, refreshStatus);
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
      return auth === 'Bearer at-1' ? jsonResponse({ error: 'AUTHENTICATION_FAILED' }, 401) : jsonResponse([]);
    }));
    await client.setApiBaseUrl('https://vault.example.test/api');
    await client.login('alice@example.test', 'pw');

    await expect(client.listProjects()).rejects.toMatchObject({ status: 503 });
    expect(JSON.stringify(session.dump())).toContain('rt-1');

    refreshStatus = 401;
    await expect(client.listProjects()).rejects.toMatchObject({ code: 'AUTHENTICATION_FAILED' });
    expect(JSON.stringify(session.dump())).not.toContain('rt-1');
  });

  it('blocks popup-only actions from content script tabs and enforces sender.url domain binding with TOCTOU re-check', async () => {
    const local = memoryStorage();
    const session = memoryStorage();
    const client = new BackgroundApiClient(createSettingsStore(local), createSessionStore(session));
    const clipboard = createClipboardManager(memoryStorage(), {
      runtime: { id: RUNTIME_ID, sendMessage: vi.fn(), onMessage: { addListener: vi.fn() }, getURL: (p) => p },
    });
    const router = createMessageRouter(RUNTIME_ID, client, clipboard);

    let domainMovedMidFlight = false;
    let versionBumpedMidFlight = false;
    let secretListCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/login')) {
        return jsonResponse({ user: sampleUser, accessToken: 'at-1', refreshToken: 'rt-1' });
      }
      if (url.includes('/secrets?domain=app.example.test')) {
        secretListCalls += 1;
        if (domainMovedMidFlight && secretListCalls > 1) return jsonResponse([]);
        const version = versionBumpedMidFlight && secretListCalls > 1 ? 2 : 1;
        return jsonResponse([
          { id: 's1', projectId: 'p1', title: 'App Login', domain: 'app.example.test', username: 'alice', version },
        ]);
      }
      if (url.includes('/secrets?domain=evil.example.test')) return jsonResponse([]);
      if (url.endsWith('/secrets/s1/reveal')) return jsonResponse({ password: 'top-secret-password', notes: 'private' });
      return jsonResponse({ error: 'NOT_FOUND' }, 404);
    }));

    const popupSender = { id: RUNTIME_ID, url: 'chrome-extension://ext-runtime-1/popup.html' };
    const appTabSender = { id: RUNTIME_ID, url: 'https://app.example.test/login', tab: { id: 1, url: 'https://app.example.test/login' } };
    const evilTabSender = { id: RUNTIME_ID, url: 'https://evil.example.test/phish', tab: { id: 2, url: 'https://evil.example.test/phish' } };

    await router({ type: 'SET_API_BASE_URL', url: 'https://vault.example.test/api' }, popupSender);
    await router({ type: 'LOGIN', email: 'alice@example.test', password: 'pw' }, popupSender);

    // Compromised webpage tab cannot call popup-only actions
    expect(await router({ type: 'LIST_PROJECTS' }, evilTabSender)).toEqual({ ok: false, error: 'FORBIDDEN' });
    expect(await router({ type: 'REVEAL_SECRET', secretId: 's1' }, evilTabSender)).toEqual({ ok: false, error: 'FORBIDDEN' });

    // Content script candidates contain ONLY opaque { id, title, username } — no password, notes, or URL
    const cands = await router({ type: 'GET_DOMAIN_CANDIDATES' }, appTabSender);
    expect(cands.ok).toBe(true);
    const issued = (cands as { ok: true; data: { id: string; title: string; username?: string }[] }).data;
    expect(issued).toHaveLength(1);
    expect(issued[0]).toMatchObject({ title: 'App Login', username: 'alice' });
    const fillHandle = issued[0]!.id;

    // Raw unissued secretId and cross-domain reveal attempt from evil tab are rejected
    expect(await router({ type: 'REVEAL_FOR_FILL', secretId: 's1' }, appTabSender)).toEqual({ ok: false, error: 'FILL_EXPIRED' });
    expect(await router({ type: 'REVEAL_FOR_FILL', secretId: fillHandle }, evilTabSender)).toEqual({ ok: false, error: 'PROFILE_CHANGED' });

    // Matching domain reveal with issued handle succeeds
    expect(await router({ type: 'REVEAL_FOR_FILL', secretId: fillHandle }, appTabSender)).toEqual({
      ok: true, data: { username: 'alice', password: 'top-secret-password' },
    });

    // TOCTOU: if secret domain changed mid-flight, REVEAL_FOR_FILL discards password
    secretListCalls = 0;
    domainMovedMidFlight = true;
    expect(await router({ type: 'REVEAL_FOR_FILL', secretId: fillHandle }, appTabSender)).toEqual({
      ok: false, error: 'DOMAIN_MISMATCH',
    });

    // ABA TOCTOU: if secret version bumped mid-flight (even with same domain), REVEAL_FOR_FILL rejects
    secretListCalls = 0;
    domainMovedMidFlight = false;
    versionBumpedMidFlight = true;
    expect(await router({ type: 'REVEAL_FOR_FILL', secretId: fillHandle }, appTabSender)).toEqual({
      ok: false, error: 'DOMAIN_MISMATCH',
    });
  });

  it('schedules background clipboard auto-clear via alarm + offscreen document and flushes on logout', async () => {
    const clearAlarm = vi.fn();
    const createAlarm = vi.fn();
    const createDoc = vi.fn(async () => undefined);
    const closeDoc = vi.fn(async () => undefined);
    const sendMsg = vi.fn<(message: unknown) => void>();

    const clipboardSession = memoryStorage();
    let clearSucceeded = false;
    const newManager = () => createClipboardManager(clipboardSession, {
      alarms: { clear: clearAlarm, create: createAlarm, onAlarm: { addListener: vi.fn() } },
      offscreen: { hasDocument: async () => false, createDocument: createDoc, closeDocument: closeDoc },
      runtime: {
        id: RUNTIME_ID,
        sendMessage: async <TRes,>(message: unknown) => {
          sendMsg(message);
          return { ok: clearSucceeded } as TRes;
        },
        onMessage: { addListener: vi.fn() },
        getURL: (p) => `chrome-extension://id/${p}`,
      },
    });

    const manager = newManager();
    await manager.schedule('pw-1', 45_000);
    await manager.schedule('pw-2', 0);
    expect(JSON.stringify(clipboardSession.dump())).not.toContain('pw-2');
    expect(createAlarm).toHaveBeenCalledTimes(2);

    await manager.handleAlarm(CLIPBOARD_ALARM_NAME);
    expect(createDoc).toHaveBeenCalledTimes(1);
    const firstMsg = sendMsg.mock.calls[0]?.[0] as { type: string; digest: string; salt: string };
    expect(firstMsg.type).toBe('OFFSCREEN_CLEAR_CLIPBOARD');
    expect(firstMsg.salt).toMatch(/^[0-9a-f]{32}$/);
    expect(firstMsg.digest).toBe(await clipboardDigest('pw-2', firstMsg.salt));
    expect(closeDoc).toHaveBeenCalledTimes(1);
    expect(createAlarm).toHaveBeenCalledTimes(3);
    expect(Object.keys(clipboardSession.dump())).toHaveLength(1);

    // Service worker restart still completes pending clear on alarm once offscreen succeeds.
    clearSucceeded = true;
    const pendingJob = Object.values(clipboardSession.dump())[0] as { salt: string; digest: string; dueAt: number; attempts: number };
    await clipboardSession.set({ passwshare_clipboard_job: { ...pendingJob, dueAt: Date.now() - 1 } });
    await newManager().handleAlarm(CLIPBOARD_ALARM_NAME);
    expect(clipboardSession.dump()).toEqual({});

    // Bounded retries: after 3 failed attempts, stop retrying and drop the job.
    clearSucceeded = false;
    await manager.schedule('pw-fail', 0);
    for (let i = 0; i < 3; i += 1) {
      await manager.flushNow();
    }
    expect(clipboardSession.dump()).toEqual({});

    // Flushing immediately (e.g. on LOGOUT) clears clipboard instead of leaving secret behind.
    clearSucceeded = true;
    await manager.schedule('pw-3', 45_000);
    await manager.flushNow();
    const lastMsg = sendMsg.mock.calls.at(-1)?.[0] as { type: string; digest: string; salt: string };
    expect(lastMsg.type).toBe('OFFSCREEN_CLEAR_CLIPBOARD');
    expect(lastMsg.digest).toBe(await clipboardDigest('pw-3', lastMsg.salt));
  });

  it('offscreen clearClipboardIfMatching checks digest, preserves modified clipboard, and reports permission failure', async () => {
    const salt = '0123456789abcdef0123456789abcdef';
    const expected = await clipboardDigest('copied-secret', salt);

    // 1. Matching content -> clears clipboard and returns true.
    let clip = 'copied-secret';
    const writeText = vi.fn(async (value: string) => { clip = value; });
    const navMatching = { clipboard: { readText: async () => clip, writeText } } as unknown as Navigator;
    const dummyDoc = {
      createElement: () => ({ style: {}, focus() {}, remove() {}, value: '' }),
      body: { appendChild() {} },
      execCommand: () => false,
      addEventListener() {},
      removeEventListener() {},
    } as unknown as Document;
    expect(await clearClipboardIfMatching(expected, salt, dummyDoc, navMatching)).toBe(true);
    expect(clip).toBe('');
    expect(writeText).toHaveBeenCalledWith('');

    // 2. User copied something else -> leaves clipboard untouched and returns true.
    clip = 'user-own-text';
    writeText.mockClear();
    expect(await clearClipboardIfMatching(expected, salt, dummyDoc, navMatching)).toBe(true);
    expect(clip).toBe('user-own-text');
    expect(writeText).not.toHaveBeenCalled();

    // 3. Permission denied on both Clipboard API and execCommand -> returns false.
    const navDenied = {
      clipboard: {
        readText: async () => { throw new Error('NotAllowedError'); },
        writeText: async () => { throw new Error('NotAllowedError'); },
      },
    } as unknown as Navigator;
    expect(await clearClipboardIfMatching(expected, salt, dummyDoc, navDenied)).toBe(false);
  });

  it('parses connect strings safely, preserves prior session on a failed sign-in to another server, and blocks content-script LOGIN', async () => {
    expect(parseConnectString('passwshare://connect?api=https%3A%2F%2Fvault.example.test%2Fapi&email=dana%40example.test')).toEqual({
      apiBaseUrl: 'https://vault.example.test/api',
      email: 'dana@example.test',
    });
    // A phone's one-time code is not read, only the address is used.
    expect(parseConnectString('passwshare://connect?api=http%3A%2F%2Flocalhost%3A8080%2Fapi&code=0123456789abcdef')).toEqual({
      apiBaseUrl: 'http://localhost:8080/api',
      email: '',
    });
    expect(() => parseConnectString('passwshare://connect?api=http%3A%2F%2Fevil.test%2Fapi&email=a%40b.test')).toThrow('HTTPS_REQUIRED');
    expect(() => parseConnectString('passwshare://connect?email=a%40b.test')).toThrow('INVALID_CONNECT_STRING');
    expect(() => parseConnectString('https://vault.test/api')).toThrow('INVALID_CONNECT_STRING');

    const local = memoryStorage();
    const session = memoryStorage();
    const client = new BackgroundApiClient(createSettingsStore(local), createSessionStore(session));
    const clipboard = createClipboardManager(memoryStorage(), {
      runtime: { id: RUNTIME_ID, sendMessage: vi.fn(), onMessage: { addListener: vi.fn() }, getURL: (p) => p },
    });
    const router = createMessageRouter(RUNTIME_ID, client, clipboard);

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://vault-b.example.test/api/auth/login') {
        const body = JSON.parse(String(init?.body)) as { password: string };
        if (body.password === 'wrong-pw') return jsonResponse({ error: 'AUTHENTICATION_FAILED' }, 401);
        if (body.password === 'malformed-pw') return jsonResponse({}, 200);
        return jsonResponse({ user: sampleUser, accessToken: 'new-at', refreshToken: 'new-rt' });
      }
      if (url.endsWith('/auth/login')) {
        return jsonResponse({ user: sampleUser, accessToken: 'old-at', refreshToken: 'old-rt' });
      }
      return jsonResponse({ error: 'NOT_FOUND' }, 404);
    }));

    const popupSender = { id: RUNTIME_ID, url: 'chrome-extension://ext-runtime-1/popup.html' };
    const tabSender = { id: RUNTIME_ID, url: 'https://evil.test/', tab: { id: 9, url: 'https://evil.test/' } };

    await router({ type: 'SET_API_BASE_URL', url: 'https://vault-a.example.test/api' }, popupSender);
    await router({ type: 'LOGIN', email: 'alice@example.test', password: 'pw' }, popupSender);

    // Content script cannot sign in.
    expect(await router({
      type: 'LOGIN', url: 'https://vault-b.example.test/api', email: 'alice@example.test', password: 'right-pw',
    }, tabSender)).toEqual({ ok: false, error: 'FORBIDDEN' });

    // A failed sign-in (401 or malformed 200 {}) must preserve the previous valid session on vault-a.
    const failed = await router({
      type: 'LOGIN', url: 'https://vault-b.example.test/api', email: 'alice@example.test', password: 'wrong-pw',
    }, popupSender);
    expect(failed).toEqual({ ok: false, error: 'AUTHENTICATION_FAILED', status: 401 });
    expect(await client.getStatus()).toMatchObject({ apiBaseUrl: 'https://vault-a.example.test/api', user: sampleUser });

    const malformed = await router({
      type: 'LOGIN', url: 'https://vault-b.example.test/api', email: 'alice@example.test', password: 'malformed-pw',
    }, popupSender);
    expect(malformed).toEqual({ ok: false, error: 'INTERNAL_ERROR', status: 200 });
    expect(await client.getStatus()).toMatchObject({ apiBaseUrl: 'https://vault-a.example.test/api', user: sampleUser });

    // A successful one adds vault-b as a second profile while preserving vault-a's session.
    const ok = await router({
      type: 'LOGIN', url: 'https://vault-b.example.test/api', email: 'alice@example.test', password: 'right-pw',
    }, popupSender);
    expect(ok).toMatchObject({ ok: true, data: { apiBaseUrl: 'https://vault-b.example.test/api', user: sampleUser } });
    const status = await client.getStatus();
    expect(status).toMatchObject({ apiBaseUrl: 'https://vault-b.example.test/api', user: sampleUser });
    expect(status.profiles).toHaveLength(2);
    expect(status.profiles.every((p) => p.user?.id === sampleUser.id)).toBe(true);
  });

  it('isolates multiple server profiles, rejects cross-profile REVEAL_FOR_FILL, and hints when /api is missing', async () => {
    const local = memoryStorage();
    const session = memoryStorage();
    const client = new BackgroundApiClient(createSettingsStore(local), createSessionStore(session));
    const clipboard = createClipboardManager(memoryStorage(), {
      runtime: { id: RUNTIME_ID, sendMessage: vi.fn(), onMessage: { addListener: vi.fn() }, getURL: (p) => p },
    });
    const router = createMessageRouter(RUNTIME_ID, client, clipboard);

    const corpUser: PublicUser = {
      id: 'u-corp', email: 'alice@corp.test', name: 'Corp Alice', systemRole: 'user', status: 'active',
    };
    const seenAuthByHost: Record<string, string | undefined> = {};

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (
        url === 'http://localhost:8080/auth/login' ||
        url === 'https://vault.example.test/passwshare/auth/login'
      ) {
        return new Response('<!doctype html><html><body>SPA</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      if (url === 'https://home.test/api/auth/login') {
        return jsonResponse({ user: sampleUser, accessToken: 'home-at', refreshToken: 'home-rt' });
      }
      if (url === 'https://corp.test/api/auth/login') {
        return jsonResponse({ user: corpUser, accessToken: 'corp-at', refreshToken: 'corp-rt' });
      }
      if (url.startsWith('https://home.test/api/secrets')) {
        seenAuthByHost['home.test'] = auth;
        return jsonResponse([{ id: 's-shared', projectId: 'p1', title: 'Home GH', domain: 'github.com', username: 'home', version: 1 }]);
      }
      if (url.startsWith('https://corp.test/api/secrets')) {
        seenAuthByHost['corp.test'] = auth;
        return jsonResponse([{ id: 's-shared', projectId: 'p2', title: 'Corp GH', domain: 'github.com', username: 'corp', version: 1 }]);
      }
      return jsonResponse({ error: 'NOT_FOUND' }, 404);
    }));

    const popupSender = { id: RUNTIME_ID, url: 'chrome-extension://ext-runtime-1/popup.html' };
    const tabSender = { id: RUNTIME_ID, url: 'https://github.com/login', tab: { id: 7, url: 'https://github.com/login' } };

    // Missing /api prefix (root or nested subpath) returns API_PATH_HINT.
    expect(await router({
      type: 'LOGIN', url: 'http://localhost:8080', email: 'a@b.test', password: 'pw',
    }, popupSender)).toEqual({ ok: false, error: 'API_PATH_HINT', status: 200 });
    expect(await router({
      type: 'LOGIN', url: 'https://vault.example.test/passwshare', email: 'a@b.test', password: 'pw',
    }, popupSender)).toEqual({ ok: false, error: 'API_PATH_HINT', status: 200 });

    // Sign into two independent servers.
    const homeLogin = await router({
      type: 'LOGIN', url: 'https://home.test/api', label: 'Personal', email: 'alice@example.test', password: 'pw',
    }, popupSender);
    expect(homeLogin.ok).toBe(true);
    const corpLogin = await router({
      type: 'LOGIN', url: 'https://corp.test/api', label: 'Corp', email: 'alice@corp.test', password: 'pw',
    }, popupSender);
    expect(corpLogin.ok).toBe(true);

    // Fetch candidates while Corp is active, then switch to Personal -> stale REVEAL_FOR_FILL & stale CREATE_SECRET must fail.
    const cands = await router({ type: 'GET_DOMAIN_CANDIDATES' }, tabSender);
    expect(cands.ok).toBe(true);
    const corpHandle = (cands as { ok: true; data: { id: string; title: string; username?: string }[] }).data[0]!.id;
    expect(seenAuthByHost['corp.test']).toBe('Bearer corp-at');

    const status = await client.getStatus();
    const homeProfile = status.profiles.find((p) => p.label === 'Personal')!;
    const corpProfile = status.profiles.find((p) => p.label === 'Corp')!;

    await router({ type: 'SWITCH_PROFILE', profileId: homeProfile.id }, popupSender);
    expect(await router({ type: 'REVEAL_FOR_FILL', secretId: corpHandle }, tabSender)).toEqual({
      ok: false, error: 'PROFILE_CHANGED',
    });
    expect(await router({
      type: 'CREATE_SECRET',
      profileId: corpProfile.id,
      input: { projectId: 'p2', title: 'Stale', payload: { password: 'never-cross-server' } },
    }, popupSender)).toEqual({ ok: false, error: 'PROFILE_CHANGED', status: 409 });

    // Logout from Corp must leave Personal signed in.
    await router({ type: 'LOGOUT', profileId: corpProfile.id }, popupSender);
    const afterLogout = await client.getStatus();
    expect(afterLogout.profiles.find((p) => p.id === homeProfile.id)?.user).toEqual(sampleUser);
    expect(afterLogout.profiles.find((p) => p.id === corpProfile.id)?.user).toBeNull();
  });

  it('encrypts refresh tokens with master password, enforces idle lock, and migrates legacy storage keys', async () => {
    let clock = 1_700_000_000_000;
    const local = memoryStorage();
    const session = memoryStorage();

    // Seed legacy v1 keys to verify automatic migration into `default` profile.
    await local.set({ passwshare_api_base_url: 'https://legacy.test/api' });
    await session.set({
      passwshare_session: {
        apiBaseUrl: 'https://legacy.test/api',
        generation: 1,
        accessToken: 'legacy-at',
        refreshToken: 'legacy-rt',
        user: sampleUser,
      },
    });

    const settingsStore = createSettingsStore(local);
    const sessionStore = createSessionStore(session);
    const createAlarm = vi.fn();
    const clearAlarm = vi.fn();
    const lock = createVaultLockManager(settingsStore, sessionStore, {
      alarms: { create: createAlarm, clear: clearAlarm, onAlarm: { addListener: vi.fn() } },
      now: () => clock,
    });
    const client = new BackgroundApiClient(settingsStore, sessionStore, lock);

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/auth/refresh')) {
        return jsonResponse({ accessToken: 'rotated-at', refreshToken: 'rotated-rt' });
      }
      return jsonResponse({ error: 'NOT_FOUND' }, 404);
    }));

    // Migration preserves active session seamlessly; session mode stores no plaintext tokens in storage.local.
    const migrated = await client.getStatus();
    expect(migrated).toMatchObject({ apiBaseUrl: 'https://legacy.test/api', user: sampleUser, activeProfileId: DEFAULT_PROFILE_ID });
    expect(JSON.stringify(local.dump())).not.toContain('legacy-at');
    expect(JSON.stringify(local.dump())).not.toContain('legacy-rt');

    // 1. Idle lock: fresh activity prevents lock; expired deadline locks via serialized handleIdleAlarm.
    await client.setUnlockMode('idle_lock', { idleLockMinutes: 5 });
    expect(JSON.stringify(local.dump())).not.toContain('legacy-at');
    expect(JSON.stringify(local.dump())).not.toContain('legacy-rt');
    clock += 2 * 60_000;
    await client.handleIdleAlarm(IDLE_LOCK_ALARM_NAME);
    expect((await client.getStatus()).user).toEqual(sampleUser);

    clock += 4 * 60_000;
    await client.handleIdleAlarm(IDLE_LOCK_ALARM_NAME);
    expect((await client.getStatus()).user).toBeNull();

    // 2. Master password mode: local storage holds ONLY ciphertext (never plaintext tokens).
    await sessionStore.set({
      profileId: DEFAULT_PROFILE_ID,
      apiBaseUrl: 'https://legacy.test/api',
      generation: 2,
      accessToken: 'plain-at-secret',
      refreshToken: 'plain-rt-secret',
      user: sampleUser,
    });
    await client.setUnlockMode('master_password', { masterPassword: 'my-master-password' });
    const rawLocal = JSON.stringify(local.dump());
    expect(rawLocal).not.toContain('plain-at-secret');
    expect(rawLocal).not.toContain('plain-rt-secret');
    expect(rawLocal).not.toContain('my-master-password');

    // Lock wipes session storage; wrong password fails; right password refreshes & unlocks.
    const lockedStatus = await client.lockNow();
    expect(lockedStatus.locked).toBe(true);
    expect(lockedStatus.user).toBeNull();
    await expect(client.unlockVault('wrong-password')).rejects.toThrow('INVALID_MASTER_PASSWORD');

    const unlocked = await client.unlockVault('my-master-password');
    expect(unlocked.locked).toBe(false);
    expect(unlocked.user).toEqual(sampleUser);
    expect(JSON.stringify(local.dump())).not.toContain('rotated-rt');

    // Simulate SW restart (new lock manager with null ramKey while session tokens remain in storage.session):
    // no mode switch may bypass unlock, and explicit reset must atomically wipe stored sessions.
    const restartedLock = createVaultLockManager(settingsStore, sessionStore, { now: () => clock });
    const restartedClient = new BackgroundApiClient(settingsStore, sessionStore, restartedLock);
    expect((await restartedClient.getStatus()).locked).toBe(true);
    await expect(restartedClient.setUnlockMode('session')).rejects.toThrow('LOCKED');
    await expect(restartedClient.setUnlockMode('idle_lock', { idleLockMinutes: 10 })).rejects.toThrow('LOCKED');
    await expect(restartedClient.setUnlockMode('master_password', { masterPassword: 'replacement-pw' })).rejects.toThrow('LOCKED');
    expect((await restartedClient.getStatus()).unlockMode).toBe('master_password');
    await expect(restartedClient.listProjects()).rejects.toMatchObject({ code: 'LOCKED' });

    const resetStatus = await restartedClient.resetEncryptedVault();
    expect(resetStatus).toMatchObject({ unlockMode: 'session', locked: false, hasEncryptedVault: false, user: null });
    expect(await sessionStore.getAll()).toEqual({});
    await expect(restartedClient.listProjects()).rejects.toMatchObject({ code: 'AUTHENTICATION_FAILED' });
  }, 15_000);

  it('requires a 12-character master password and re-encrypts an older vault at the next unlock', async () => {
    const settingsStore = createSettingsStore(memoryStorage());
    const sessionStore = createSessionStore(memoryStorage());
    const lock = createVaultLockManager(settingsStore, sessionStore);
    await expect(lock.setUnlockMode('master_password', { masterPassword: 'elevenchars' }, {})).rejects.toThrow('WEAK_MASTER_PASSWORD');
    expect((await settingsStore.load()).unlockMode).toBe('session');

    // A vault as the previous version wrote it: 210,000 iterations, a password of 8 characters.
    const entries = [{ profileId: DEFAULT_PROFILE_ID, apiBaseUrl: 'https://vault.test/api', refreshToken: 'rt', user: sampleUser }];
    const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encode = (text: string) => new TextEncoder().encode(text);
    const base = await crypto.subtle.importKey('raw', encode('12345678'), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 210_000 }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt'],
    );
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encode('passwshare-ext-vault-v1') }, key, encode(JSON.stringify({ entries })),
    ));
    const old = { v: 1 as const, saltB64: b64(salt), ivB64: b64(iv), ciphertextB64: b64(ciphertext) };
    await settingsStore.setUnlockSettings({ unlockMode: 'master_password', encryptedVault: old });

    await expect(lock.unlockWithMasterPassword('87654321', lock.generation())).rejects.toThrow('INVALID_MASTER_PASSWORD');
    expect((await settingsStore.load()).encryptedVault).toEqual(old);
    expect(await lock.unlockWithMasterPassword('12345678', lock.generation())).toEqual(entries);
    const upgraded = (await settingsStore.load()).encryptedVault!;
    expect(upgraded.v).toBe(2);
    expect(upgraded.saltB64).not.toBe(old.saltB64);

    // What is saved after the upgrade opens with the same password.
    await lock.persistRefreshEntries([{ ...entries[0]!, refreshToken: 'rt-2' }]);
    await lock.lockNow();
    expect((await lock.unlockWithMasterPassword('12345678', lock.generation()))[0]!.refreshToken).toBe('rt-2');
  }, 15_000);

  it('rejects REVEAL_FOR_FILL if the active profile switches during the final post-reveal domain verification', async () => {
    const local = memoryStorage();
    const session = memoryStorage();
    const client = new BackgroundApiClient(createSettingsStore(local), createSessionStore(session));
    const clipboard = createClipboardManager(memoryStorage(), {
      runtime: { id: RUNTIME_ID, sendMessage: vi.fn(), onMessage: { addListener: vi.fn() }, getURL: (p) => p },
    });
    const router = createMessageRouter(RUNTIME_ID, client, clipboard);
    const popupSender = { id: RUNTIME_ID, url: 'chrome-extension://ext-runtime-1/popup.html' };
    const appTabSender = { id: RUNTIME_ID, url: 'https://app.example.test/login', tab: { id: 7, url: 'https://app.example.test/login' } };

    let listCallCount = 0;
    let resolveFinalList: () => void = () => undefined;
    const finalListStarted = new Promise<void>((resolve) => {
      resolveFinalList = resolve;
    });
    let releaseFinalList: () => void = () => undefined;
    const finalListGate = new Promise<void>((resolve) => {
      releaseFinalList = resolve;
    });

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/login')) {
        return jsonResponse({ user: sampleUser, accessToken: 'at-1', refreshToken: 'rt-1' });
      }
      if (url.includes('/secrets?domain=app.example.test')) {
        listCallCount += 1;
        // Call 1: GET_DOMAIN_CANDIDATES, Call 2: before reveal, Call 3: final post-reveal check
        if (listCallCount === 3) {
          resolveFinalList();
          await finalListGate;
        }
        return jsonResponse([{ id: 's1', projectId: 'p1', title: 'App', domain: 'app.example.test', username: 'alice', version: 1 }]);
      }
      if (url.endsWith('/secrets/s1/reveal')) {
        return jsonResponse({ password: 'sensitive-profile-a-pw' });
      }
      return jsonResponse({ error: 'NOT_FOUND' }, 404);
    }));

    await router({ type: 'SET_API_BASE_URL', url: 'https://server-a.test/api' }, popupSender);
    await router({ type: 'LOGIN', email: 'alice@example.test', password: 'pw' }, popupSender);
    await router({ type: 'SET_API_BASE_URL', url: 'https://server-b.test/api', label: 'Server B' }, popupSender);
    const statusBefore = await client.getStatus();
    const profileA = statusBefore.profiles.find((p) => p.apiBaseUrl === 'https://server-a.test/api')!;
    const profileB = statusBefore.profiles.find((p) => p.apiBaseUrl === 'https://server-b.test/api')!;
    await router({ type: 'SWITCH_PROFILE', profileId: profileA.id }, popupSender);

    const candidatesRes = await router({ type: 'GET_DOMAIN_CANDIDATES' }, appTabSender);
    expect(candidatesRes.ok).toBe(true);
    const handle = (candidatesRes as { ok: true; data: { id: string }[] }).data[0]!.id;

    // Start REVEAL_FOR_FILL, wait until the final post-reveal listSecrets is in flight, then switch profile.
    const fillPromise = router({ type: 'REVEAL_FOR_FILL', secretId: handle }, appTabSender);
    await finalListStarted;
    await router({ type: 'SWITCH_PROFILE', profileId: profileB.id }, popupSender);
    releaseFinalList();

    expect(await fillPromise).toEqual({ ok: false, error: 'PROFILE_CHANGED' });
  });

  it('probes domain candidates without extending idle lock, and stages/clears pending saves with strict opt-out and session-only storage', async () => {
    let clock = 1_700_000_000_000;
    const local = memoryStorage();
    const session = memoryStorage();
    const badges: { text: string; tabId?: number }[] = [];
    const settingsStore = createSettingsStore(local);
    const sessionStore = createSessionStore(session);
    const pendingSaves = createPendingSaveStore(session, {
      action: {
        setBadgeText: (details) => { badges.push(details); },
        setBadgeBackgroundColor: vi.fn(),
      },
      alarms: { create: vi.fn(), clear: vi.fn(), onAlarm: { addListener: vi.fn() } },
      now: () => clock,
      ttlMs: 60_000,
    });
    const lock = createVaultLockManager(settingsStore, sessionStore, {
      alarms: { create: vi.fn(), clear: vi.fn(), onAlarm: { addListener: vi.fn() } },
      onLock: () => pendingSaves.clearAll(),
      now: () => clock,
    });
    const client = new BackgroundApiClient(settingsStore, sessionStore, lock, {
      onSessionCleared: () => pendingSaves.clearAll(),
    });
    const clipboard = createClipboardManager(memoryStorage(), {
      runtime: { id: RUNTIME_ID, sendMessage: vi.fn(), onMessage: { addListener: vi.fn() }, getURL: (p) => p },
    });
    const router = createMessageRouter(RUNTIME_ID, client, clipboard, pendingSaves);
    const popupSender = { id: RUNTIME_ID, url: 'chrome-extension://ext-runtime-1/popup.html' };
    const tab1Sender = { id: RUNTIME_ID, url: 'https://newsite.example.test/signup', tab: { id: 101, url: 'https://newsite.example.test/signup' } };
    const tab2Sender = { id: RUNTIME_ID, url: 'https://newsite.example.test/login', tab: { id: 102, url: 'https://newsite.example.test/login' } };

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/login')) {
        return jsonResponse({ user: sampleUser, accessToken: 'at-1', refreshToken: 'rt-1' });
      }
      if (url.includes('/secrets?domain=newsite.example.test')) {
        return jsonResponse([{ id: 's-existing', projectId: 'p1', title: 'Existing', domain: 'newsite.example.test', username: 'saved@example.test', version: 1 }]);
      }
      if (url.endsWith('/secrets')) {
        return jsonResponse({ id: 's-created', projectId: 'p1', title: 'newsite.example.test', domain: 'newsite.example.test', username: 'fresh@example.test', version: 1 }, 201);
      }
      return jsonResponse({ error: 'NOT_FOUND' }, 404);
    }));

    await router({ type: 'LOGIN', url: 'https://vault.test/api', label: 'Work', email: 'alice@example.test', password: 'pw' }, popupSender);
    await router({ type: 'SET_UNLOCK_MODE', mode: 'idle_lock', idleLockMinutes: 5 }, popupSender);

    // 1. CHECK_DOMAIN_CANDIDATES returns metadata with serverLabel and MUST NOT extend idle lock timer.
    clock += 4 * 60_000;
    const probe = await router({ type: 'CHECK_DOMAIN_CANDIDATES' }, tab1Sender);
    expect(probe).toEqual({ ok: true, data: { hasCandidates: true, count: 1, serverLabel: 'Work' } });
    clock += 2 * 60_000; // 6 minutes total since login -> idle lock must trigger even though probe ran at minute 4!
    await client.handleIdleAlarm(IDLE_LOCK_ALARM_NAME);
    expect((await client.getStatus()).user).toBeNull();

    // Sign back in for save-prompt tests.
    await router({ type: 'LOGIN', url: 'https://vault.test/api', email: 'alice@example.test', password: 'pw' }, popupSender);

    // 2. Duplicate normalized username is skipped; fresh username is staged strictly in session (never local).
    await router({ type: 'STAGE_PENDING_SAVE', username: ' SAVED@example.test ', password: 'pw-dup' }, tab1Sender);
    expect(await router({ type: 'GET_PENDING_SAVE', tabId: 101, origin: 'https://newsite.example.test' }, popupSender))
      .toEqual({ ok: true, data: null });

    await router({ type: 'STAGE_PENDING_SAVE', username: 'fresh@example.test', password: 'brand-new-secret-pw' }, tab1Sender);
    expect(JSON.stringify(local.dump())).not.toContain('brand-new-secret-pw');
    expect(badges.at(-1)).toEqual({ text: '+', tabId: 101 });

    // Content script cannot read or discard pending saves or modify settings; missing/mismatched origin returns null.
    expect(await router({ type: 'GET_PENDING_SAVE', tabId: 101, origin: 'https://newsite.example.test' }, tab1Sender)).toEqual({ ok: false, error: 'FORBIDDEN' });
    expect(await router({ type: 'SET_SAVE_PROMPT_SETTINGS', enabled: false }, tab1Sender)).toEqual({ ok: false, error: 'FORBIDDEN' });
    expect(await router({ type: 'GET_PENDING_SAVE', tabId: 101 }, popupSender)).toEqual({ ok: true, data: null });
    expect(await router({ type: 'GET_PENDING_SAVE', tabId: 101, origin: 'https://other.example.test' }, popupSender)).toEqual({ ok: true, data: null });

    const fetched = await router({ type: 'GET_PENDING_SAVE', tabId: 101, origin: 'https://newsite.example.test' }, popupSender) as {
      ok: true; data: { id: string; domain: string; origin: string; username: string; password: string; expiresAt: number };
    };
    expect(fetched.ok).toBe(true);
    expect(fetched.data).toMatchObject({ domain: 'newsite.example.test', username: 'fresh@example.test', password: 'brand-new-secret-pw' });

    // Saving with pendingSaveId validates draft and clears that exact draft and badge.
    await router({
      type: 'CREATE_SECRET',
      pendingSaveId: fetched.data.id,
      pendingSaveTabId: 101,
      pendingSaveOrigin: fetched.data.origin,
      input: { projectId: 'p1', title: 'New', domain: 'newsite.example.test', username: 'fresh@example.test', payload: { password: 'brand-new-secret-pw' } },
    }, popupSender);
    expect(await router({ type: 'GET_PENDING_SAVE', tabId: 101, origin: 'https://newsite.example.test' }, popupSender)).toEqual({ ok: true, data: null });
    expect(badges.at(-1)).toEqual({ text: '', tabId: 101 });

    // Reusing an expired/consumed pendingSaveId on CREATE_SECRET is rejected with PENDING_SAVE_EXPIRED.
    expect(await router({
      type: 'CREATE_SECRET',
      pendingSaveId: fetched.data.id,
      pendingSaveTabId: 101,
      pendingSaveOrigin: fetched.data.origin,
      input: { projectId: 'p1', title: 'Stale', domain: 'newsite.example.test', username: 'fresh@example.test', payload: { password: 'brand-new-secret-pw' } },
    }, popupSender)).toEqual({ ok: false, error: 'PENDING_SAVE_EXPIRED', status: 409 });

    // 3. "Never for this site" clears drafts across ALL tabs, works even if draft expired, and matches trailing-dot hosts.
    await router({ type: 'STAGE_PENDING_SAVE', username: 'u1', password: 'pw1' }, tab1Sender);
    await router({ type: 'STAGE_PENDING_SAVE', username: 'u2', password: 'pw2' }, tab2Sender);
    await router({ type: 'DISCARD_PENDING_SAVE', pendingSaveId: 'ps_expired', domain: 'newsite.example.test', neverForDomain: true }, popupSender);
    expect(await router({ type: 'GET_PENDING_SAVE', tabId: 101, origin: 'https://newsite.example.test' }, popupSender)).toEqual({ ok: true, data: null });
    expect(await router({ type: 'GET_PENDING_SAVE', tabId: 102, origin: 'https://newsite.example.test' }, popupSender)).toEqual({ ok: true, data: null });
    const trailingDotSender = { id: RUNTIME_ID, url: 'https://newsite.example.test./login', tab: { id: 101, url: 'https://newsite.example.test./login' } };
    await router({ type: 'STAGE_PENDING_SAVE', username: 'u3', password: 'pw3' }, trailingDotSender);
    expect(await router({ type: 'GET_PENDING_SAVE', tabId: 101, origin: 'https://newsite.example.test.' }, popupSender)).toEqual({ ok: true, data: null });

    // Removing domain from neverSaveDomains restores staging; TTL alarm expires it cleanly.
    await router({ type: 'SET_SAVE_PROMPT_SETTINGS', removeNeverDomain: 'newsite.example.test' }, popupSender);
    await router({ type: 'STAGE_PENDING_SAVE', username: 'u4', password: 'pw4' }, tab1Sender);
    clock += 61_000;
    await pendingSaves.handleAlarm(PENDING_SAVE_ALARM_NAME);
    expect(await router({ type: 'GET_PENDING_SAVE', tabId: 101, origin: 'https://newsite.example.test' }, popupSender)).toEqual({ ok: true, data: null });

    // 4. Closing a tab while STAGE_PENDING_SAVE is in flight aborts staging via tabEpoch.
    const origEpoch = pendingSaves.tabEpoch(101);
    await pendingSaves.clearTab(101);
    expect(await pendingSaves.stage(
      { tabId: 101, profileId: DEFAULT_PROFILE_ID, domain: 'newsite.example.test', origin: 'https://newsite.example.test', username: 'late', password: 'pw' },
      { expectedTabEpoch: origEpoch },
    )).toBeNull();

    // 5. Turning savePromptEnabled off immediately wipes drafts and disables staging 100%.
    await router({ type: 'STAGE_PENDING_SAVE', username: 'u5', password: 'pw5' }, tab1Sender);
    await router({ type: 'SET_SAVE_PROMPT_SETTINGS', enabled: false }, popupSender);
    expect(await router({ type: 'GET_PENDING_SAVE', tabId: 101, origin: 'https://newsite.example.test' }, popupSender)).toEqual({ ok: true, data: null });
    await router({ type: 'STAGE_PENDING_SAVE', username: 'u6', password: 'pw6' }, tab1Sender);
    expect(await router({ type: 'GET_PENDING_SAVE', tabId: 101, origin: 'https://newsite.example.test' }, popupSender)).toEqual({ ok: true, data: null });
  });
});
