// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { BackgroundApiClient } from '../src/background/api-client.js';
import { CLIPBOARD_ALARM_NAME, createClipboardManager } from '../src/background/clipboard-manager.js';
import { createMessageRouter } from '../src/background/router.js';
import { createSessionStore } from '../src/background/session-store.js';
import { createSettingsStore, DEFAULT_PROFILE_ID } from '../src/background/settings-store.js';
import { createVaultLockManager, IDLE_LOCK_ALARM_NAME } from '../src/background/vault-lock.js';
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

    await expect(client.listProjects()).rejects.toMatchObject({ code: 'AUTHENTICATION_FAILED' });
    expect(JSON.stringify(session.dump())).toContain('rt-1');

    refreshStatus = 401;
    await expect(client.listProjects()).rejects.toMatchObject({ code: 'AUTHENTICATION_FAILED' });
    expect(JSON.stringify(session.dump())).not.toContain('rt-1');
  });

  it('blocks popup-only actions from content script tabs and enforces sender.url domain binding with TOCTOU re-check', async () => {
    const local = memoryStorage();
    const session = memoryStorage();
    const client = new BackgroundApiClient(createSettingsStore(local), createSessionStore(session));
    const clipboard = createClipboardManager({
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

    const manager = createClipboardManager({
      alarms: { clear: clearAlarm, create: createAlarm, onAlarm: { addListener: vi.fn() } },
      offscreen: { hasDocument: async () => false, createDocument: createDoc, closeDocument: closeDoc },
      runtime: {
        id: RUNTIME_ID,
        sendMessage: async <TRes,>(message: unknown) => {
          sendMsg(message);
          return { ok: true } as TRes;
        },
        onMessage: { addListener: vi.fn() },
        getURL: (p) => `chrome-extension://id/${p}`,
      },
    });

    await manager.schedule('pw-1', 45_000);
    await manager.schedule('pw-2', 45_000);
    expect(clearAlarm).toHaveBeenCalledTimes(2);
    expect(createAlarm).toHaveBeenCalledTimes(2);

    await manager.handleAlarm(CLIPBOARD_ALARM_NAME);
    expect(createDoc).toHaveBeenCalledTimes(1);
    expect(sendMsg).toHaveBeenCalledWith({ type: 'OFFSCREEN_CLEAR_CLIPBOARD', expectedValue: 'pw-2' });
    expect(closeDoc).toHaveBeenCalledTimes(1);

    // Flushing immediately (e.g. on LOGOUT) clears clipboard instead of leaving secret behind.
    await manager.schedule('pw-3', 45_000);
    await manager.flushNow();
    expect(sendMsg).toHaveBeenLastCalledWith({ type: 'OFFSCREEN_CLEAR_CLIPBOARD', expectedValue: 'pw-3' });
  });

  it('parses connect strings safely, preserves prior session on failed exchange, and blocks content-script CONNECT_WITH_CODE', async () => {
    expect(parseConnectString('passwshare://connect?api=https%3A%2F%2Fvault.example.test%2Fapi&code=0123456789abcdef')).toEqual({
      apiBaseUrl: 'https://vault.example.test/api',
      code: '0123456789abcdef',
    });
    expect(parseConnectString('passwshare://connect?api=http%3A%2F%2Flocalhost%3A8080%2Fapi&code=0123456789abcdef')).toEqual({
      apiBaseUrl: 'http://localhost:8080/api',
      code: '0123456789abcdef',
    });
    expect(() => parseConnectString('passwshare://connect?api=http%3A%2F%2Fevil.test%2Fapi&code=0123456789abcdef')).toThrow('HTTPS_REQUIRED');
    expect(() => parseConnectString('passwshare://connect?api=https%3A%2F%2Fvault.test%2Fapi&code=short')).toThrow('INVALID_CONNECT_STRING');

    const local = memoryStorage();
    const session = memoryStorage();
    const client = new BackgroundApiClient(createSettingsStore(local), createSessionStore(session));
    const clipboard = createClipboardManager({
      runtime: { id: RUNTIME_ID, sendMessage: vi.fn(), onMessage: { addListener: vi.fn() }, getURL: (p) => p },
    });
    const router = createMessageRouter(RUNTIME_ID, client, clipboard);

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/auth/login')) {
        return jsonResponse({ user: sampleUser, accessToken: 'old-at', refreshToken: 'old-rt' });
      }
      if (url === 'https://vault-b.example.test/api/auth/connect-codes/exchange') {
        const body = JSON.parse(String(init?.body)) as { code: string };
        if (body.code === 'expired-code-123456') return jsonResponse({ error: 'AUTHENTICATION_FAILED' }, 401);
        if (body.code === 'malformed-200-12345') return jsonResponse({}, 200);
        return jsonResponse({ user: sampleUser, accessToken: 'new-at', refreshToken: 'new-rt' });
      }
      return jsonResponse({ error: 'NOT_FOUND' }, 404);
    }));

    const popupSender = { id: RUNTIME_ID, url: 'chrome-extension://ext-runtime-1/popup.html' };
    const tabSender = { id: RUNTIME_ID, url: 'https://evil.test/', tab: { id: 9, url: 'https://evil.test/' } };

    await router({ type: 'SET_API_BASE_URL', url: 'https://vault-a.example.test/api' }, popupSender);
    await router({ type: 'LOGIN', email: 'alice@example.test', password: 'pw' }, popupSender);

    // Content script cannot call CONNECT_WITH_CODE.
    expect(await router({
      type: 'CONNECT_WITH_CODE', url: 'https://vault-b.example.test/api', code: 'valid-code-12345678',
    }, tabSender)).toEqual({ ok: false, error: 'FORBIDDEN' });

    // Failed connect-code exchange (401 or malformed 200 {}) must preserve the previous valid session on vault-a.
    const failed = await router({
      type: 'CONNECT_WITH_CODE', url: 'https://vault-b.example.test/api', code: 'expired-code-123456',
    }, popupSender);
    expect(failed).toEqual({ ok: false, error: 'AUTHENTICATION_FAILED', status: 401 });
    expect(await client.getStatus()).toMatchObject({ apiBaseUrl: 'https://vault-a.example.test/api', user: sampleUser });

    const malformed = await router({
      type: 'CONNECT_WITH_CODE', url: 'https://vault-b.example.test/api', code: 'malformed-200-12345',
    }, popupSender);
    expect(malformed).toEqual({ ok: false, error: 'INTERNAL_ERROR', status: 200 });
    expect(await client.getStatus()).toMatchObject({ apiBaseUrl: 'https://vault-a.example.test/api', user: sampleUser });

    // Successful exchange adds vault-b as a second profile while preserving vault-a's session.
    const ok = await router({
      type: 'CONNECT_WITH_CODE', url: 'https://vault-b.example.test/api', code: 'valid-code-12345678',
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
    const clipboard = createClipboardManager({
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
        url === 'http://localhost:8080/auth/connect-codes/exchange' ||
        url === 'https://vault.example.test/passwshare/auth/login' ||
        url === 'https://vault.example.test/passwshare/auth/connect-codes/exchange'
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

    // Missing /api prefix (root or nested subpath) returns API_PATH_HINT for both login and connectWithCode.
    expect(await router({
      type: 'LOGIN', url: 'http://localhost:8080', email: 'a@b.test', password: 'pw',
    }, popupSender)).toEqual({ ok: false, error: 'API_PATH_HINT', status: 200 });
    expect(await router({
      type: 'CONNECT_WITH_CODE', url: 'http://localhost:8080', code: '0123456789abcdef',
    }, popupSender)).toEqual({ ok: false, error: 'API_PATH_HINT', status: 200 });
    expect(await router({
      type: 'LOGIN', url: 'https://vault.example.test/passwshare', email: 'a@b.test', password: 'pw',
    }, popupSender)).toEqual({ ok: false, error: 'API_PATH_HINT', status: 200 });
    expect(await router({
      type: 'CONNECT_WITH_CODE', url: 'https://vault.example.test/passwshare', code: '0123456789abcdef',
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

    // Migration preserves active session seamlessly.
    const migrated = await client.getStatus();
    expect(migrated).toMatchObject({ apiBaseUrl: 'https://legacy.test/api', user: sampleUser, activeProfileId: DEFAULT_PROFILE_ID });

    // 1. Idle lock: fresh activity prevents lock; expired deadline locks via serialized handleIdleAlarm.
    await client.setUnlockMode('idle_lock', { idleLockMinutes: 5 });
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

    // Idle SW restart (new lock manager, same RAM-only session storage) keeps the vault unlocked…
    const restartedLock = createVaultLockManager(settingsStore, sessionStore, { now: () => clock });
    const restartedClient = new BackgroundApiClient(settingsStore, sessionStore, restartedLock);
    expect((await restartedClient.getStatus()).locked).toBe(false);
    expect(JSON.stringify(local.dump())).not.toContain('passwshare_vault_key');

    // …while a browser restart (session storage wiped) or an explicit lock asks for the master password again.
    await session.remove(['passwshare_vault_key']);
    const coldLock = createVaultLockManager(settingsStore, sessionStore, { now: () => clock });
    const coldClient = new BackgroundApiClient(settingsStore, sessionStore, coldLock);
    expect((await coldClient.getStatus()).locked).toBe(true);
    await expect(coldClient.listProjects()).rejects.toMatchObject({ code: 'LOCKED' });
    await restartedClient.lockNow();
    expect(await session.get('passwshare_vault_key')).toEqual({});
  }, 15_000);

  it('rejects REVEAL_FOR_FILL if the active profile switches during the final post-reveal domain verification', async () => {
    const local = memoryStorage();
    const session = memoryStorage();
    const client = new BackgroundApiClient(createSettingsStore(local), createSessionStore(session));
    const clipboard = createClipboardManager({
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
});
