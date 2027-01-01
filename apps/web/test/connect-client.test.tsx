// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/App';
import { mockApi, regularUser, reply, sessionRoutes } from './mock-api';
import { navLink } from './nav';

describe('Connect client panel', () => {
  it('shows the server address and a connect string without secrets, and a QR code that hides at expiresAt', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const expiresAt = new Date(Date.now() + 55_000).toISOString();
    mockApi({
      ...sessionRoutes(regularUser),
      'POST /auth/connect-codes': reply({ code: 'connect-code-1234567890abcdef', expiresAt }, 201),
    });

    const user = userEvent.setup();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    render(<App />);
    // The shell redirects "/" to a vault once it loads; a click before that gets overridden.
    await waitFor(() => expect(window.location.pathname).not.toBe('/'));
    await user.click(await waitFor(() => navLink('Connected clients')));

    const expectedApi = `${window.location.origin}/api`;
    expect(screen.getByTestId('connect-api-url')).toHaveTextContent(expectedApi);
    const downloadLink = screen.getByRole('link', { name: 'Download Chrome extension (.zip)' });
    expect(downloadLink).toHaveAttribute('href', '/downloads/passwshare-extension.zip');

    const expectedString = `passwshare://connect?api=${encodeURIComponent(expectedApi)}&email=${encodeURIComponent(regularUser.email)}`;
    expect(screen.getByTestId('connect-string')).toHaveTextContent(expectedString);

    await user.click(screen.getByRole('button', { name: 'Copy connect string' }));
    expect(writeText).toHaveBeenCalledWith(expectedString);

    await user.type(screen.getByLabelText('Current password'), 'my-password');
    await user.click(screen.getByRole('button', { name: 'Show QR code to connect (60 s)' }));
    expect(await screen.findByRole('img', { name: 'QR code that signs the phone in' })).toBeInTheDocument();
    // The code is only in the picture, never as text to copy.
    expect(document.body).not.toHaveTextContent('connect-code-1234567890abcdef');

    // Auto-hides strictly based on remaining time until expiresAt.
    act(() => {
      vi.advanceTimersByTime(56_000);
    });
    expect(screen.queryByRole('img', { name: 'QR code that signs the phone in' })).not.toBeInTheDocument();
  }, 15_000);

  it('offers the Android app only when the server really serves an APK', async () => {
    let published = false;
    mockApi(sessionRoutes(regularUser));
    const api = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (input !== '/downloads/passwshare.apk') return api(input, init);
      return new Response(null, {
        status: 200,
        headers: { 'content-type': published ? 'application/vnd.android.package-archive' : 'text/html' },
      });
    });
    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => expect(window.location.pathname).not.toBe('/'));
    await user.click(await waitFor(() => navLink('Connected clients')));
    await screen.findByTestId('connect-api-url');
    expect(screen.queryByRole('link', { name: 'Download Android app (.apk)' })).not.toBeInTheDocument();

    published = true;
    await user.click(navLink('Change password'));
    await user.click(navLink('Connected clients'));
    expect(await screen.findByRole('link', { name: 'Download Android app (.apk)' }))
      .toHaveAttribute('href', '/downloads/passwshare.apk');
  }, 15_000);
});
