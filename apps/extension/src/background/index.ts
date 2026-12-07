import { BackgroundApiClient } from './api-client.js';
import { createClipboardManager } from './clipboard-manager.js';
import { createPendingSaveStore } from './pending-save-store.js';
import { createMessageRouter } from './router.js';
import { createSessionStore } from './session-store.js';
import { createSettingsStore } from './settings-store.js';
import { createVaultLockManager } from './vault-lock.js';

if (typeof chrome !== 'undefined') {
  const settings = createSettingsStore(chrome.storage.local);
  const sessions = createSessionStore(chrome.storage.session);
  const clipboard = createClipboardManager(chrome.storage.session, chrome);
  const pendingSaves = createPendingSaveStore(chrome.storage.session, {
    action: chrome.action,
    alarms: chrome.alarms,
  });
  const lock = createVaultLockManager(settings, sessions, {
    alarms: chrome.alarms,
    onLock: async () => {
      await Promise.all([clipboard.flushNow(), pendingSaves.clearAll()]);
    },
  });
  const client = new BackgroundApiClient(settings, sessions, lock, {
    onSessionCleared: () => pendingSaves.clearAll(),
  });
  const router = createMessageRouter(chrome.runtime.id, client, clipboard, pendingSaves);

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    void router(message, sender).then(sendResponse);
    return true;
  });

  chrome.alarms?.onAlarm.addListener((alarm) => {
    void clipboard.handleAlarm(alarm.name);
    void client.handleIdleAlarm(alarm.name);
    void pendingSaves.handleAlarm(alarm.name);
  });

  chrome.tabs?.onRemoved?.addListener((tabId) => {
    void pendingSaves.clearTab(tabId);
  });
}
