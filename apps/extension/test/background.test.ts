// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { BackgroundApiClient } from '../src/background/api-client.js';
import { CLIPBOARD_ALARM_NAME, createClipboardManager } from '../src/background/clipboard-manager.js';
import { createMessageRouter } from '../src/background/router.js';
import { createSessionStore } from '../src/background/session-store.js';
import { createSettingsStore } from '../src/background/settings-store.js';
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

    // Switching API URL must wipe previous tokens so they are never sent to vault-b.
    await client.setApiBaseUrl('https://vault-b.example.test/api');
    expect(await client.getStatus()).toEqual({ apiBaseUrl: 'https://vault-b.example.test/api', user: null });
    expect(session.dump()).toEqual({});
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

    // Content script candidates contain ONLY { id, title, username } — no password, notes, or URL
    const cands = await router({ type: 'GET_DOMAIN_CANDIDATES' }, appTabSender);
    expect(cands).toEqual({ ok: true, data: [{ id: 's1', title: 'App Login', username: 'alice' }] });

    // Cross-domain reveal attempt from evil tab is rejected
    expect(await router({ type: 'REVEAL_FOR_FILL', secretId: 's1' }, evilTabSender)).toEqual({ ok: false, error: 'DOMAIN_MISMATCH' });

    // Matching domain reveal succeeds
    expect(await router({ type: 'REVEAL_FOR_FILL', secretId: 's1' }, appTabSender)).toEqual({
      ok: true, data: { username: 'alice', password: 'top-secret-password' },
    });

    // TOCTOU: if secret domain changed mid-flight, REVEAL_FOR_FILL discards password
    secretListCalls = 0;
    domainMovedMidFlight = true;
    expect(await router({ type: 'REVEAL_FOR_FILL', secretId: 's1' }, appTabSender)).toEqual({
      ok: false, error: 'DOMAIN_MISMATCH',
    });

    // ABA TOCTOU: if secret version bumped mid-flight (even with same domain), REVEAL_FOR_FILL rejects
    secretListCalls = 0;
    domainMovedMidFlight = false;
    versionBumpedMidFlight = true;
    expect(await router({ type: 'REVEAL_FOR_FILL', secretId: 's1' }, appTabSender)).toEqual({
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
    expect(await client.getStatus()).toEqual({ apiBaseUrl: 'https://vault-a.example.test/api', user: sampleUser });

    const malformed = await router({
      type: 'CONNECT_WITH_CODE', url: 'https://vault-b.example.test/api', code: 'malformed-200-12345',
    }, popupSender);
    expect(malformed).toEqual({ ok: false, error: 'INTERNAL_ERROR', status: 200 });
    expect(await client.getStatus()).toEqual({ apiBaseUrl: 'https://vault-a.example.test/api', user: sampleUser });

    // Successful exchange atomically switches server URL and stores new tokens in session storage.
    const ok = await router({
      type: 'CONNECT_WITH_CODE', url: 'https://vault-b.example.test/api', code: 'valid-code-12345678',
    }, popupSender);
    expect(ok).toEqual({ ok: true, data: { apiBaseUrl: 'https://vault-b.example.test/api', user: sampleUser } });
    expect(await client.getStatus()).toEqual({ apiBaseUrl: 'https://vault-b.example.test/api', user: sampleUser });
  });
});
