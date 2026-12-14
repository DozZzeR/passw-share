import { useCallback, useEffect, useRef, useState } from 'react';

export const CLIPBOARD_CLEAR_MS = 45_000;
const preference = 'pws_clipboard_autoclear';

function enabledInBrowser() {
  return document.cookie.split(';').some(part => part.trim() === preference + '=1');
}

export function useClipboard() {
  const [autoClear, setEnabled] = useState(enabledInBrowser);
  const generation = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const cancel = useCallback(() => {
    generation.current++;
    clearTimeout(timer.current);
  }, []);

  const setAutoClear = (enabled: boolean) => {
    cancel();
    document.cookie = preference + '=' + (enabled ? '1' : '') +
      '; Path=/; SameSite=Strict; Max-Age=' + (enabled ? '31536000' : '0') +
      (location.protocol === 'https:' ? '; Secure' : '');
    setEnabled(enabledInBrowser());
  };

  const copy = useCallback(async (value: string) => {
    const clipboard = navigator.clipboard;
    if (!clipboard) throw new Error('Clipboard unavailable');
    cancel();
    const ticket = generation.current;
    await clipboard.writeText(value);
    const stillEnabled = () => generation.current === ticket && enabledInBrowser();
    if (!stillEnabled()) return;
    timer.current = setTimeout(async () => {
      if (!stillEnabled()) return;
      try {
        let canRead = false;
        try {
          const access = await navigator.permissions?.query({ name: 'clipboard-read' as PermissionName });
          canRead = access?.state === 'granted';
        } catch {
          canRead = false;
        }
        if (!stillEnabled()) return;
        if (canRead) {
          if (await clipboard.readText() === value && stillEnabled()) await clipboard.writeText('');
        } else if (document.hasFocus() && stillEnabled()) {
          await clipboard.writeText('');
        }
      } catch {
        // Reading or writing may be unavailable once the page loses focus.
      }
    }, CLIPBOARD_CLEAR_MS);
  }, [cancel]);

  useEffect(() => cancel, [cancel]);
  return { copy, autoClear, setAutoClear };
}
