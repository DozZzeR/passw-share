// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initContentScript } from '../src/content/index.js';
import type { SendMessage } from '../src/content/overlay.js';
import { candidateDomains, normalizeDomain } from '../src/shared/url.js';
import type { ExtRequest, ExtResponse } from '../src/shared/types.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

function captureShadows() {
  const shadows: ShadowRoot[] = [];
  const original = HTMLElement.prototype.attachShadow;
  vi.spyOn(HTMLElement.prototype, 'attachShadow').mockImplementation(function (this: HTMLElement, init) {
    const root = original.call(this, init);
    shadows.push(root);
    return root;
  });
  return shadows;
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('content script hardening', () => {
  it('ignores a synthetic Alt+Shift+P from page scripts', async () => {
    document.body.innerHTML = '<form><input id="p" type="password" /></form>';
    const messages: ExtRequest[] = [];
    const send: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      messages.push(msg);
      return { ok: true, data: [] as T };
    };
    const controller = initContentScript(document, send);
    const input = document.getElementById('p') as HTMLInputElement;
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', code: 'KeyP', altKey: true, shiftKey: true, bubbles: true }));
    await tick();
    expect(messages).toEqual([]);
    controller.destroy();
  });

  it('locks the overlay host styles against page CSS', () => {
    document.body.innerHTML = '<input type="password" />';
    const controller = initContentScript(document, async <T,>() => ({ ok: true, data: [] as T }));
    const host = document.querySelector<HTMLElement>('[data-passwshare-host]')!;
    expect(host.style.getPropertyValue('opacity')).toBe('1');
    expect(host.style.getPropertyPriority('opacity')).toBe('important');
    expect(host.style.getPropertyPriority('visibility')).toBe('important');
    controller.destroy();
  });

  it('attaches to a password field that was hidden on load once it gets focus', async () => {
    document.body.innerHTML = '<form><input id="p" type="password" style="display:none" /></form>';
    const controller = initContentScript(document, async <T,>() => ({ ok: true, data: [] as T }));
    expect(document.querySelectorAll('[data-passwshare-host]')).toHaveLength(0);
    const input = document.getElementById('p') as HTMLInputElement;
    input.style.display = '';
    input.focus();
    expect(document.querySelectorAll('[data-passwshare-host]')).toHaveLength(1);
    controller.destroy();
  });

  it('refreshes the list instead of failing when the background forgot the menu (FILL_EXPIRED), without auto-filling', async () => {
    document.body.innerHTML = '<form><input id="u" type="text" /><input id="p" type="password" /></form>';
    const shadows = captureShadows();
    let listCalls = 0;
    const send: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      if (msg.type === 'GET_DOMAIN_CANDIDATES') {
        listCalls += 1;
        return { ok: true, data: [{ id: `fh_${listCalls}`, title: 'GitHub', username: 'dana' }] as T };
      }
      return { ok: false, error: 'FILL_EXPIRED' };
    };
    const controller = initContentScript(document, send);
    const shadow = shadows[0]!;
    shadow.querySelector<HTMLButtonElement>('.pws-trigger')!.click();
    await tick();
    shadow.querySelector<HTMLButtonElement>('.pws-item')!.click();
    await tick();
    expect(listCalls).toBe(2);
    expect(shadow.textContent).toContain('List refreshed');
    expect(shadow.querySelector('.pws-item')).not.toBeNull();
    expect((document.getElementById('p') as HTMLInputElement).value).toBe('');
    controller.destroy();
  });

  it('does not fill when the menu was closed while the reveal was in flight', async () => {
    document.body.innerHTML = '<form><input id="u" type="text" /><input id="p" type="password" /></form>';
    const shadows = captureShadows();
    let release: (() => void) | null = null;
    const send: SendMessage = async <T,>(msg: ExtRequest): Promise<ExtResponse<T>> => {
      if (msg.type === 'GET_DOMAIN_CANDIDATES') return { ok: true, data: [{ id: 'fh_1', title: 'GitHub' }] as T };
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { ok: true, data: { username: 'dana', password: 'late-secret' } as T };
    };
    const controller = initContentScript(document, send);
    const shadow = shadows[0]!;
    shadow.querySelector<HTMLButtonElement>('.pws-trigger')!.click();
    await tick();
    shadow.querySelector<HTMLButtonElement>('.pws-item')!.click();
    await tick();
    // Clicking the trigger again closes the menu.
    shadow.querySelector<HTMLButtonElement>('.pws-trigger')!.click();
    release!();
    await tick();
    expect((document.getElementById('p') as HTMLInputElement).value).toBe('');
    controller.destroy();
  });
});

describe('domain normalization', () => {
  it('reduces typed URLs and hosts to the bare domain the autofill lookup uses', () => {
    expect(normalizeDomain('https://www.GitHub.com/login?x=1')).toBe('github.com');
    expect(normalizeDomain('github.com:443')).toBe('github.com');
    expect(normalizeDomain(' Accounts.Example.com ')).toBe('accounts.example.com');
    expect(normalizeDomain('')).toBe('');
  });

  it('looks a www. page up under both hosts', () => {
    expect(candidateDomains('www.github.com')).toEqual(['www.github.com', 'github.com']);
    expect(candidateDomains('github.com')).toEqual(['github.com']);
  });
});
