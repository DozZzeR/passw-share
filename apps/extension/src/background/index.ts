import { BackgroundApiClient } from './api-client.js';
import { createClipboardManager } from './clipboard-manager.js';
import { createPendingSaveStore } from './pending-save-store.js';
import { createMessageRouter } from './router.js';
import { createSessionStore } from './session-store.js';
import { createSettingsStore } from './settings-store.js';
import { createVaultLockManager } from './vault-lock.js';
import { clearManualDrafts } from '../shared/manual-draft.js';

if (typeof chrome !== 'undefined') {
  // Handle an action already dispatched while Chrome was waking the worker.
  chrome.action?.onClicked?.addListener((tab) => {
    void chrome.sidePanel?.open({ windowId: tab.windowId }).catch(() => undefined);
  });
  void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true });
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
      await Promise.all([clipboard.flushNow(), pendingSaves.clearAll(), clearManualDrafts(chrome.storage.session)]);
    },
  });
  const client = new BackgroundApiClient(settings, sessions, lock, {
    onSessionCleared: async () => {
      await Promise.all([pendingSaves.clearAll(), clearManualDrafts(chrome.storage.session)]);
    },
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
