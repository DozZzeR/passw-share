// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/App';
import { mockApi, regularUser, reply, sessionRoutes } from './mock-api';
import { navLink } from './nav';

describe('Connect client panel', () => {
  it('shows the active server API URL, generates a 60s connect string, and auto-hides at expiresAt', async () => {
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

    await user.type(screen.getByLabelText('Current password'), 'my-password');
    await user.click(screen.getByRole('button', { name: 'Show QR code to connect (60 s)' }));
    const connectEl = await screen.findByTestId('connect-string');
    const expectedString = `passwshare://connect?api=${encodeURIComponent(expectedApi)}&code=${encodeURIComponent('connect-code-1234567890abcdef')}`;
    expect(connectEl).toHaveTextContent(expectedString);

    await user.click(screen.getByRole('button', { name: 'Copy connect string' }));
    expect(writeText).toHaveBeenCalledWith(expectedString);

    // Auto-hides strictly based on remaining time until expiresAt.
    act(() => {
      vi.advanceTimersByTime(56_000);
    });
    expect(screen.queryByTestId('connect-string')).not.toBeInTheDocument();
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
