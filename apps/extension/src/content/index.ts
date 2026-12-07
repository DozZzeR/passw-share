import type { ExtRequest, ExtResponse } from '../shared/types.js';
import { findPasswordInputs } from './form-detector.js';
import { attachFillOverlay } from './overlay.js';
import type { FillOverlay, SendMessage } from './overlay.js';

export interface ContentController {
  scan(): void;
  destroy(): void;
}

/**
 * Scans the page for password fields and attaches closed-Shadow-DOM triggers (hung on <html>,
 * outside the page layout).
 * Supports Alt+Shift+P hotkey to open the PasswShare dropdown for the focused password field.
 * Performs ZERO network calls and ZERO autofill on page load.
 */
export function initContentScript(doc: Document, sendMessage: SendMessage): ContentController {
  const overlays = new Map<HTMLInputElement, FillOverlay>();

  const scan = () => {
    for (const [input, overlay] of overlays) {
      if (!input.isConnected) {
        overlay.destroy();
        overlays.delete(input);
      }
    }
    for (const input of findPasswordInputs(doc)) {
      if (!overlays.has(input)) {
        overlays.set(input, attachFillOverlay(doc, input, sendMessage));
      }
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    // Only a real key press: a page script must not be able to pop our menu open with a synthetic event.
    if (!event.isTrusted) return;
    // `code`, not `key`: on macOS Alt+Shift+P types "∏".
    if (!(event.altKey && event.shiftKey && (event.code === 'KeyP' || event.key.toLowerCase() === 'p'))) return;
    const active = doc.activeElement;
    if (active instanceof HTMLInputElement) {
      const overlay = overlays.get(active);
      if (overlay) {
        event.preventDefault();
        void overlay.open();
      }
    }
  };

  // Login fields often already exist but are hidden (modal, tab, step 2) and get shown by a class or
  // style change that the MutationObserver below does not watch: attach on first focus instead.
  const onFocusIn = (event: FocusEvent) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.type.toLowerCase() === 'password' && !overlays.has(target)) {
      scan();
    }
  };

  doc.addEventListener('keydown', onKeyDown);
  doc.addEventListener('focusin', onFocusIn, true);
  // Coalesce bursts of DOM mutations (SPAs re-render a lot) into one scan per frame.
  let pending: ReturnType<typeof setTimeout> | null = null;
  const scheduleScan = () => {
    if (pending !== null) return;
    pending = setTimeout(() => {
      pending = null;
      scan();
    }, 50);
  };
  const observer = typeof MutationObserver !== 'undefined'
    ? new MutationObserver(scheduleScan)
    : null;
  if (observer && doc.body) {
    observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['type'] });
  }
  scan();

  return {
    scan,
    destroy() {
      observer?.disconnect();
      if (pending !== null) clearTimeout(pending);
      pending = null;
      doc.removeEventListener('keydown', onKeyDown);
      doc.removeEventListener('focusin', onFocusIn, true);
      for (const overlay of overlays.values()) overlay.destroy();
      overlays.clear();
    },
  };
}

if (typeof chrome !== 'undefined' && typeof document !== 'undefined') {
  const send: SendMessage = <T = unknown>(message: ExtRequest) =>
    chrome.runtime.sendMessage<ExtResponse<T>>(message);
  initContentScript(document, send);
}
