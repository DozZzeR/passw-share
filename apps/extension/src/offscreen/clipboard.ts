import { clipboardDigest } from '../shared/clipboard-digest.js';
import type { ExtRequest } from '../shared/types.js';

function readClipboardViaExecCommand(doc: Document): { ok: true; value: string } | { ok: false } {
  const area = doc.createElement('textarea');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  doc.body.appendChild(area);
  try {
    area.focus();
    const pasted = doc.execCommand('paste');
    if (!pasted) return { ok: false };
    return { ok: true, value: area.value };
  } finally {
    area.value = '';
    area.remove();
  }
}

function writeEmptyClipboardViaExecCommand(doc: Document): boolean {
  let intercepted = false;
  const onCopy = (event: ClipboardEvent) => {
    event.preventDefault();
    event.clipboardData?.setData('text/plain', '');
    intercepted = true;
  };
  doc.addEventListener('copy', onCopy, { once: true });
  try {
    const copied = doc.execCommand('copy');
    return copied || intercepted;
  } finally {
    doc.removeEventListener('copy', onCopy);
  }
}

/**
 * Clears the system clipboard ONLY if it still contains `expected`, using the Clipboard API first
 * and falling back to offscreen-supported `execCommand('paste'/'copy')` when unfocused offscreen
 * documents throw `NotAllowedError`. Returns false if clipboard verification/clearing failed.
 */
export async function clearClipboardIfMatching(
  expected: string,
  salt = '',
  doc: Document = document,
  nav: Navigator = navigator,
): Promise<boolean> {
  // 1. Try modern Clipboard API first.
  try {
    const current = await nav.clipboard.readText();
    if (await clipboardDigest(current, salt) !== expected) return true;
    await nav.clipboard.writeText('');
    return true;
  } catch {
    // Fall through to offscreen-supported execCommand paste/copy when document lacks focus.
  }

  const read = readClipboardViaExecCommand(doc);
  if (!read.ok) return false;
  if (await clipboardDigest(read.value, salt) !== expected) return true;

  try {
    await nav.clipboard.writeText('');
    return true;
  } catch {
    return writeEmptyClipboardViaExecCommand(doc);
  }
}

/**
 * Offscreen document listener: verifies sender belongs to this extension (non-tab)
 * and conditionally clears the clipboard, reporting explicit failure if both paths fail.
 */
if (typeof chrome !== 'undefined') {
  chrome.runtime.onMessage.addListener((raw, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || sender.tab !== undefined) return false;
    const message = raw as Partial<ExtRequest> | null;
    if (message?.type !== 'OFFSCREEN_CLEAR_CLIPBOARD' || typeof message.digest !== 'string' || typeof message.salt !== 'string') {
      return false;
    }
    const expected = message.digest;
    const salt = message.salt;
    void (async () => {
      const ok = await clearClipboardIfMatching(expected, salt).catch(() => false);
      sendResponse(ok ? { ok: true, data: null } : { ok: false, error: 'CLIPBOARD_CLEAR_FAILED' });
    })();
    return true;
  });
}
