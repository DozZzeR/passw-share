import { BackgroundApiClient } from './api-client.js';
import { createClipboardManager } from './clipboard-manager.js';
import { createMessageRouter } from './router.js';
import { createSessionStore } from './session-store.js';
import { createSettingsStore } from './settings-store.js';
import { createVaultLockManager } from './vault-lock.js';

if (typeof chrome !== 'undefined') {
  const settings = createSettingsStore(chrome.storage.local);
  const sessions = createSessionStore(chrome.storage.session);
  const clipboard = createClipboardManager(chrome);
  const lock = createVaultLockManager(settings, sessions, {
    alarms: chrome.alarms,
    onLock: () => clipboard.flushNow(),
  });
  const client = new BackgroundApiClient(settings, sessions, lock);
  const router = createMessageRouter(chrome.runtime.id, client, clipboard);

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    void router(message, sender).then(sendResponse);
    return true;
  });

  chrome.alarms?.onAlarm.addListener((alarm) => {
    void clipboard.handleAlarm(alarm.name);
    void client.handleIdleAlarm(alarm.name);
  });
}
