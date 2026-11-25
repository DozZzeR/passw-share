import type { DomainCandidate, ExtRequest, ExtResponse, Id } from '../shared/types.js';
import { captureFormTarget, setInputValue, verifyFormTarget } from './form-detector.js';

export type SendMessage = <T = unknown>(message: ExtRequest) => Promise<ExtResponse<T>>;

export interface FillOverlay {
  host: HTMLElement;
  open(): Promise<void>;
  close(): void;
  destroy(): void;
}

const OVERLAY_STYLES = `
  :host { all: initial; display: inline-block; position: relative; font-family: system-ui, sans-serif; z-index: 2147483647; }
  .pws-trigger { cursor: pointer; font-size: 12px; padding: 2px 6px; border: 1px solid #334155; border-radius: 4px; background: #0f172a; color: #f8fafc; }
  .pws-menu { position: absolute; top: 100%; left: 0; min-width: 220px; margin-top: 4px; padding: 4px; background: #ffffff; color: #0f172a; border: 1px solid #cbd5e1; border-radius: 6px; box-shadow: 0 8px 24px rgba(15,23,42,0.18); }
  .pws-item { display: block; width: 100%; text-align: left; padding: 6px 8px; border: 0; background: transparent; cursor: pointer; border-radius: 4px; font-size: 13px; color: inherit; }
  .pws-item:hover { background: #e2e8f0; }
  .pws-meta { display: block; font-size: 11px; color: #475569; }
  .pws-status { margin: 4px 6px; font-size: 12px; color: #475569; }
`;

/**
 * Mounts the PasswShare fill trigger & dropdown strictly inside a `closed` Shadow DOM
 * so webpage scripts cannot read the menu DOM or candidate titles.
 * Never autofills on page load: password reveal happens ONLY on explicit user click of an entry.
 */
export function attachFillOverlay(
  doc: Document,
  passwordInput: HTMLInputElement,
  sendMessage: SendMessage,
): FillOverlay {
  const host = doc.createElement('span');
  host.setAttribute('data-passwshare-host', '1');
  const shadow = host.attachShadow({ mode: 'closed' });

  const style = doc.createElement('style');
  style.textContent = OVERLAY_STYLES;
  shadow.appendChild(style);

  const trigger = doc.createElement('button');
  trigger.type = 'button';
  trigger.className = 'pws-trigger';
  trigger.textContent = 'PasswShare';
  trigger.setAttribute('aria-label', 'PasswShare autofill');
  shadow.appendChild(trigger);

  const menu = doc.createElement('div');
  menu.className = 'pws-menu';
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  shadow.appendChild(menu);

  let openTicket = 0;

  const close = () => {
    openTicket += 1;
    menu.hidden = true;
    menu.textContent = '';
  };

  const renderStatus = (text: string) => {
    menu.textContent = '';
    const p = doc.createElement('p');
    p.className = 'pws-status';
    p.textContent = text;
    menu.appendChild(p);
  };

  const fillCandidate = async (secretId: Id) => {
    // Capture exact target inputs at the moment of explicit click and re-verify before writing.
    const target = captureFormTarget(passwordInput);
    if (!verifyFormTarget(target)) {
      close();
      return;
    }
    renderStatus('Revealing…');
    const response = await sendMessage<{ username: string; password: string }>({
      type: 'REVEAL_FOR_FILL',
      secretId,
    });
    if (!response.ok) {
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
  };

  const open = async () => {
    const mine = ++openTicket;
    menu.hidden = false;
    renderStatus('Loading…');
    const response = await sendMessage<DomainCandidate[]>({ type: 'GET_DOMAIN_CANDIDATES' });
    if (mine !== openTicket) return;
    if (!response.ok) {
      renderStatus(response.error === 'AUTHENTICATION_FAILED' ? 'Sign in via PasswShare popup.' : `Error: ${response.error}`);
      return;
    }
    if (response.data.length === 0) {
      renderStatus('No saved logins for this site.');
      return;
    }
    menu.textContent = '';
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
        void fillCandidate(item.id);
      });
      menu.appendChild(btn);
    }
  };

  trigger.addEventListener('click', () => {
    if (menu.hidden) void open();
    else close();
  });

  passwordInput.insertAdjacentElement('afterend', host);

  return {
    host,
    open,
    close,
    destroy() {
      close();
      host.remove();
    },
  };
}
