// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { initContentScript } from '../src/content/index.js';
import type { SendMessage } from '../src/content/overlay.js';
import type { ExtRequest, ExtResponse } from '../src/shared/types.js';

describe('Content script closed Shadow DOM & explicit-only autofill', () => {
  it('mounts strictly in closed Shadow DOM, never autofills on load, and fills only on explicit click', async () => {
    document.body.innerHTML = `
      <form id="login-form">
        <input id="user" type="email" />
        <input id="pass" type="password" />
      </form>
    `;

    // Spy on attachShadow to capture the closed shadow root for test interaction while proving mode === 'closed'.
    let capturedShadow: ShadowRoot | null = null;
    const origAttach = HTMLElement.prototype.attachShadow;
    const spy = vi.spyOn(HTMLElement.prototype, 'attachShadow').mockImplementation(function (this: HTMLElement, init) {
      expect(init.mode).toBe('closed');
      capturedShadow = origAttach.call(this, init);
      return capturedShadow;
    });

    const messages: ExtRequest[] = [];
    const send: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      messages.push(msg);
      if (msg.type === 'GET_DOMAIN_CANDIDATES') {
        return { ok: true, data: [{ id: 's1', title: 'GitHub', username: 'dana' }] as T };
      }
      if (msg.type === 'REVEAL_FOR_FILL') {
        return { ok: true, data: { username: 'dana', password: 'filled-secret-value' } as T };
      }
      return { ok: false, error: 'UNEXPECTED' };
    };

    const controller = initContentScript(document, send);
    const host = document.querySelector<HTMLElement>('[data-passwshare-host]');
    expect(host).not.toBeNull();
    // Webpage scripts cannot read a closed shadow root.
    expect(host?.shadowRoot).toBeNull();
    expect(spy).toHaveBeenCalledWith({ mode: 'closed' });
    // Zero messages and zero autofill on page load!
    expect(messages).toEqual([]);
    expect((document.getElementById('pass') as HTMLInputElement).value).toBe('');

    const trigger = capturedShadow!.querySelector<HTMLButtonElement>('.pws-trigger')!;
    trigger.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(messages.map((m) => m.type)).toEqual(['GET_DOMAIN_CANDIDATES']);
    expect((document.getElementById('pass') as HTMLInputElement).value).toBe('');

    const inputEvents: string[] = [];
    document.getElementById('pass')!.addEventListener('input', () => inputEvents.push('input'));
    document.getElementById('pass')!.addEventListener('change', () => inputEvents.push('change'));

    const itemBtn = capturedShadow!.querySelector<HTMLButtonElement>('.pws-item')!;
    expect(itemBtn.textContent).toContain('GitHub');
    itemBtn.click();
    await new Promise((r) => setTimeout(r, 10));

    expect(messages.map((m) => m.type)).toEqual(['GET_DOMAIN_CANDIDATES', 'REVEAL_FOR_FILL']);
    expect((document.getElementById('user') as HTMLInputElement).value).toBe('dana');
    expect((document.getElementById('pass') as HTMLInputElement).value).toBe('filled-secret-value');
    expect(inputEvents).toEqual(['input', 'change']);
    controller.destroy();
  });

  it('aborts fill if the webpage detaches or hides the password field while REVEAL_FOR_FILL is in flight', async () => {
    document.body.innerHTML = `<form><input id="u" type="text" /><input id="p" type="password" /></form>`;
    let capturedShadow: ShadowRoot | null = null;
    const origAttach = HTMLElement.prototype.attachShadow;
    vi.spyOn(HTMLElement.prototype, 'attachShadow').mockImplementation(function (this: HTMLElement, init) {
      capturedShadow = origAttach.call(this, init);
      return capturedShadow;
    });

    let resolveReveal!: (res: ExtResponse<{ username: string; password: string }>) => void;
    const send: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      if (msg.type === 'GET_DOMAIN_CANDIDATES') {
        return { ok: true, data: [{ id: 's1', title: 'Bank', username: 'u' }] as T };
      }
      return new Promise((resolve) => {
        resolveReveal = resolve as typeof resolveReveal;
      });
    };

    const controller = initContentScript(document, send);
    capturedShadow!.querySelector<HTMLButtonElement>('.pws-trigger')!.click();
    await new Promise((r) => setTimeout(r, 10));
    capturedShadow!.querySelector<HTMLButtonElement>('.pws-item')!.click();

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
    let capturedShadow: ShadowRoot | null = null;
    const origAttach = HTMLElement.prototype.attachShadow;
    vi.spyOn(HTMLElement.prototype, 'attachShadow').mockImplementation(function (this: HTMLElement, init) {
      capturedShadow = origAttach.call(this, init);
      return capturedShadow;
    });

    const userInput = document.getElementById('u2') as HTMLInputElement;
    const pwdInput = document.getElementById('p2') as HTMLInputElement;
    // Malicious page script listens to username input event and turns the password field into plain text.
    userInput.addEventListener('input', () => {
      pwdInput.type = 'text';
    });

    const send: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      if (msg.type === 'GET_DOMAIN_CANDIDATES') {
        return { ok: true, data: [{ id: 's1', title: 'Site', username: 'alice' }] as T };
      }
      return { ok: true, data: { username: 'alice', password: 'must-not-leak' } as T };
    };

    const controller = initContentScript(document, send);
    capturedShadow!.querySelector<HTMLButtonElement>('.pws-trigger')!.click();
    await new Promise((r) => setTimeout(r, 10));
    capturedShadow!.querySelector<HTMLButtonElement>('.pws-item')!.click();
    await new Promise((r) => setTimeout(r, 10));

    expect(userInput.value).toBe('alice');
    expect(pwdInput.value).toBe('');
    controller.destroy();
  });

  it('keeps the trigger out of the page layout, the Tab order and the Enter key', async () => {
    document.body.innerHTML = `
      <form id="f"><div class="group"><input id="u3" type="text" /><input id="p3" type="password" /><button id="eye" type="button">eye</button></div></form>
    `;
    let capturedShadow: ShadowRoot | null = null;
    const origAttach = HTMLElement.prototype.attachShadow;
    vi.spyOn(HTMLElement.prototype, 'attachShadow').mockImplementation(function (this: HTMLElement, init) {
      capturedShadow = origAttach.call(this, init);
      return capturedShadow;
    });
    const messages: ExtRequest[] = [];
    const send: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      messages.push(msg);
      return { ok: true, data: [] as T };
    };

    const controller = initContentScript(document, send);
    const pwd = document.getElementById('p3') as HTMLInputElement;
    const host = document.querySelector<HTMLElement>('[data-passwshare-host]')!;
    // Not a sibling of the field: page selectors like `input + .eye` and grid/flex groups stay intact.
    expect(pwd.nextElementSibling?.id).toBe('eye');
    expect(host.parentElement).toBe(document.documentElement);
    expect(document.body.contains(host)).toBe(false);
    expect(capturedShadow!.querySelector<HTMLButtonElement>('.pws-trigger')!.tabIndex).toBe(-1);

    let submitted = 0;
    document.getElementById('f')!.addEventListener('submit', (event) => {
      event.preventDefault();
      submitted += 1;
    });
    pwd.focus();
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    pwd.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false);
    expect(messages).toEqual([]);

    controller.destroy();
    expect(document.querySelector('[data-passwshare-host]')).toBeNull();
    expect(submitted).toBe(0);
  });
});
