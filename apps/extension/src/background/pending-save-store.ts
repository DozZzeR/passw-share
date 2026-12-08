import type { ChromeApi, ChromeStorageArea } from '../shared/chrome.d.ts';
import { PENDING_SAVE_TTL_MS } from '../shared/types.js';
import type { Id, PendingSaveSummary } from '../shared/types.js';
import { canonicalizeDomain } from '../shared/url.js';

export const PENDING_SAVE_ALARM_NAME = 'passwshare_pending_save_expire';
const STORAGE_KEY = 'passwshare_pending_saves_v1';
const MAX_DRAFTS = 10;
const BADGE_COLOR = '#16a34a';

export interface StoredPendingSave extends PendingSaveSummary {
  tabId: number;
  profileId: Id;
}

export interface PendingSaveStore {
  epoch(): number;
  tabEpoch(tabId: number): number;
  stage(
    draft: Omit<StoredPendingSave, 'id' | 'expiresAt'>,
    options?: { expectedEpoch?: number; expectedTabEpoch?: number },
  ): Promise<StoredPendingSave | null>;
  getForTab(tabId: number, profileId: Id, origin: string): Promise<PendingSaveSummary | null>;
  hasActiveDraft(id: Id, profileId: Id, tabId?: number, origin?: string): Promise<boolean>;
  clearById(id: Id): Promise<StoredPendingSave | null>;
  clearTab(tabId: number): Promise<StoredPendingSave | null>;
  clearDomain(domain: string): Promise<void>;
  clearAll(): Promise<void>;
  handleAlarm(alarmName: string): Promise<void>;
}

function makeDraftId(): Id {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return `ps_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function isStoredDraft(raw: unknown): raw is StoredPendingSave {
  if (typeof raw !== 'object' || raw === null) return false;
  const item = raw as Record<string, unknown>;
  return (
    typeof item.id === 'string' &&
    typeof item.tabId === 'number' &&
    typeof item.profileId === 'string' &&
    typeof item.domain === 'string' &&
    typeof item.origin === 'string' &&
    typeof item.username === 'string' &&
    typeof item.password === 'string' &&
    typeof item.expiresAt === 'number'
  );
}

/**
 * Ephemeral per-tab pending-save drafts stored strictly in `chrome.storage.session` (never `local`).
 * Manages the quiet "+" toolbar badge, enforces TTL expiration, and bumps global/per-tab epochs
 * synchronously on clear so delayed background checks can never resurrect drafts or deadlock lock paths.
 */
export function createPendingSaveStore(
  session: ChromeStorageArea,
  deps: {
    action?: ChromeApi['action'];
    alarms?: ChromeApi['alarms'];
    now?: () => number;
    ttlMs?: number;
  } = {},
): PendingSaveStore {
  const now = deps.now ?? Date.now;
  const ttlMs = deps.ttlMs ?? PENDING_SAVE_TTL_MS;
  let clearEpoch = 0;
  const tabEpochs = new Map<number, number>();
  let chain: Promise<void> = Promise.resolve();

  const currentTabEpoch = (tabId: number): number => tabEpochs.get(tabId) ?? 0;
  const bumpTabEpoch = (tabId: number): void => {
    tabEpochs.set(tabId, currentTabEpoch(tabId) + 1);
  };

  const serialize = <T,>(task: () => Promise<T>): Promise<T> => {
    const next = chain.then(task, task);
    chain = next.then(() => undefined, () => undefined);
    return next;
  };

  const setBadge = async (tabId: number, active: boolean): Promise<void> => {
    if (!deps.action) return;
    try {
      await deps.action.setBadgeText({ text: active ? '+' : '', tabId });
      if (active) await deps.action.setBadgeBackgroundColor?.({ color: BADGE_COLOR, tabId });
    } catch {
      // Tab may already be closed; ignore best-effort badge errors.
    }
  };

  const loadRaw = async (): Promise<StoredPendingSave[]> => {
    const data = await session.get(STORAGE_KEY);
    const list = data[STORAGE_KEY];
    return Array.isArray(list) ? list.filter(isStoredDraft) : [];
  };

  const scheduleNextAlarm = async (drafts: readonly StoredPendingSave[]): Promise<void> => {
    if (!deps.alarms) return;
    if (drafts.length === 0) {
      await deps.alarms.clear(PENDING_SAVE_ALARM_NAME);
      return;
    }
    const earliest = Math.min(...drafts.map((d) => d.expiresAt));
    await deps.alarms.create(PENDING_SAVE_ALARM_NAME, { when: Math.max(now() + 500, earliest) });
  };

  const saveAndSync = async (drafts: StoredPendingSave[]): Promise<void> => {
    if (drafts.length === 0) await session.remove(STORAGE_KEY);
    else await session.set({ [STORAGE_KEY]: drafts });
    await scheduleNextAlarm(drafts);
  };

  const pruneLocked = async (): Promise<StoredPendingSave[]> => {
    const current = await loadRaw();
    const cutoff = now();
    const active: StoredPendingSave[] = [];
    const expiredTabIds = new Set<number>();
    for (const draft of current) {
      if (draft.expiresAt > cutoff) active.push(draft);
      else expiredTabIds.add(draft.tabId);
    }
    if (active.length !== current.length) {
      await saveAndSync(active);
      for (const tabId of expiredTabIds) {
        if (!active.some((d) => d.tabId === tabId)) await setBadge(tabId, false);
      }
    }
    return active;
  };

  return {
    epoch: () => clearEpoch,
    tabEpoch: currentTabEpoch,

    stage: (draft, options = {}) => serialize(async () => {
      if (options.expectedEpoch !== undefined && options.expectedEpoch !== clearEpoch) return null;
      if (options.expectedTabEpoch !== undefined && options.expectedTabEpoch !== currentTabEpoch(draft.tabId)) return null;
      const domain = canonicalizeDomain(draft.domain);
      if (!domain) return null;
      const active = (await pruneLocked()).filter((item) => item.tabId !== draft.tabId);
      const created: StoredPendingSave = {
        ...draft,
        domain,
        id: makeDraftId(),
        expiresAt: now() + ttlMs,
      };
      active.push(created);
      while (active.length > MAX_DRAFTS) {
        const dropped = active.shift();
        if (dropped) await setBadge(dropped.tabId, false);
      }
      await saveAndSync(active);
      await setBadge(created.tabId, true);
      return created;
    }),

    getForTab: (tabId, profileId, origin) => serialize(async () => {
      const active = await pruneLocked();
      const match = active.find((item) => item.tabId === tabId);
      if (!match || match.profileId !== profileId || match.origin !== origin) {
        return null;
      }
      const { id, domain, origin: draftOrigin, username, password, expiresAt } = match;
      return { id, domain, origin: draftOrigin, username, password, expiresAt };
    }),

    hasActiveDraft: (id, profileId, tabId, origin) => serialize(async () => {
      const active = await pruneLocked();
      const match = active.find((item) => item.id === id);
      if (!match || match.profileId !== profileId) return false;
      if (tabId !== undefined && match.tabId !== tabId) return false;
      if (origin !== undefined && match.origin !== origin) return false;
      return true;
    }),

    clearById: (id) => serialize(async () => {
      const active = await pruneLocked();
      const target = active.find((item) => item.id === id) ?? null;
      if (!target) return null;
      const remaining = active.filter((item) => item.id !== id);
      await saveAndSync(remaining);
      if (!remaining.some((item) => item.tabId === target.tabId)) {
        await setBadge(target.tabId, false);
      }
      return target;
    }),

    clearTab: (tabId) => {
      bumpTabEpoch(tabId);
      return serialize(async () => {
        const active = await pruneLocked();
        const target = active.find((item) => item.tabId === tabId) ?? null;
        const remaining = active.filter((item) => item.tabId !== tabId);
        if (remaining.length !== active.length) await saveAndSync(remaining);
        await setBadge(tabId, false);
        return target;
      });
    },

    clearDomain: (rawDomain) => {
      clearEpoch += 1;
      const normalized = canonicalizeDomain(rawDomain);
      return serialize(async () => {
        if (!normalized) return;
        const active = await pruneLocked();
        const removedTabs = new Set<number>();
        const remaining = active.filter((item) => {
          if (item.domain === normalized) {
            removedTabs.add(item.tabId);
            return false;
          }
          return true;
        });
        if (remaining.length !== active.length) await saveAndSync(remaining);
        for (const tabId of removedTabs) {
          if (!remaining.some((item) => item.tabId === tabId)) await setBadge(tabId, false);
        }
      });
    },

    clearAll: () => {
      clearEpoch += 1;
      return serialize(async () => {
        const current = await loadRaw();
        await session.remove(STORAGE_KEY);
        await deps.alarms?.clear(PENDING_SAVE_ALARM_NAME);
        const tabs = new Set(current.map((item) => item.tabId));
        for (const tabId of tabs) await setBadge(tabId, false);
      });
    },

    handleAlarm: (alarmName) =>
      alarmName === PENDING_SAVE_ALARM_NAME ? serialize(async () => { await pruneLocked(); }) : Promise.resolve(),
  };
}
