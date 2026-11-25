import type { ChromeApi } from '../shared/chrome.d.ts';
import { CLIPBOARD_CLEAR_MS } from '../shared/types.js';

export const CLIPBOARD_ALARM_NAME = 'passwshare_clipboard_clear';
const SW_KEEPALIVE_INTERVAL_MS = 20_000;

export interface ClipboardManager {
  schedule(expectedValue: string, delayMs?: number): Promise<void>;
  handleAlarm(alarmName: string): Promise<void>;
  flushNow(): Promise<void>;
  cancel(): Promise<void>;
}

/**
 * Manages background clipboard auto-clearing so the 45 s timer survives closing the Popup.
 * Holds only the single latest copied value in background RAM (never written to storage),
 * keeps the MV3 service worker alive while a clear is pending (Chrome idles SWs after ~30 s),
 * and cancels any previous pending clear whenever a new Copy occurs.
 */
export function createClipboardManager(api: Pick<ChromeApi, 'alarms' | 'offscreen' | 'runtime'>): ClipboardManager {
  let pendingValue: string | null = null;
  let ticket = 0;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let keepAliveTimer: ReturnType<typeof setInterval> | null = null;

  const stopTimers = () => {
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (keepAliveTimer !== null) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
  };

  const clearViaOffscreen = async (expectedValue: string) => {
    if (!api.offscreen) return;
    try {
      const exists = await api.offscreen.hasDocument?.();
      if (!exists) {
        await api.offscreen.createDocument({
          url: api.runtime.getURL('offscreen.html'),
          reasons: ['CLIPBOARD'],
          justification: 'Clear copied secret from clipboard after timeout if still unchanged.',
        });
      }
      await api.runtime.sendMessage({ type: 'OFFSCREEN_CLEAR_CLIPBOARD', expectedValue });
    } catch {
      // Best-effort cleanup if offscreen document cannot be created in current environment.
    } finally {
      await api.offscreen.closeDocument().catch(() => undefined);
    }
  };

  const execute = async (mine: number) => {
    if (mine !== ticket || pendingValue === null) return;
    const target = pendingValue;
    pendingValue = null;
    stopTimers();
    await clearViaOffscreen(target);
  };

  return {
    async schedule(expectedValue: string, delayMs = CLIPBOARD_CLEAR_MS): Promise<void> {
      const mine = ++ticket;
      pendingValue = expectedValue;
      stopTimers();
      await api.alarms?.clear(CLIPBOARD_ALARM_NAME);
      if (api.alarms) {
        await api.alarms.create(CLIPBOARD_ALARM_NAME, { when: Date.now() + delayMs });
        // Keep the MV3 service worker awake across the 45 s window so RAM-only pendingValue survives.
        keepAliveTimer = setInterval(() => {
          if (pendingValue === null) {
            stopTimers();
            return;
          }
          void api.alarms?.get?.(CLIPBOARD_ALARM_NAME)?.catch(() => undefined);
        }, SW_KEEPALIVE_INTERVAL_MS);
      } else {
        fallbackTimer = setTimeout(() => void execute(mine), delayMs);
      }
    },

    async handleAlarm(alarmName: string): Promise<void> {
      if (alarmName !== CLIPBOARD_ALARM_NAME) return;
      await execute(ticket);
    },

    async flushNow(): Promise<void> {
      const mine = ++ticket;
      const target = pendingValue;
      pendingValue = null;
      stopTimers();
      await api.alarms?.clear(CLIPBOARD_ALARM_NAME);
      if (target !== null && mine === ticket) {
        await clearViaOffscreen(target);
      }
    },

    async cancel(): Promise<void> {
      ticket += 1;
      pendingValue = null;
      stopTimers();
      await api.alarms?.clear(CLIPBOARD_ALARM_NAME);
    },
  };
}
