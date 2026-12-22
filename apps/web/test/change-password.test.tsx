// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/app/App';
import { fail, mockApi, regularUser, reply, sessionRoutes } from './mock-api';
import { navLink } from './nav';

describe('Change password form', () => {
  it('checks the repeat locally, keeps the session on a wrong current password and reports success', async () => {
    let attempts = 0;
    const api = mockApi({
      ...sessionRoutes(regularUser),
      'POST /me/password': () => ((attempts += 1) === 1 ? fail(403, 'FORBIDDEN') : reply(undefined, 204)),
    });
    const user = userEvent.setup();
    render(<App />);
    // The shell redirects "/" to a vault once it loads; a click before that gets overridden.
    await waitFor(() => expect(window.location.pathname).not.toBe('/'));
    await user.click(await waitFor(() => navLink('Change password')));

    const current = await screen.findByLabelText('Current password');
    const next = screen.getByLabelText('New password');
    const repeat = screen.getByLabelText('Repeat new password');
    const submit = screen.getByRole('button', { name: 'Change password' });
    await user.type(current, 'old-password-123');
    await user.type(next, 'new-password-456');
    await user.type(repeat, 'new-password-457');
    await user.click(submit);
    expect(screen.getByText('The new passwords do not match.')).toBeInTheDocument();
    expect(api.callsTo('POST', '/me/password')).toHaveLength(0);

    await user.clear(repeat);
    await user.type(repeat, 'new-password-456');
    await user.click(submit);
    expect(await screen.findByText('Current password is incorrect.')).toBeInTheDocument();

    await user.click(submit);
    expect(await screen.findByText('Password changed.')).toBeInTheDocument();
    expect(current).toHaveValue('');
    expect(api.callsTo('POST', '/me/password')[1]?.body)
      .toEqual({ currentPassword: 'old-password-123', newPassword: 'new-password-456' });
  }, 15_000);
});
