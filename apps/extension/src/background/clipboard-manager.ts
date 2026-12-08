import type { ChromeApi, ChromeStorageArea } from '../shared/chrome.d.ts';
import { clipboardDigest, generateClipboardSalt } from '../shared/clipboard-digest.js';
import { CLIPBOARD_CLEAR_MS } from '../shared/types.js';

export const CLIPBOARD_ALARM_NAME = 'passwshare_clipboard_clear';
const storageKey = 'passwshare_clipboard_job';
const retryDelayMs = 30_000;
const maxAttempts = 3;

interface PendingClear {
  salt: string;
  digest: string;
  dueAt: number;
  attempts: number;
}

export interface ClipboardManager {
  schedule(expectedValue: string, delayMs?: number): Promise<void>;
  handleAlarm(name: string): Promise<void>;
  flushNow(): Promise<void>;
  cancel(): Promise<void>;
}

export function createClipboardManager(
  session: ChromeStorageArea,
  api: Pick<ChromeApi, 'alarms' | 'offscreen' | 'runtime'>,
): ClipboardManager {
  let work = Promise.resolve();
  const serialize = (operation: () => Promise<void>) => {
    const next = work.then(operation);
    work = next.catch(() => undefined);
    return next;
  };

  const clearMatching = async (digest: string, salt: string): Promise<boolean> => {
    if (!api.offscreen) return false;
    try {
      if (!await api.offscreen.hasDocument?.()) {
        await api.offscreen.createDocument({
          url: api.runtime.getURL('offscreen.html'), reasons: ['CLIPBOARD'],
          justification: 'Clear copied password only if the clipboard still matches.',
        });
      }
      const result = await api.runtime.sendMessage<{ ok: boolean }>({ type: 'OFFSCREEN_CLEAR_CLIPBOARD', digest, salt });
      return result?.ok === true;
    } catch {
      return false;
    } finally {
      await api.offscreen.closeDocument().catch(() => undefined);
    }
  };

  const save = async (pending: PendingClear) => {
    if (!api.alarms) throw new Error('CLIPBOARD_CLEAR_UNAVAILABLE');
    await session.set({ [storageKey]: pending });
    await api.alarms.create(CLIPBOARD_ALARM_NAME, { when: pending.dueAt });
  };
  const cancel = async () => {
    await session.remove(storageKey);
    await api.alarms?.clear(CLIPBOARD_ALARM_NAME);
  };
  const attempt = async (immediate: boolean) => {
    const job = (await session.get(storageKey))[storageKey] as PendingClear | undefined;
    if (!job) return;
    if (!immediate && Date.now() < job.dueAt) {
      await api.alarms?.create(CLIPBOARD_ALARM_NAME, { when: job.dueAt });
      return;
    }
    if (await clearMatching(job.digest, job.salt) || job.attempts + 1 >= maxAttempts) {
      await cancel();
    } else {
      await save({ ...job, attempts: job.attempts + 1, dueAt: Date.now() + retryDelayMs });
    }
  };

  return {
    schedule: (value, delay = CLIPBOARD_CLEAR_MS) => serialize(async () => {
      const salt = generateClipboardSalt();
      await save({ salt, digest: await clipboardDigest(value, salt), dueAt: Date.now() + delay, attempts: 0 });
    }),
    handleAlarm: (name) => name === CLIPBOARD_ALARM_NAME ? serialize(() => attempt(false)) : Promise.resolve(),
    flushNow: () => serialize(() => attempt(true)),
    cancel: () => serialize(cancel),
  };
}
