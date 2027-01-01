import type { DomainProbeResult, ExtRequest, ExtResponse } from '../shared/types.js';
import {
  findLoginAnchors, findPasswordInputs, findSubmitCredentials,
} from './form-detector.js';
import type { LoginAnchor } from './form-detector.js';
import { createFillPortal } from './overlay.js';
import type { SendMessage } from './overlay.js';

export interface ContentController {
  scan(): void;
  destroy(): void;
}

const REPROBE_COOLDOWN_MS = 1_500;

/**
 * Scans the page for login fields and mounts an unobtrusive green bottom-left corner indicator
 * strictly inside a `fixed` `closed` Shadow DOM portal ONLY when PasswShare has saved logins
 * for the current domain. Never mutates form DOM and never autofills on page load.
 * Also stages non-PasswShare-filled password submissions for the opt-out quiet toolbar badge.
 */
export function initContentScript(doc: Document, sendMessage: SendMessage): ContentController {
  const seenPasswordInputs = new WeakSet<HTMLInputElement>();
  const filledPasswords = new WeakMap<HTMLInputElement, string>();

  let currentAnchors: LoginAnchor[] = [];
  let probeState: { href: string; hasCandidates: boolean; serverLabel?: string; checkedAt: number } | null = null;
  let probeInFlight: { href: string; ticket: number } | null = null;
  let probeTicket = 0;
  let scheduledScan: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;

  const portal = createFillPortal(doc, sendMessage, {
    onFilledPassword: (input, value) => {
      filledPasswords.set(input, value);
    },
    onEmptyCandidates: () => {
      const href = doc.location?.href ?? '';
      probeState = { href, hasCandidates: false, checkedAt: Date.now() };
      portal.sync([]);
    },
  });

  const runProbe = (href: string, force = false) => {
    if (!force && probeInFlight?.href === href) return;
    const mine = ++probeTicket;
    probeInFlight = { href, ticket: mine };
    void sendMessage<DomainProbeResult>({ type: 'CHECK_DOMAIN_CANDIDATES' }).then(
      (response) => {
        if (destroyed || mine !== probeTicket) return;
        probeInFlight = null;
        const hasCandidates = response.ok && response.data.hasCandidates;
        const serverLabel = response.ok ? response.data.serverLabel : undefined;
        probeState = { href, hasCandidates, ...(serverLabel ? { serverLabel } : {}), checkedAt: Date.now() };
        if (hasCandidates && currentAnchors.length > 0) {
          portal.sync(currentAnchors, serverLabel);
        } else {
          portal.sync([]);
        }
      },
      () => {
        if (destroyed || mine !== probeTicket) return;
        probeInFlight = null;
        probeState = { href, hasCandidates: false, checkedAt: Date.now() };
        portal.sync([]);
      },
    );
  };

  const scan = (forceProbe = false) => {
    if (destroyed) return;
    for (const pwd of findPasswordInputs(doc)) {
      seenPasswordInputs.add(pwd);
    }

    currentAnchors = findLoginAnchors(doc);
    if (currentAnchors.length === 0) {
      portal.sync([]);
      return;
    }

    const href = doc.location?.href ?? '';
    if (!forceProbe && probeState && probeState.href === href) {
      if (probeState.hasCandidates) portal.sync(currentAnchors, probeState.serverLabel);
      else portal.sync([]);
      return;
    }

    runProbe(href, forceProbe);
  };

  const maybeRefreshProbe = (force = false) => {
    if (destroyed || currentAnchors.length === 0) return;
    const href = doc.location?.href ?? '';
    if (!force && probeState && probeState.href === href && Date.now() - probeState.checkedAt < REPROBE_COOLDOWN_MS) {
      return;
    }
    runProbe(href, force);
  };

  const scheduleScan = () => {
    if (destroyed || scheduledScan !== null) return;
    scheduledScan = setTimeout(() => {
      scheduledScan = null;
      scan();
    }, 60);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    // Only a real key press: a page script must not be able to pop our menu open with a synthetic event.
    if (!event.isTrusted) return;
    // `code`, not `key`: on macOS Alt+Shift+P types "∏".
    if (!(event.altKey && event.shiftKey && (event.code === 'KeyP' || event.key.toLowerCase() === 'p'))) return;
    const active = doc.activeElement;
    if (!(active instanceof HTMLInputElement)) return;
    currentAnchors = findLoginAnchors(doc);
    const match = currentAnchors.find(
      (anchor) => anchor.anchorInput === active || anchor.passwordInput === active,
    );
    if (match) {
      event.preventDefault();
      void portal.open(match);
    }
  };

  const onSubmit = (event: Event) => {
    // A page script must not be able to plant a login to save with a synthetic event. It can still call
    // requestSubmit(), so the save form always shows the site and the login.
    if (!event.isTrusted) return;
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    const creds = findSubmitCredentials(form, seenPasswordInputs);
    if (!creds) return;
    if (filledPasswords.get(creds.passwordInput) === creds.password) return;
    void sendMessage({
      type: 'STAGE_PENDING_SAVE',
      username: creds.username,
      password: creds.password,
    }).catch(() => undefined);
  };

  const onViewportChange = () => portal.reposition();
  const onVisibilityChange = () => {
    if (doc.visibilityState === 'visible') maybeRefreshProbe(true);
  };
  const onWindowFocus = () => maybeRefreshProbe(true);
  const onFocusIn = (event: FocusEvent) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    // An SPA can focus a newly inserted form before the debounced DOM scan runs.
    if (!currentAnchors.some((a) => a.anchorInput === target || a.passwordInput === target)) scan();
    if (currentAnchors.some((a) => a.anchorInput === target || a.passwordInput === target)) {
      maybeRefreshProbe(false);
    }
  };

  doc.addEventListener('keydown', onKeyDown);
  doc.addEventListener('submit', onSubmit, true);
  doc.addEventListener('scroll', onViewportChange, true);
  doc.addEventListener('visibilitychange', onVisibilityChange);
  doc.addEventListener('focusin', onFocusIn, true);
  doc.defaultView?.addEventListener('resize', onViewportChange);
  doc.defaultView?.addEventListener('focus', onWindowFocus);

  const observer = typeof MutationObserver !== 'undefined'
    ? new MutationObserver(() => scheduleScan())
    : null;
  if (observer && doc.body) {
    observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['type', 'autocomplete'] });
  }
  scan();

  return {
    scan: () => scan(false),
    destroy() {
      destroyed = true;
      probeTicket += 1;
      if (scheduledScan !== null) {
        clearTimeout(scheduledScan);
        scheduledScan = null;
      }
      observer?.disconnect();
      doc.removeEventListener('keydown', onKeyDown);
      doc.removeEventListener('submit', onSubmit, true);
      doc.removeEventListener('scroll', onViewportChange, true);
      doc.removeEventListener('visibilitychange', onVisibilityChange);
      doc.removeEventListener('focusin', onFocusIn, true);
      doc.defaultView?.removeEventListener('resize', onViewportChange);
      doc.defaultView?.removeEventListener('focus', onWindowFocus);
      portal.destroy();
    },
  };
}

if (typeof chrome !== 'undefined' && typeof document !== 'undefined') {
  const send: SendMessage = <T = unknown>(message: ExtRequest) =>
    chrome.runtime.sendMessage<ExtResponse<T>>(message);
  initContentScript(document, send);
}
