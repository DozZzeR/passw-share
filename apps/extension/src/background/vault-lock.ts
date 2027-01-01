import type { ChromeApi } from '../shared/chrome.d.ts';
import type { Id, UnlockMode } from '../shared/types.js';
import type { SessionStore, StoredSession } from './session-store.js';
import type { SettingsStore } from './settings-store.js';
import { MASTER_PASSWORD_MIN_LENGTH } from '../shared/types.js';
import { decryptTokenBundle, encryptTokenBundle, encryptWithKey, VAULT_VERSION } from './vault-crypto.js';
import type { PersistedRefreshEntry } from './vault-crypto.js';

export const IDLE_LOCK_ALARM_NAME = 'passwshare_idle_lock';

export interface VaultLockManager {
  generation(): number;
  isLocked(): Promise<boolean>;
  ensureUnlocked(): Promise<boolean>;
  recordActivity(): Promise<void>;
  handleAlarm(alarmName: string): Promise<void>;
  syncEncryptedVault(sessions: Record<Id, StoredSession>): Promise<void>;
  persistRefreshEntries(entries: PersistedRefreshEntry[]): Promise<void>;
  setUnlockMode(
    mode: UnlockMode,
    options: { idleLockMinutes?: number; masterPassword?: string },
    sessions: Record<Id, StoredSession>,
  ): Promise<void>;
  unlockWithMasterPassword(masterPassword: string, expectedLockGen: number): Promise<PersistedRefreshEntry[]>;
  lockNow(): Promise<void>;
  resetEncryptedVault(): Promise<void>;
}

function toBundle(sessions: Record<Id, StoredSession>) {
  const entries: PersistedRefreshEntry[] = Object.values(sessions).map((s) => ({
    profileId: s.profileId,
    apiBaseUrl: s.apiBaseUrl,
    refreshToken: s.refreshToken,
    user: s.user,
  }));
  return { entries };
}

/**
 * Coordinates extension unlock modes (`session`, `idle_lock`, `master_password`),
 * idle alarm enforcement, and the RAM-only AES-256-GCM CryptoKey for persisting encrypted refresh tokens.
 */
export function createVaultLockManager(
  settings: SettingsStore,
  sessions: SessionStore,
  deps: {
    alarms?: ChromeApi['alarms'];
    onLock?: () => Promise<void>;
    now?: () => number;
  } = {},
): VaultLockManager {
  const now = deps.now ?? Date.now;
  let lockGeneration = 0;
  let ramKey: { key: CryptoKey; salt: Uint8Array<ArrayBuffer> } | null = null;

  const scheduleIdleAlarm = async (delayMs: number) => {
    if (!deps.alarms) return;
    await deps.alarms.clear(IDLE_LOCK_ALARM_NAME);
    await deps.alarms.create(IDLE_LOCK_ALARM_NAME, { when: now() + Math.max(1000, delayMs) });
  };

  const lockNow = async (): Promise<void> => {
    lockGeneration += 1;
    ramKey = null;
    await sessions.clearAll();
    await deps.alarms?.clear(IDLE_LOCK_ALARM_NAME);
    await deps.onLock?.();
  };

  const ensureUnlocked = async (): Promise<boolean> => {
    const state = await settings.load();
    if (state.unlockMode === 'master_password' && ramKey === null) {
      const stale = await sessions.getAll();
      if (Object.keys(stale).length > 0) {
        await lockNow();
      }
      return false;
    }
    if (state.unlockMode !== 'idle_lock') return true;
    const all = await sessions.getAll();
    if (Object.keys(all).length === 0) return true;
    const last = await sessions.getLastActivityAt();
    if (last === null) return true;
    const timeoutMs = state.idleLockMinutes * 60_000;
    if (now() - last >= timeoutMs) {
      await lockNow();
      return false;
    }
    return true;
  };

  return {
    generation: () => lockGeneration,

    async isLocked(): Promise<boolean> {
      const unlocked = await ensureUnlocked();
      if (!unlocked) return true;
      const state = await settings.load();
      if (state.unlockMode !== 'master_password' || !state.encryptedVault) return false;
      return ramKey === null;
    },

    ensureUnlocked,

    async recordActivity(): Promise<void> {
      const state = await settings.load();
      if (state.unlockMode !== 'idle_lock') return;
      await sessions.setLastActivityAt(now());
      await scheduleIdleAlarm(state.idleLockMinutes * 60_000);
    },

    async handleAlarm(alarmName: string): Promise<void> {
      if (alarmName !== IDLE_LOCK_ALARM_NAME) return;
      const state = await settings.load();
      if (state.unlockMode !== 'idle_lock') return;
      const all = await sessions.getAll();
      if (Object.keys(all).length === 0) return;
      const last = await sessions.getLastActivityAt();
      const timeoutMs = state.idleLockMinutes * 60_000;
      if (last === null || now() - last >= timeoutMs) {
        await lockNow();
        return;
      }
      // Fresh activity occurred since alarm was scheduled; reschedule for remaining window.
      await scheduleIdleAlarm(timeoutMs - (now() - last));
    },

    async syncEncryptedVault(currentSessions: Record<Id, StoredSession>): Promise<void> {
      const state = await settings.load();
      if (state.unlockMode !== 'master_password' || !ramKey) return;
      const bundle = toBundle(currentSessions);
      const vault = await encryptWithKey(ramKey.key, ramKey.salt, bundle);
      await settings.setEncryptedVault(vault);
    },

    async persistRefreshEntries(entries: PersistedRefreshEntry[]): Promise<void> {
      const state = await settings.load();
      if (state.unlockMode !== 'master_password' || !ramKey) return;
      const vault = await encryptWithKey(ramKey.key, ramKey.salt, { entries });
      await settings.setEncryptedVault(vault);
    },

    async setUnlockMode(mode, options, currentSessions): Promise<void> {
      if (mode === 'master_password') {
        const masterPassword = options.masterPassword ?? '';
        if (masterPassword.length < MASTER_PASSWORD_MIN_LENGTH) throw new Error('WEAK_MASTER_PASSWORD');
        const { vault, key, salt } = await encryptTokenBundle(masterPassword, toBundle(currentSessions));
        ramKey = { key, salt };
        await deps.alarms?.clear(IDLE_LOCK_ALARM_NAME);
        await settings.setUnlockSettings({ unlockMode: 'master_password', encryptedVault: vault });
        return;
      }

      ramKey = null;
      await settings.setUnlockSettings({
        unlockMode: mode,
        ...(options.idleLockMinutes !== undefined ? { idleLockMinutes: options.idleLockMinutes } : {}),
        encryptedVault: null,
      });

      if (mode === 'idle_lock') {
        const updated = await settings.load();
        await sessions.setLastActivityAt(now());
        await scheduleIdleAlarm(updated.idleLockMinutes * 60_000);
      } else {
        await deps.alarms?.clear(IDLE_LOCK_ALARM_NAME);
      }
    },

    async unlockWithMasterPassword(masterPassword: string, expectedLockGen: number): Promise<PersistedRefreshEntry[]> {
      const state = await settings.load();
      if (!state.encryptedVault) throw new Error('NO_ENCRYPTED_VAULT');
      const opened = await decryptTokenBundle(masterPassword, state.encryptedVault);
      const upgraded = state.encryptedVault.v === VAULT_VERSION
        ? null
        : await encryptTokenBundle(masterPassword, opened.bundle);
      if (lockGeneration !== expectedLockGen) throw new Error('LOCKED');
      if (upgraded) {
        await settings.setEncryptedVault(upgraded.vault);
        if (lockGeneration !== expectedLockGen) throw new Error('LOCKED');
      }
      const { key, salt } = upgraded ?? opened;
      ramKey = { key, salt };
      return opened.bundle.entries;
    },

    lockNow,

    async resetEncryptedVault(): Promise<void> {
      await lockNow();
      await settings.setUnlockSettings({ unlockMode: 'session', encryptedVault: null });
    },
  };
}
