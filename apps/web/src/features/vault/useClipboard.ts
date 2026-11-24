import { useCallback, useEffect, useRef } from 'react';

export const CLIPBOARD_CLEAR_MS = 45_000;

/**
 * Best-effort overwrite with ''. Reading the clipboard usually needs a permission the page lacks;
 * the clear is skipped only when a successful read proves the user has copied something else since.
 */
async function clearClipboard(copied: string): Promise<void> {
  const clipboard = globalThis.navigator?.clipboard;
  if (!clipboard) return;
  try {
    if ((await clipboard.readText()) !== copied) return;
  } catch {
    // Read denied or unsupported: overwrite anyway.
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
