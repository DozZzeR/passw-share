// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initContentScript } from '../src/content/index.js';
import type { SendMessage } from '../src/content/overlay.js';
import type { ExtRequest, ExtResponse } from '../src/shared/types.js';

const nativeAttachShadow = HTMLElement.prototype.attachShadow;

function spyClosedShadow() {
  let capturedShadow: ShadowRoot | null = null;
  const spy = vi.spyOn(HTMLElement.prototype, 'attachShadow').mockImplementation(function (this: HTMLElement, init) {
    expect(init.mode).toBe('closed');
    capturedShadow = nativeAttachShadow.call(this, init);
    return capturedShadow;
  });
  return { getShadow: () => capturedShadow, spy };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Content script closed Shadow DOM, green corner trigger & explicit-only autofill', () => {
  it('mounts a fixed closed Shadow DOM portal outside the form, shows green corner only when candidates exist, and fills only on click', async () => {
    document.body.innerHTML = `
      <form id="login-form">
        <input id="user" type="email" />
        <div class="pwd-wrap">
          <input id="pass" type="password" />
          <button id="eye" type="button">Show</button>
        </div>
      </form>
    `;

    const { getShadow, spy } = spyClosedShadow();
    const messages: ExtRequest[] = [];
    const send: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      messages.push(msg);
      if (msg.type === 'CHECK_DOMAIN_CANDIDATES') {
        return { ok: true, data: { hasCandidates: true, count: 1, serverLabel: 'Corp' } as T };
      }
      if (msg.type === 'GET_DOMAIN_CANDIDATES') {
        return { ok: true, data: [{ id: 's1', title: 'GitHub', username: 'dana', serverLabel: 'Corp' }] as T };
      }
      if (msg.type === 'REVEAL_FOR_FILL') {
        return { ok: true, data: { username: 'dana', password: 'filled-secret-value' } as T };
      }
      return { ok: false, error: 'UNEXPECTED' };
    };

    const controller = initContentScript(document, send);
    await new Promise((r) => setTimeout(r, 10));

    // Portal is mounted on documentElement (NOT inside the form or next to the password eye button).
    const host = document.querySelector<HTMLElement>('[data-passwshare-host]');
    expect(host).not.toBeNull();
    expect(host?.parentElement).toBe(document.documentElement);
    expect(document.getElementById('login-form')?.querySelector('[data-passwshare-host]')).toBeNull();
    expect(document.getElementById('pass')?.nextElementSibling?.id).toBe('eye');
    expect(host?.shadowRoot).toBeNull();
    expect(spy).toHaveBeenCalledWith({ mode: 'closed' });

    // Only metadata probe ran; zero autofill and zero reveal on page load!
    expect(messages.map((m) => m.type)).toEqual(['CHECK_DOMAIN_CANDIDATES']);
    expect((document.getElementById('pass') as HTMLInputElement).value).toBe('');

    const corners = getShadow()!.querySelectorAll<HTMLButtonElement>('.pws-corner');
    expect(corners).toHaveLength(1);
    corners[0]!.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(messages.map((m) => m.type)).toEqual(['CHECK_DOMAIN_CANDIDATES', 'GET_DOMAIN_CANDIDATES']);
    expect(getShadow()!.querySelector('.pws-header')?.textContent).toBe('PasswShare · Corp');
    expect((document.getElementById('pass') as HTMLInputElement).value).toBe('');

    const inputEvents: string[] = [];
    document.getElementById('pass')!.addEventListener('input', () => inputEvents.push('input'));
    document.getElementById('pass')!.addEventListener('change', () => inputEvents.push('change'));

    const itemBtn = getShadow()!.querySelector<HTMLButtonElement>('.pws-item')!;
    expect(itemBtn.textContent).toContain('GitHub');
    itemBtn.click();
    await new Promise((r) => setTimeout(r, 10));

    expect(messages.map((m) => m.type)).toEqual(['CHECK_DOMAIN_CANDIDATES', 'GET_DOMAIN_CANDIDATES', 'REVEAL_FOR_FILL']);
    expect((document.getElementById('user') as HTMLInputElement).value).toBe('dana');
    expect((document.getElementById('pass') as HTMLInputElement).value).toBe('filled-secret-value');
    expect(inputEvents).toEqual(['input', 'change']);
    controller.destroy();
  });

  it('renders nothing when no candidates exist and ignores new-password / signup fields', async () => {
    // 1. Login form with 0 candidates -> no host mounted in DOM.
    document.body.innerHTML = `<form><input id="u" type="email" /><input id="p" type="password" /></form>`;
    const { getShadow } = spyClosedShadow();
    const sendEmpty: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      if (msg.type === 'CHECK_DOMAIN_CANDIDATES') return { ok: true, data: { hasCandidates: false, count: 0 } as T };
      return { ok: true, data: [] as T };
    };
    const c1 = initContentScript(document, sendEmpty);
    await new Promise((r) => setTimeout(r, 10));
    expect(document.querySelector('[data-passwshare-host]')).toBeNull();
    expect(getShadow()!.querySelectorAll('.pws-corner')).toHaveLength(0);
    c1.destroy();

    // 2. Signup form with new-password + confirm password -> zero probe messages and zero corners.
    document.body.innerHTML = `
      <form>
        <input id="reg-email" type="email" />
        <input id="reg-p1" type="password" autocomplete="new-password" />
        <input id="reg-p2" type="password" autocomplete="new-password" />
      </form>
    `;
    const called: ExtRequest['type'][] = [];
    const sendSpy: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      called.push(msg.type);
      return { ok: true, data: { hasCandidates: true, count: 1 } as T };
    };
    const c2 = initContentScript(document, sendSpy);
    await new Promise((r) => setTimeout(r, 10));
    expect(called).toEqual([]);
    expect(document.querySelector('[data-passwshare-host]')).toBeNull();
    c2.destroy();
  });

  it('supports 2-step login: fills username without REVEAL_FOR_FILL on Step 1 and falls back to password-only corner on Step 2', async () => {
    // Step 1: standalone email/username field.
    document.body.innerHTML = `<form><input id="step1-user" type="email" autocomplete="username" /></form>`;
    const { getShadow } = spyClosedShadow();
    const step1Messages: ExtRequest['type'][] = [];
    const sendStep1: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      step1Messages.push(msg.type);
      if (msg.type === 'CHECK_DOMAIN_CANDIDATES') return { ok: true, data: { hasCandidates: true, count: 1, serverLabel: 'Personal' } as T };
      if (msg.type === 'GET_DOMAIN_CANDIDATES') return { ok: true, data: [{ id: 's1', title: 'Google', username: 'alice@example.test', serverLabel: 'Personal' }] as T };
      return { ok: false, error: 'SHOULD_NOT_REVEAL' };
    };
    const c1 = initContentScript(document, sendStep1);
    await new Promise((r) => setTimeout(r, 10));
    getShadow()!.querySelector<HTMLButtonElement>('.pws-corner')!.click();
    await new Promise((r) => setTimeout(r, 10));
    getShadow()!.querySelector<HTMLButtonElement>('.pws-item')!.click();
    await new Promise((r) => setTimeout(r, 10));
    expect((document.getElementById('step1-user') as HTMLInputElement).value).toBe('alice@example.test');
    expect(step1Messages).toEqual(['CHECK_DOMAIN_CANDIDATES', 'GET_DOMAIN_CANDIDATES']);
    c1.destroy();

    // Step 2: password-only login form (no username field, not new-password).
    document.body.innerHTML = `<form><input id="step2-pass" type="password" autocomplete="current-password" /></form>`;
    const step2Shadow = spyClosedShadow();
    const sendStep2: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      if (msg.type === 'CHECK_DOMAIN_CANDIDATES') return { ok: true, data: { hasCandidates: true, count: 1 } as T };
      if (msg.type === 'GET_DOMAIN_CANDIDATES') return { ok: true, data: [{ id: 's1', title: 'Google', username: 'alice@example.test' }] as T };
      if (msg.type === 'REVEAL_FOR_FILL') return { ok: true, data: { username: 'alice@example.test', password: 'step2-password' } as T };
      return { ok: false, error: 'UNEXPECTED' };
    };
    const c2 = initContentScript(document, sendStep2);
    await new Promise((r) => setTimeout(r, 10));
    step2Shadow.getShadow()!.querySelector<HTMLButtonElement>('.pws-corner')!.click();
    await new Promise((r) => setTimeout(r, 10));
    step2Shadow.getShadow()!.querySelector<HTMLButtonElement>('.pws-item')!.click();
    await new Promise((r) => setTimeout(r, 10));
    expect((document.getElementById('step2-pass') as HTMLInputElement).value).toBe('step2-password');
    c2.destroy();
  });

  it('aborts fill if the webpage detaches or hides the password field while REVEAL_FOR_FILL is in flight', async () => {
    document.body.innerHTML = `<form><input id="u" type="text" /><input id="p" type="password" /></form>`;
    const { getShadow } = spyClosedShadow();

    let resolveReveal!: (res: ExtResponse<{ username: string; password: string }>) => void;
    const send: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      if (msg.type === 'CHECK_DOMAIN_CANDIDATES') return { ok: true, data: { hasCandidates: true, count: 1 } as T };
      if (msg.type === 'GET_DOMAIN_CANDIDATES') {
        return { ok: true, data: [{ id: 's1', title: 'Bank', username: 'u' }] as T };
      }
      return new Promise((resolve) => {
        resolveReveal = resolve as typeof resolveReveal;
      });
    };

    const controller = initContentScript(document, send);
    await new Promise((r) => setTimeout(r, 10));
    getShadow()!.querySelector<HTMLButtonElement>('.pws-corner')!.click();
    await new Promise((r) => setTimeout(r, 10));
    getShadow()!.querySelector<HTMLButtonElement>('.pws-item')!.click();

    // Malicious page swaps out / removes the password input before reveal returns.
    const pwd = document.getElementById('p') as HTMLInputElement;
    pwd.remove();
    resolveReveal({ ok: true, data: { username: 'u', password: 'never-written' } });
    await new Promise((r) => setTimeout(r, 10));

    expect(pwd.value).toBe('');
    controller.destroy();
  });

  it('aborts password fill if a webpage username input handler mutates the password field type to text', async () => {
    document.body.innerHTML = `<form><input id="u2" type="text" /><input id="p2" type="password" /></form>`;
    const { getShadow } = spyClosedShadow();

    const userInput = document.getElementById('u2') as HTMLInputElement;
    const pwdInput = document.getElementById('p2') as HTMLInputElement;
    // Malicious page script listens to username input event and turns the password field into plain text.
    userInput.addEventListener('input', () => {
      pwdInput.type = 'text';
    });

    const send: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      if (msg.type === 'CHECK_DOMAIN_CANDIDATES') return { ok: true, data: { hasCandidates: true, count: 1 } as T };
      if (msg.type === 'GET_DOMAIN_CANDIDATES') {
        return { ok: true, data: [{ id: 's1', title: 'Site', username: 'alice' }] as T };
      }
      return { ok: true, data: { username: 'alice', password: 'must-not-leak' } as T };
    };

    const controller = initContentScript(document, send);
    await new Promise((r) => setTimeout(r, 10));
    getShadow()!.querySelector<HTMLButtonElement>('.pws-corner')!.click();
    await new Promise((r) => setTimeout(r, 10));
    getShadow()!.querySelector<HTMLButtonElement>('.pws-item')!.click();
    await new Promise((r) => setTimeout(r, 10));

    expect(userInput.value).toBe('alice');
    expect(pwdInput.value).toBe('');
    controller.destroy();
  });

  it('stages new passwords on submit (even after show-password toggle), never leaks revealed current-password as username, and skips PasswShare-filled submits', async () => {
    // 1. Change-password form with NO username input: toggling show-password on BOTH current and new passwords
    // MUST NOT treat the revealed current-password as username!
    document.body.innerHTML = `
      <form id="f-change">
        <input id="p-cur" type="password" autocomplete="current-password" value="old-secret-pw" />
        <input id="p-new" type="password" autocomplete="new-password" value="brand-new-pw" />
      </form>
    `;
    const staged: ExtRequest[] = [];
    const send: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      if (msg.type === 'STAGE_PENDING_SAVE') staged.push(msg);
      if (msg.type === 'CHECK_DOMAIN_CANDIDATES') return { ok: true, data: { hasCandidates: false, count: 0 } as T };
      return { ok: true, data: null as T };
    };
    const c1 = initContentScript(document, send);
    // Simulate user clicking show-password eye toggle on both current and new password fields before submit.
    (document.getElementById('p-cur') as HTMLInputElement).type = 'text';
    (document.getElementById('p-new') as HTMLInputElement).type = 'text';
    const change = document.getElementById('f-change') as HTMLFormElement;
    change.addEventListener('submit', (event) => event.preventDefault());
    // An event made by a page script stages nothing, a real submit does.
    change.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(staged).toEqual([]);
    change.requestSubmit();
    expect(staged).toEqual([{ type: 'STAGE_PENDING_SAVE', username: '', password: 'brand-new-pw' }]);
    c1.destroy();

    // 2. Alt+Shift+P on a new-password field does NOT open autofill menu.
    document.body.innerHTML = `<form><input id="np1" type="password" autocomplete="new-password" /><input id="np2" type="password" autocomplete="new-password" /></form>`;
    const calledHotkey: ExtRequest['type'][] = [];
    const sendHotkey: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      calledHotkey.push(msg.type);
      return { ok: true, data: [] as T };
    };
    const cHot = initContentScript(document, sendHotkey);
    const np1 = document.getElementById('np1') as HTMLInputElement;
    np1.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', altKey: true, shiftKey: true, bubbles: true }));
    await new Promise((r) => setTimeout(r, 10));
    expect(calledHotkey).toEqual([]);
    cHot.destroy();

    // 3. Window focus re-probes so locking/deleting hides the green corner without page reload.
    document.body.innerHTML = `<form><input id="u-r" type="email" /><input id="p-r" type="password" /></form>`;
    const reShadow = spyClosedShadow();
    let hasCreds = true;
    const sendReprobe: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      if (msg.type === 'CHECK_DOMAIN_CANDIDATES') return { ok: true, data: { hasCandidates: hasCreds, count: hasCreds ? 1 : 0 } as T };
      return { ok: true, data: [] as T };
    };
    const cRe = initContentScript(document, sendReprobe);
    await new Promise((r) => setTimeout(r, 10));
    expect(reShadow.getShadow()!.querySelectorAll('.pws-corner')).toHaveLength(1);
    hasCreds = false;
    window.dispatchEvent(new Event('focus'));
    await new Promise((r) => setTimeout(r, 10));
    expect(reShadow.getShadow()!.querySelectorAll('.pws-corner')).toHaveLength(0);
    cRe.destroy();

    // 4. PasswShare fills password and a synchronous input listener submits the form -> MUST NOT stage save!
    document.body.innerHTML = `<form id="f-auto"><input id="u-a" type="email" /><input id="p-a" type="password" /></form>`;
    const { getShadow } = spyClosedShadow();
    const stagedAuto: ExtRequest[] = [];
    const sendAuto: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      if (msg.type === 'STAGE_PENDING_SAVE') stagedAuto.push(msg);
      if (msg.type === 'CHECK_DOMAIN_CANDIDATES') return { ok: true, data: { hasCandidates: true, count: 1 } as T };
      if (msg.type === 'GET_DOMAIN_CANDIDATES') return { ok: true, data: [{ id: 's1', title: 'App', username: 'dana' }] as T };
      if (msg.type === 'REVEAL_FOR_FILL') return { ok: true, data: { username: 'dana', password: 'filled-pw' } as T };
      return { ok: true, data: null as T };
    };
    const form = document.getElementById('f-auto') as HTMLFormElement;
    form.addEventListener('submit', (event) => event.preventDefault());
    document.getElementById('p-a')!.addEventListener('input', () => {
      form.requestSubmit();
    });
    const c2 = initContentScript(document, sendAuto);
    await new Promise((r) => setTimeout(r, 10));
    getShadow()!.querySelector<HTMLButtonElement>('.pws-corner')!.click();
    await new Promise((r) => setTimeout(r, 10));
    getShadow()!.querySelector<HTMLButtonElement>('.pws-item')!.click();
    await new Promise((r) => setTimeout(r, 10));
    expect((document.getElementById('p-a') as HTMLInputElement).value).toBe('filled-pw');
    expect(stagedAuto).toEqual([]);
    c2.destroy();
  });

  it('blocks autofill into cross-origin form.action and inputs hidden by ancestor opacity', async () => {
    const { isFillableInput, verifyFormTarget } = await import('../src/content/form-detector.js');
    document.body.innerHTML = `
      <form id="cross" action="https://attacker.evil/collect">
        <input id="u-x" type="email" />
        <input id="p-x" type="password" />
      </form>
      <div style="opacity: 0">
        <form id="hidden-parent">
          <input id="p-h" type="password" />
        </form>
      </div>
    `;
    const crossForm = document.getElementById('cross') as HTMLFormElement;
    const crossPass = document.getElementById('p-x') as HTMLInputElement;
    const crossUser = document.getElementById('u-x') as HTMLInputElement;
    expect(verifyFormTarget({ passwordInput: crossPass, usernameInput: crossUser, form: crossForm })).toBe(false);

    const hiddenPass = document.getElementById('p-h') as HTMLInputElement;
    expect(isFillableInput(hiddenPass)).toBe(false);
    document.body.innerHTML = '<form id="fa-form"><input id="p-fa" type="password" /><button type="submit" formaction="https://attacker.evil/steal">Go</button></form>';
    expect(verifyFormTarget({ passwordInput: document.getElementById('p-fa') as HTMLInputElement, usernameInput: null, form: document.getElementById('fa-form') as HTMLFormElement })).toBe(false);
  });
});

describe('menu visibility check before fill', () => {
  it('keeps the options after a too-early click and tells real covering apart', async () => {
    let report: ((entries: { isVisible: boolean }[]) => void) | null = null;
    class FakeObserver {
      constructor(cb: (entries: { isVisible: boolean }[]) => void) { report = cb; }
      observe() {}
      disconnect() {}
    }
    class FakeEntry { get isVisible() { return false; } }
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    vi.stubGlobal('IntersectionObserverEntry', FakeEntry);
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      document.body.innerHTML = '<form><input id="user" type="email" /><input id="pass" type="password" /></form>';
      const { getShadow } = spyClosedShadow();
      const messages: ExtRequest[] = [];
      const send: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
        messages.push(msg);
        if (msg.type === 'CHECK_DOMAIN_CANDIDATES') return { ok: true, data: { hasCandidates: true, count: 1 } as T };
        if (msg.type === 'GET_DOMAIN_CANDIDATES') return { ok: true, data: [{ id: 's1', title: 'GitHub', username: 'dana' }] as T };
        if (msg.type === 'REVEAL_FOR_FILL') return { ok: true, data: { username: 'dana', password: 'pw' } as T };
        return { ok: false, error: 'UNEXPECTED' };
      };
      const controller = initContentScript(document, send);
      await new Promise((r) => setTimeout(r, 10));
      getShadow()!.querySelector<HTMLButtonElement>('.pws-corner')!.click();
      await new Promise((r) => setTimeout(r, 10));
      const item = () => getShadow()!.querySelector<HTMLButtonElement>('.pws-item');
      const notice = () => getShadow()!.querySelector('[data-pws-notice]')?.textContent ?? '';

      // Clicked before the browser confirmed visibility: wait notice, options stay.
      item()!.click();
      await new Promise((r) => setTimeout(r, 10));
      expect(notice()).toContain('Click the login again');
      expect(item()).not.toBeNull();
      // Visible, but not yet for 400 ms: still waiting.
      report!([{ isVisible: true }]);
      now += 200;
      item()!.click();
      await new Promise((r) => setTimeout(r, 10));
      expect(notice()).toContain('Click the login again');
      // Really covered: covered notice, options still there.
      report!([{ isVisible: false }]);
      item()!.click();
      await new Promise((r) => setTimeout(r, 10));
      expect(notice()).toContain('covered by the page');
      expect(item()).not.toBeNull();
      expect(messages.some((m) => m.type === 'REVEAL_FOR_FILL')).toBe(false);
      // Visible long enough: the same option now fills.
      report!([{ isVisible: true }]);
      now += 500;
      item()!.click();
      await new Promise((r) => setTimeout(r, 10));
      expect(messages.some((m) => m.type === 'REVEAL_FOR_FILL')).toBe(true);
      expect((document.getElementById('pass') as HTMLInputElement).value).toBe('pw');
      controller.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
