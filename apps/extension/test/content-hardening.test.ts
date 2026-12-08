// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initContentScript } from '../src/content/index.js';
import type { SendMessage } from '../src/content/overlay.js';
import type { ExtRequest, ExtResponse } from '../src/shared/types.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
const nativeAttachShadow = HTMLElement.prototype.attachShadow;

function captureShadow() {
  let shadow: ShadowRoot | null = null;
  vi.spyOn(HTMLElement.prototype, 'attachShadow').mockImplementation(function (this: HTMLElement, init) {
    shadow = nativeAttachShadow.call(this, init);
    return shadow;
  });
  return () => shadow!;
}

function sender(reveal: (msg: ExtRequest) => Promise<ExtResponse<unknown>>, log: ExtRequest[] = []): SendMessage {
  let lists = 0;
  return (async (msg: ExtRequest) => {
    log.push(msg);
    if (msg.type === 'CHECK_DOMAIN_CANDIDATES') return { ok: true, data: { hasCandidates: true, count: 1 } };
    if (msg.type === 'GET_DOMAIN_CANDIDATES') {
      lists += 1;
      return { ok: true, data: [{ id: `fh_${lists}`, title: 'GitHub', username: 'dana' }] };
    }
    return reveal(msg);
  }) as SendMessage;
}

const loginForm = '<form><input id="u" type="email" /><input id="p" type="password" /></form>';

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('content script hardening', () => {
  it('ignores a synthetic Alt+Shift+P from page scripts', async () => {
    document.body.innerHTML = loginForm;
    const log: ExtRequest[] = [];
    const controller = initContentScript(document, sender(async () => ({ ok: false, error: 'UNEXPECTED' }), log));
    await tick();
    const input = document.getElementById('p') as HTMLInputElement;
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', code: 'KeyP', altKey: true, shiftKey: true, bubbles: true }));
    await tick();
    expect(log.map((m) => m.type)).not.toContain('GET_DOMAIN_CANDIDATES');
    controller.destroy();
  });

  it('locks the portal host styles against page CSS', async () => {
    document.body.innerHTML = loginForm;
    const controller = initContentScript(document, sender(async () => ({ ok: false, error: 'UNEXPECTED' })));
    await tick();
    const host = document.querySelector<HTMLElement>('[data-passwshare-host]')!;
    expect(host.style.getPropertyValue('opacity')).toBe('1');
    expect(host.style.getPropertyPriority('opacity')).toBe('important');
    expect(host.style.getPropertyPriority('visibility')).toBe('important');
    controller.destroy();
  });

  it('refreshes the list instead of failing when the background forgot the menu (FILL_EXPIRED), without auto-filling', async () => {
    document.body.innerHTML = loginForm;
    const shadow = captureShadow();
    const log: ExtRequest[] = [];
    const controller = initContentScript(document, sender(async () => ({ ok: false, error: 'FILL_EXPIRED' }), log));
    await tick();
    shadow().querySelector<HTMLButtonElement>('.pws-corner')!.click();
    await tick();
    shadow().querySelector<HTMLButtonElement>('.pws-item')!.click();
    await tick();
    expect(log.filter((m) => m.type === 'GET_DOMAIN_CANDIDATES')).toHaveLength(2);
    expect(shadow().textContent).toContain('List refreshed');
    expect(shadow().querySelector('.pws-item')).not.toBeNull();
    expect((document.getElementById('p') as HTMLInputElement).value).toBe('');
    controller.destroy();
  });

  it('does not fill when the menu was closed while the reveal was in flight', async () => {
    document.body.innerHTML = loginForm;
    const shadow = captureShadow();
    let release: (() => void) | null = null;
    const controller = initContentScript(document, sender(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { ok: true, data: { username: 'dana', password: 'late-secret' } };
    }));
    await tick();
    shadow().querySelector<HTMLButtonElement>('.pws-corner')!.click();
    await tick();
    shadow().querySelector<HTMLButtonElement>('.pws-item')!.click();
    await tick();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    release!();
    await tick();
    expect((document.getElementById('p') as HTMLInputElement).value).toBe('');
    controller.destroy();
  });
});
