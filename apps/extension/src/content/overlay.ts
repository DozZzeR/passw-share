import type { DomainCandidate, ExtRequest, ExtResponse } from '../shared/types.js';
import {
  captureFormTarget, getScopePasswords, isNewPasswordField, setInputValue, verifyFormTarget, verifyUsernameTarget,
} from './form-detector.js';
import type { LoginAnchor } from './form-detector.js';

export type SendMessage = <T = unknown>(message: ExtRequest) => Promise<ExtResponse<T>>;

export interface FillPortal {
  host: HTMLElement;
  sync(anchors: readonly LoginAnchor[], serverLabel?: string): void;
  reposition(): void;
  open(anchor: LoginAnchor): Promise<void>;
  close(): void;
  destroy(): void;
}

const CORNER_SIZE = 11;

const PORTAL_STYLES = `
  :host {
    all: initial;
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 2147483647;
    font-family: system-ui, -apple-system, sans-serif;
  }
  .pws-corner {
    position: fixed;
    width: ${CORNER_SIZE}px;
    height: ${CORNER_SIZE}px;
    padding: 0;
    margin: 0;
    border: 0;
    background: #16a34a;
    clip-path: polygon(0 0, 0 100%, 100% 100%);
    cursor: pointer;
    pointer-events: auto;
    opacity: 0.92;
    transition: opacity 0.12s ease, background-color 0.12s ease;
  }
  .pws-corner:hover, .pws-corner:focus-visible {
    background: #15803d;
    opacity: 1;
    outline: none;
  }
  .pws-menu {
    position: fixed;
    min-width: 220px;
    max-width: 320px;
    padding: 4px;
    background: #ffffff;
    color: #0f172a;
    border: 1px solid #cbd5e1;
    border-radius: 6px;
    box-shadow: 0 8px 24px rgba(15, 23, 42, 0.18);
    pointer-events: auto;
  }
  .pws-header {
    padding: 4px 8px 5px;
    margin-bottom: 2px;
    border-bottom: 1px solid #e2e8f0;
    font-size: 11px;
    font-weight: 600;
    color: #166534;
  }
  .pws-item {
    display: block;
    width: 100%;
    text-align: left;
    padding: 6px 8px;
    border: 0;
    background: transparent;
    cursor: pointer;
    border-radius: 4px;
    font-size: 13px;
    color: inherit;
  }
  .pws-item:hover, .pws-item:focus-visible {
    background: #e2e8f0;
    outline: none;
  }
  .pws-meta {
    display: block;
    font-size: 11px;
    color: #475569;
  }
  .pws-status {
    margin: 4px 6px;
    font-size: 12px;
    color: #475569;
  }
`;

const HOST_LOCKED_STYLES: readonly (readonly [string, string])[] = [
  ['position', 'fixed'], ['inset', '0'], ['display', 'block'], ['z-index', '2147483647'],
  ['pointer-events', 'none'], ['opacity', '1'], ['visibility', 'visible'], ['filter', 'none'],
  ['transform', 'none'], ['clip-path', 'none'], ['mix-blend-mode', 'normal'], ['zoom', '1'],
  ['content-visibility', 'visible'],
];
/** A fill item must have been really visible this long before a click on it counts. */
const MIN_VISIBLE_MS = 400;

function isOffscreen(rect: DOMRect, win: Window | null): boolean {
  if (rect.width === 0 && rect.height === 0 && rect.left === 0 && rect.top === 0) {
    // Non-layout environments (e.g., jsdom) report all-zero rects for visible elements.
    return false;
  }
  if (rect.width < 12 || rect.height < 12) return true;
  if (!win) return false;
  return rect.bottom <= 0 || rect.top >= win.innerHeight || rect.right <= 0 || rect.left >= win.innerWidth;
}

/**
 * Mounts a single `position: fixed` `closed` Shadow DOM portal on `document.documentElement`
 * so webpage form DOM/CSS (including native show-password eye buttons) is never mutated.
 * Renders tiny green bottom-left corner triggers ONLY when PasswShare has saved logins for this site.
 */
export function createFillPortal(
  doc: Document,
  sendMessage: SendMessage,
  options: {
    onFilledPassword?: (input: HTMLInputElement, value: string) => void;
    onEmptyCandidates?: () => void;
  } = {},
): FillPortal {
  const host = doc.createElement('div');
  host.setAttribute('data-passwshare-host', '1');
  // Inline !important beats any page stylesheet: a page cannot fade, hide or shrink our UI with CSS
  // to make a user click a fill item they cannot see. Script tampering and covering elements are
  // caught by the visibility check in `fillCandidate`.
  for (const [prop, value] of HOST_LOCKED_STYLES) host.style.setProperty(prop, value, 'important');
  const shadow = host.attachShadow({ mode: 'closed' });

  const style = doc.createElement('style');
  style.textContent = PORTAL_STYLES;
  shadow.appendChild(style);

  const cornerLayer = doc.createElement('div');
  shadow.appendChild(cornerLayer);

  const menu = doc.createElement('div');
  menu.className = 'pws-menu';
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  shadow.appendChild(menu);

  const cornerButtons = new Map<HTMLInputElement, { button: HTMLButtonElement; anchor: LoginAnchor }>();
  let openAnchor: LoginAnchor | null = null;
  let openTicket = 0;
  let mounted = false;
  let filling = false;

  /*
   * Clickjacking guard. IntersectionObserver v2 (`trackVisibility`) reports whether the menu is really
   * painted unobscured: not covered by a page element, not transparent, not filtered. Where it is not
   * available we fall back to `checkVisibility()` on the menu.
   */
  let visibleSince: number | null = null;
  // True only once the observer has actually reported the menu as not visible (covered, transparent...).
  let reportedHidden = false;
  const supportsTrackVisibility = typeof IntersectionObserver !== 'undefined'
    && typeof IntersectionObserverEntry !== 'undefined'
    && 'isVisible' in IntersectionObserverEntry.prototype;
  const visibilityObserver = supportsTrackVisibility
    ? new IntersectionObserver((entries) => {
      if (menu.hidden) return;
      for (const entry of entries) {
        const visible = (entry as IntersectionObserverEntry & { isVisible?: boolean }).isVisible === true;
        visibleSince = visible ? (visibleSince ?? Date.now()) : null;
        reportedHidden = !visible;
      }
    }, { trackVisibility: true, delay: 100 } as IntersectionObserverInit)
    : null;

  /**
   * 'ready': visible long enough to trust a click. 'settling': just opened, visibility not confirmed yet
   * (a click this early is ignored, the options stay). 'covered': the browser reports the menu as hidden.
   */
  const menuVisibility = (): 'ready' | 'settling' | 'covered' => {
    if (visibilityObserver) {
      if (visibleSince !== null) return Date.now() - visibleSince >= MIN_VISIBLE_MS ? 'ready' : 'settling';
      return reportedHidden ? 'covered' : 'settling';
    }
    const check = (menu as HTMLElement & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
    const visible = typeof check === 'function'
      ? check.call(menu, { opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })
      : true;
    return visible ? 'ready' : 'covered';
  };

  /** A one-line notice above the options; unlike renderStatus it keeps them clickable. */
  const showNotice = (text: string) => {
    let notice = menu.querySelector<HTMLElement>('[data-pws-notice]');
    if (!notice) {
      notice = doc.createElement('p');
      notice.className = 'pws-status';
      notice.setAttribute('data-pws-notice', '');
      notice.setAttribute('role', 'status');
      const header = menu.querySelector('.pws-header');
      menu.insertBefore(notice, header ? header.nextSibling : menu.firstChild);
    }
    notice.textContent = text;
  };

  const ensureMounted = () => {
    if (mounted && host.isConnected) return;
    const root = doc.documentElement ?? doc.body;
    if (!root) return;
    root.appendChild(host);
    mounted = true;
  };

  const unmountIfEmpty = () => {
    if (cornerButtons.size === 0 && menu.hidden && host.isConnected) {
      host.remove();
      mounted = false;
    }
  };

  const positionCorner = (input: HTMLInputElement, button: HTMLButtonElement) => {
    const rect = input.getBoundingClientRect();
    if (isOffscreen(rect, doc.defaultView)) {
      button.hidden = true;
      return;
    }
    button.hidden = false;
    button.style.left = `${Math.round(rect.left + 1)}px`;
    button.style.top = `${Math.round(rect.bottom - CORNER_SIZE - 1)}px`;
  };

  const positionMenu = (anchor: LoginAnchor) => {
    const rect = anchor.anchorInput.getBoundingClientRect();
    const win = doc.defaultView;
    const spaceBelow = win ? win.innerHeight - rect.bottom : 300;
    const left = Math.max(4, Math.round(rect.left));
    menu.style.left = `${left}px`;
    if (spaceBelow < 160 && rect.top > 160) {
      menu.style.top = '';
      menu.style.bottom = `${Math.max(4, Math.round((win?.innerHeight ?? 600) - rect.top + 4))}px`;
    } else {
      menu.style.bottom = '';
      menu.style.top = `${Math.round(rect.bottom + 4)}px`;
    }
  };

  const close = () => {
    openTicket += 1;
    visibilityObserver?.unobserve?.(menu);
    visibleSince = null;
    reportedHidden = false;
    openAnchor = null;
    menu.hidden = true;
    menu.textContent = '';
    unmountIfEmpty();
  };

  const renderStatus = (text: string, serverLabel?: string) => {
    menu.textContent = '';
    if (serverLabel) {
      const header = doc.createElement('div');
      header.className = 'pws-header';
      header.textContent = `PasswShare · ${serverLabel}`;
      menu.appendChild(header);
    }
    const p = doc.createElement('p');
    p.className = 'pws-status';
    p.textContent = text;
    menu.appendChild(p);
  };

  const fillCandidate = async (anchor: LoginAnchor, item: DomainCandidate) => {
    const visibility = menuVisibility();
    if (visibility === 'settling') {
      showNotice('Checking that this menu is visible. Click the login again in a moment.');
      return;
    }
    if (visibility === 'covered') {
      showNotice('PasswShare menu is covered by the page. Use the PasswShare popup instead.');
      return;
    }
    // 2-step login Step 1 (username only): fill directly from metadata without decrypting password.
    if (anchor.passwordInput === null) {
      if (anchor.usernameInput && item.username && verifyUsernameTarget(anchor.usernameInput, anchor.form)) {
        setInputValue(anchor.usernameInput, item.username);
      }
      close();
      return;
    }

    if (filling) return;
    const target = captureFormTarget(anchor.passwordInput, anchor.usernameInput);
    if (!verifyFormTarget(target) || isNewPasswordField(target.passwordInput, getScopePasswords(target.passwordInput))) {
      close();
      return;
    }

    const mine = openTicket;
    filling = true;
    let response: ExtResponse<{ username: string; password: string }>;
    try {
      renderStatus('Revealing…', item.serverLabel);
      response = await sendMessage<{ username: string; password: string }>({
        type: 'REVEAL_FOR_FILL',
        secretId: item.id,
      });
    } finally {
      filling = false;
    }
    // Closed (Escape, click outside, another field's menu) while the reveal was in flight: do not fill.
    if (mine !== openTicket) return;
    if (!response.ok && response.error === 'FILL_EXPIRED') {
      // The background was restarted and forgot this menu's handles: show a fresh list right away
      // instead of an error. Never auto-fill from it: the active server may differ from the old list.
      await open(anchor, 'List refreshed. Pick the login again.');
      return;
    }
    if (!response.ok) {
      renderStatus(
        response.error === 'AUTHENTICATION_FAILED' ? 'Sign in via PasswShare popup.' : `Fill failed: ${response.error}`,
        item.serverLabel,
      );
      return;
    }
    if (!verifyFormTarget(target) || isNewPasswordField(target.passwordInput, getScopePasswords(target.passwordInput))) {
      close();
      return;
    }
    if (target.usernameInput && response.data.username) {
      setInputValue(target.usernameInput, response.data.username);
      // Re-verify password target after username input/change listeners ran on the host page.
      if (!verifyFormTarget(target) || isNewPasswordField(target.passwordInput, getScopePasswords(target.passwordInput))) {
        close();
        return;
      }
    }
    // Mark as PasswShare-filled BEFORE setInputValue so synchronous requestSubmit() handlers do not trigger save.
    options.onFilledPassword?.(target.passwordInput, response.data.password);
    setInputValue(target.passwordInput, response.data.password);
    close();
  };

  const open = async (anchor: LoginAnchor, note?: string) => {
    ensureMounted();
    const mine = ++openTicket;
    visibilityObserver?.unobserve?.(menu);
    visibleSince = null;
    reportedHidden = false;
    openAnchor = anchor;
    menu.hidden = false;
    positionMenu(anchor);
    visibilityObserver?.observe(menu);
    renderStatus('Loading…');

    const response = await sendMessage<DomainCandidate[]>({ type: 'GET_DOMAIN_CANDIDATES' });
    if (mine !== openTicket) return;
    if (!response.ok) {
      if (response.error === 'AUTHENTICATION_FAILED' || response.error === 'LOCKED') {
        options.onEmptyCandidates?.();
      }
      renderStatus(response.error === 'AUTHENTICATION_FAILED' ? 'Sign in via PasswShare popup.' : `Error: ${response.error}`);
      return;
    }
    if (response.data.length === 0) {
      options.onEmptyCandidates?.();
      renderStatus('No saved logins for this site.');
      return;
    }

    menu.textContent = '';
    const serverLabel = response.data[0]?.serverLabel;
    const header = doc.createElement('div');
    header.className = 'pws-header';
    header.textContent = serverLabel ? `PasswShare · ${serverLabel}` : 'PasswShare';
    menu.appendChild(header);
    if (note) {
      const p = doc.createElement('p');
      p.className = 'pws-status';
      p.textContent = note;
      menu.appendChild(p);
    }

    for (const item of response.data) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'pws-item';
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
        void fillCandidate(anchor, item);
      });
      menu.appendChild(btn);
    }
    positionMenu(anchor);
  };

  const onOutsideClick = (event: MouseEvent) => {
    if (menu.hidden) return;
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (path.includes(host) || event.target === host) return;
    close();
  };

  const onEscape = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !menu.hidden) close();
  };

  doc.addEventListener('mousedown', onOutsideClick, true);
  doc.addEventListener('keydown', onEscape, true);

  return {
    host,

    sync(anchors: readonly LoginAnchor[], serverLabel?: string) {
      const nextInputs = new Set(anchors.map((a) => a.anchorInput));
      for (const [input, entry] of cornerButtons) {
        if (!nextInputs.has(input)) {
          entry.button.remove();
          cornerButtons.delete(input);
        }
      }
      if (anchors.length > 0) ensureMounted();

      const labelText = serverLabel ? `PasswShare (${serverLabel})` : 'PasswShare autofill';
      for (const anchor of anchors) {
        let entry = cornerButtons.get(anchor.anchorInput);
        if (!entry) {
          const button = doc.createElement('button');
          button.type = 'button';
          button.className = 'pws-corner';
          button.tabIndex = -1;
          button.setAttribute('aria-label', labelText);
          button.title = labelText;
          button.addEventListener('mousedown', (e) => {
            // Keep input focus intact when toggling the menu.
            e.preventDefault();
          });
          button.addEventListener('click', () => {
            const current = cornerButtons.get(anchor.anchorInput)?.anchor ?? anchor;
            if (!menu.hidden && openAnchor?.anchorInput === current.anchorInput) close();
            else void open(current);
          });
          cornerLayer.appendChild(button);
          entry = { button, anchor };
          cornerButtons.set(anchor.anchorInput, entry);
        } else {
          entry.anchor = anchor;
          entry.button.setAttribute('aria-label', labelText);
          entry.button.title = labelText;
        }
        positionCorner(anchor.anchorInput, entry.button);
      }

      if (openAnchor && !openAnchor.anchorInput.isConnected) close();
      unmountIfEmpty();
    },

    reposition() {
      for (const [input, entry] of cornerButtons) {
        if (!input.isConnected) {
          entry.button.remove();
          cornerButtons.delete(input);
        } else {
          positionCorner(input, entry.button);
        }
      }
      if (openAnchor) {
        if (!openAnchor.anchorInput.isConnected) close();
        else positionMenu(openAnchor);
      }
      unmountIfEmpty();
    },

    open,
    close,

    destroy() {
      close();
      doc.removeEventListener('mousedown', onOutsideClick, true);
      doc.removeEventListener('keydown', onEscape, true);
      visibilityObserver?.disconnect();
      for (const entry of cornerButtons.values()) entry.button.remove();
      cornerButtons.clear();
      host.remove();
      mounted = false;
    },
  };
}
