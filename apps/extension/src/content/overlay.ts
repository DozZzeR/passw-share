import type { DomainCandidate, ExtRequest, ExtResponse } from '../shared/types.js';
import { captureFormTarget, isFillableInput, setInputValue, verifyFormTarget } from './form-detector.js';

export type SendMessage = <T = unknown>(message: ExtRequest) => Promise<ExtResponse<T>>;

export interface FillOverlay {
  host: HTMLElement;
  open(): Promise<void>;
  close(): void;
  destroy(): void;
}

const TRIGGER_SIZE = 22;
const EDGE_INSET = 6;
const MENU_WIDTH = 240;
/** How many page-owned overlays (show-password eyes, clear/submit icons…) we step over at most. */
const MAX_COLLISION_STEPS = 3;

/*
 * The host is a zero-size, fixed-position box hung on <html>: it never takes part in the page's
 * layout (no extra flex/grid item, no broken `input + label` / `input ~ .eye` sibling selectors,
 * no new Tab stop). Children are positioned from the field's getBoundingClientRect().
 */
const OVERLAY_STYLES = `
  :host { all: initial; position: fixed; top: 0; left: 0; width: 0; height: 0; z-index: 2147483646; font-family: system-ui, sans-serif; }
  .pws-trigger {
    position: absolute; display: none; box-sizing: border-box;
    width: ${TRIGGER_SIZE}px; height: ${TRIGGER_SIZE}px; padding: 0; margin: 0;
    place-items: center; cursor: pointer;
    border: 1px solid #334155; border-radius: 50%;
    background: #0f172a; color: #f8fafc;
    font: 700 11px/1 system-ui, sans-serif;
    box-shadow: 0 1px 3px rgba(15,23,42,0.25);
    opacity: .9;
  }
  .pws-trigger:hover { opacity: 1; }
  .pws-trigger[data-visible] { display: grid; }
  .pws-menu {
    position: absolute; box-sizing: border-box;
    width: ${MENU_WIDTH}px; max-width: calc(100vw - 16px); max-height: 280px; overflow: auto;
    display: grid; gap: 2px; padding: 4px;
    background: #ffffff; color: #0f172a;
    border: 1px solid #cbd5e1; border-radius: 8px;
    box-shadow: 0 8px 24px rgba(15,23,42,0.18);
  }
  .pws-menu[hidden] { display: none; }
  .pws-item {
    display: grid; gap: 1px; width: 100%; text-align: left;
    padding: 6px 8px; border: 0; background: transparent; cursor: pointer;
    border-radius: 6px; font: 13px/1.3 system-ui, sans-serif; color: inherit;
  }
  .pws-item:hover, .pws-item:focus-visible { background: #e2e8f0; outline: none; }
  .pws-meta { font-size: 11px; color: #475569; }
  .pws-status { margin: 4px 6px; font-size: 12px; color: #475569; }
`;

const HOST_LOCKED_STYLES: readonly (readonly [string, string])[] = [
  ['position', 'fixed'], ['top', '0'], ['left', '0'], ['width', '0'], ['height', '0'],
  ['display', 'block'], ['z-index', '2147483646'], ['opacity', '1'], ['visibility', 'visible'],
  ['filter', 'none'], ['transform', 'none'], ['clip-path', 'none'], ['mix-blend-mode', 'normal'],
  ['zoom', '1'], ['content-visibility', 'visible'], ['pointer-events', 'auto'],
];
/** A fill item must have been really visible this long before a click on it counts. */
const MIN_VISIBLE_MS = 400;

type Rect = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>;

/**
 * Finds the right edge for our trigger inside the field, stepping left past anything the page
 * already draws over the field's trailing edge (password "eye", clear button, submit arrow…).
 * Returns null when there is not enough free room left.
 */
function findTriggerRight(doc: Document, input: HTMLInputElement, host: HTMLElement, rect: Rect): number | null {
  let right = rect.right - EDGE_INSET;
  const y = rect.top + rect.height / 2;
  const elementsFromPoint = typeof doc.elementsFromPoint === 'function' ? doc.elementsFromPoint.bind(doc) : null;
  for (let step = 0; elementsFromPoint && step < MAX_COLLISION_STEPS; step += 1) {
    const top = elementsFromPoint(right - TRIGGER_SIZE / 2, y).find((el) => el !== host);
    if (!top || top === input || top.contains(input)) break;
    right = Math.min(right, top.getBoundingClientRect().left) - 4;
  }
  return right - TRIGGER_SIZE >= rect.left + 24 ? right : null;
}

/**
 * Mounts the PasswShare fill trigger & dropdown strictly inside a `closed` Shadow DOM
 * so webpage scripts cannot read the menu DOM or candidate titles.
 * Never autofills on page load: password reveal happens ONLY on explicit user click of an entry.
 * The trigger is shown only while the field is focused (or the menu is open), is not a Tab stop,
 * and never intercepts Enter: Alt+Shift+P opens the menu, ArrowDown moves into it, Escape closes it.
 */
export function attachFillOverlay(
  doc: Document,
  passwordInput: HTMLInputElement,
  sendMessage: SendMessage,
): FillOverlay {
  const win = doc.defaultView;
  const host = doc.createElement('span');
  host.setAttribute('data-passwshare-host', '1');
  // Inline !important beats any page stylesheet: a page cannot fade, hide or shrink our UI with CSS
  // to make a user click a fill item they cannot see. Script tampering is caught by the
  // visibility check in `fillCandidate`.
  for (const [prop, value] of HOST_LOCKED_STYLES) host.style.setProperty(prop, value, 'important');
  const shadow = host.attachShadow({ mode: 'closed' });

  const style = doc.createElement('style');
  style.textContent = OVERLAY_STYLES;
  shadow.appendChild(style);

  const trigger = doc.createElement('button');
  trigger.type = 'button';
  trigger.className = 'pws-trigger';
  trigger.tabIndex = -1;
  trigger.textContent = 'P';
  trigger.title = 'PasswShare (Alt+Shift+P)';
  trigger.setAttribute('aria-label', 'PasswShare autofill');
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  shadow.appendChild(trigger);

  const menu = doc.createElement('div');
  menu.className = 'pws-menu';
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  shadow.appendChild(menu);

  let openTicket = 0;
  let frame: number | null = null;
  let filling = false;

  /*
   * Clickjacking guard. IntersectionObserver v2 (`trackVisibility`) reports whether the menu is really
   * painted unobscured: not covered by a page element, not transparent, not filtered. Where it is not
   * available we fall back to `checkVisibility()` on the menu.
   */
  let visibleSince: number | null = null;
  const supportsTrackVisibility = typeof IntersectionObserver !== 'undefined'
    && typeof IntersectionObserverEntry !== 'undefined'
    && 'isVisible' in IntersectionObserverEntry.prototype;
  const visibilityObserver = supportsTrackVisibility
    ? new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const visible = (entry as IntersectionObserverEntry & { isVisible?: boolean }).isVisible === true;
        visibleSince = visible ? (visibleSince ?? Date.now()) : null;
      }
    }, { trackVisibility: true, delay: 100 } as IntersectionObserverInit)
    : null;

  const menuReallyVisible = (): boolean => {
    if (visibilityObserver) return visibleSince !== null && Date.now() - visibleSince >= MIN_VISIBLE_MS;
    const check = (menu as HTMLElement & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
    return typeof check === 'function'
      ? check.call(menu, { opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })
      : true;
  };

  const raf = (cb: () => void): number =>
    win?.requestAnimationFrame ? win.requestAnimationFrame(cb) : (setTimeout(cb, 16) as unknown as number);
  const cancelRaf = (id: number) => {
    if (win?.cancelAnimationFrame) win.cancelAnimationFrame(id);
    else clearTimeout(id);
  };

  const fieldIsActive = () =>
    passwordInput.type.toLowerCase() === 'password' && isFillableInput(passwordInput);

  const position = () => {
    frame = null;
    const menuOpen = !menu.hidden;
    const focused = doc.activeElement === passwordInput || doc.activeElement === host;
    const rect = passwordInput.getBoundingClientRect();
    const onScreen = rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0
      && rect.top < (win?.innerHeight ?? Infinity) && rect.left < (win?.innerWidth ?? Infinity);

    if (!fieldIsActive() || !onScreen || (!focused && !menuOpen)) {
      trigger.removeAttribute('data-visible');
      return;
    }
    // The containing block can be shifted (e.g. a transformed <html>): measure our own origin.
    const origin = host.getBoundingClientRect();
    const right = findTriggerRight(doc, passwordInput, host, rect);
    if (right === null) {
      trigger.removeAttribute('data-visible');
    } else {
      trigger.style.left = `${right - TRIGGER_SIZE - origin.left}px`;
      trigger.style.top = `${rect.top + (rect.height - TRIGGER_SIZE) / 2 - origin.top}px`;
      trigger.setAttribute('data-visible', '');
    }

    if (menuOpen) {
      const viewportW = win?.innerWidth ?? MENU_WIDTH + 16;
      const viewportH = win?.innerHeight ?? Infinity;
      const left = Math.min(Math.max(8, rect.right - MENU_WIDTH), Math.max(8, viewportW - MENU_WIDTH - 8));
      const below = rect.bottom + 4;
      const menuH = menu.offsetHeight || 0;
      const top = below + menuH > viewportH && rect.top - 4 - menuH > 0 ? rect.top - 4 - menuH : below;
      menu.style.left = `${left - origin.left}px`;
      menu.style.top = `${top - origin.top}px`;
    }
  };

  const schedule = () => {
    if (frame === null) frame = raf(position);
  };

  const close = () => {
    openTicket += 1;
    visibleSince = null;
    menu.hidden = true;
    menu.textContent = '';
    trigger.setAttribute('aria-expanded', 'false');
    schedule();
  };

  const renderStatus = (text: string) => {
    menu.textContent = '';
    const p = doc.createElement('p');
    p.className = 'pws-status';
    p.textContent = text;
    menu.appendChild(p);
    schedule();
  };

  const fillCandidate = async (item: DomainCandidate): Promise<void> => {
    if (filling) return;
    if (!menuReallyVisible()) {
      renderStatus('PasswShare menu is covered by the page. Use the PasswShare popup instead.');
      return;
    }
    // Capture exact target inputs at the moment of explicit click and re-verify before writing.
    const target = captureFormTarget(passwordInput);
    if (!verifyFormTarget(target)) {
      close();
      return;
    }
    // Removing the clicked item below would blur it and close the menu (cancelling this fill):
    // hand focus back to the field first.
    if (doc.activeElement !== passwordInput) passwordInput.focus({ preventScroll: true });
    const mine = openTicket;
    filling = true;
    let response: ExtResponse<{ username: string; password: string }>;
    try {
      renderStatus('Revealing…');
      response = await sendMessage<{ username: string; password: string }>({
        type: 'REVEAL_FOR_FILL',
        secretId: item.id,
      });
    } finally {
      filling = false;
    }
    // Closed (Escape, click outside, profile change) while the reveal was in flight: do not fill.
    if (mine !== openTicket) return;
    if (!response.ok) {
      if (response.error === 'FILL_EXPIRED') {
        // The background was restarted and forgot this menu's handles: show a fresh list right away
        // instead of an error. Never auto-fill from it: the active server may differ from the old list.
        const fresh = await loadCandidates(mine);
        if (fresh) renderCandidates(fresh, 'List refreshed. Pick the login again.');
        return;
      }
      renderStatus(response.error === 'AUTHENTICATION_FAILED' ? 'Sign in via PasswShare popup.' : `Fill failed: ${response.error}`);
      return;
    }
    if (!verifyFormTarget(target)) {
      close();
      return;
    }
    if (target.usernameInput && response.data.username) {
      setInputValue(target.usernameInput, response.data.username);
      // Re-verify password target after username input/change listeners ran on the host page.
      if (!verifyFormTarget(target)) {
        close();
        return;
      }
    }
    setInputValue(target.passwordInput, response.data.password);
    close();
    passwordInput.focus({ preventScroll: true });
  };

  const items = () => [...menu.querySelectorAll<HTMLButtonElement>('.pws-item')];

  /** Fetches candidates for this page; null when the menu was closed or reopened meanwhile. */
  const loadCandidates = async (mine: number): Promise<DomainCandidate[] | null> => {
    const response = await sendMessage<DomainCandidate[]>({ type: 'GET_DOMAIN_CANDIDATES' });
    if (mine !== openTicket) return null;
    if (!response.ok) {
      renderStatus(response.error === 'AUTHENTICATION_FAILED' ? 'Sign in via PasswShare popup.' : `Error: ${response.error}`);
      return null;
    }
    return response.data;
  };

  const renderCandidates = (list: DomainCandidate[], note?: string) => {
    if (list.length === 0) {
      renderStatus('No saved logins for this site.');
      return;
    }
    menu.textContent = '';
    if (note) {
      const p = doc.createElement('p');
      p.className = 'pws-status';
      p.textContent = note;
      menu.appendChild(p);
    }
    for (const item of list) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'pws-item';
      btn.tabIndex = -1;
      btn.setAttribute('role', 'menuitem');
      const title = doc.createElement('span');
      title.textContent = item.title;
      btn.appendChild(title);
      if (item.username) {
        const meta = doc.createElement('span');
        meta.className = 'pws-meta';
        meta.textContent = item.username;
        btn.appendChild(meta);
      }
      btn.addEventListener('click', () => {
        void fillCandidate(item);
      });
      menu.appendChild(btn);
    }
    schedule();
  };

  const open = async () => {
    const mine = ++openTicket;
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    renderStatus('Loading…');
    const list = await loadCandidates(mine);
    if (list) renderCandidates(list);
  };

  // Keep focus in the page field while clicking our UI, so the trigger does not vanish mid-click.
  trigger.addEventListener('mousedown', (event) => event.preventDefault());
  menu.addEventListener('mousedown', (event) => event.preventDefault());
  trigger.addEventListener('click', () => {
    if (menu.hidden) void open();
    else close();
  });

  menu.addEventListener('keydown', (event) => {
    const list = items();
    const index = list.indexOf(shadow.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      passwordInput.focus({ preventScroll: true });
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      list[(index + delta + list.length) % list.length]?.focus();
    }
  });

  // Field-level keys: only Escape / ArrowDown while OUR menu is open. Enter is never touched.
  const onFieldKeyDown = (event: KeyboardEvent) => {
    if (menu.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'ArrowDown') {
      const first = items()[0];
      if (first) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  const onFocusOut = (event: FocusEvent) => {
    const next = event.relatedTarget;
    if (next === host || next === passwordInput) return;
    if (!menu.hidden) close();
    schedule();
  };

  const onDocPointerDown = (event: Event) => {
    if (menu.hidden) return;
    const path = event.composedPath();
    if (!path.includes(host) && !path.includes(passwordInput)) close();
  };

  passwordInput.addEventListener('focus', schedule);
  passwordInput.addEventListener('focusout', onFocusOut);
  passwordInput.addEventListener('keydown', onFieldKeyDown);
  host.addEventListener('focusout', onFocusOut);
  doc.addEventListener('pointerdown', onDocPointerDown, true);
  win?.addEventListener('scroll', schedule, { capture: true, passive: true });
  win?.addEventListener('resize', schedule, { passive: true });
  const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
  resizeObserver?.observe(passwordInput);
  visibilityObserver?.observe(menu);

  (doc.documentElement ?? doc.body).appendChild(host);
  schedule();

  return {
    host,
    async open() {
      await open();
    },
    close,
    destroy() {
      close();
      if (frame !== null) cancelRaf(frame);
      frame = null;
      passwordInput.removeEventListener('focus', schedule);
      passwordInput.removeEventListener('focusout', onFocusOut);
      passwordInput.removeEventListener('keydown', onFieldKeyDown);
      doc.removeEventListener('pointerdown', onDocPointerDown, true);
      win?.removeEventListener('scroll', schedule, { capture: true });
      win?.removeEventListener('resize', schedule);
      resizeObserver?.disconnect();
      visibilityObserver?.disconnect();
      host.remove();
    },
  };
}
