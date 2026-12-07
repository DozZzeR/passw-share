import { useCallback, useEffect, useRef } from 'react';

export const CLIPBOARD_CLEAR_MS = 45_000;

/**
 * Best-effort overwrite with ''. The clipboard is read (to skip the clear when the user has copied
 * something else since) only where reading is already allowed: calling `readText()` while the
 * permission is still "prompt" would pop a browser permission dialog in the middle of the user's work.
 */
async function canReadClipboard(): Promise<boolean> {
  try {
    const status = await globalThis.navigator?.permissions?.query({ name: 'clipboard-read' as PermissionName });
    return status?.state === 'granted';
  } catch {
    return false;
  }
}

async function clearClipboard(copied: string): Promise<void> {
  const clipboard = globalThis.navigator?.clipboard;
  if (!clipboard) return;
  if (await canReadClipboard()) {
    try {
      if ((await clipboard.readText()) !== copied) return;
    } catch {
      // Read failed after all: overwrite anyway.
    }
  }
  try {
    await clipboard.writeText('');
  } catch {
    // Nothing more can be done without focus or permission.
  }
}

/** Copies a value and schedules its removal; pending clears run immediately on unmount (logout / 401). */
export function useClipboard() {
  const pending = useRef<{ value: string; timer: ReturnType<typeof setTimeout> } | null>(null);

  const flush = useCallback(() => {
    const entry = pending.current;
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.current = null;
    void clearClipboard(entry.value);
  }, []);

  const copy = useCallback(async (value: string) => {
    const clipboard = globalThis.navigator?.clipboard;
    if (!clipboard) throw new Error('Clipboard unavailable');
    await clipboard.writeText(value);
    if (pending.current) clearTimeout(pending.current.timer);
    const entry = { value, timer: setTimeout(flush, CLIPBOARD_CLEAR_MS) };
    pending.current = entry;
  }, [flush]);

  useEffect(() => flush, [flush]);

  return { copy };
}
