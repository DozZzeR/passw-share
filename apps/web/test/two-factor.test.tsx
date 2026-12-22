// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/app/App';
import { fail, mockApi, regularUser, reply, sessionRoutes } from './mock-api';
import { navLink } from './nav';

describe('Two-factor sign-in', () => {
  it('asks for the code only after the password and keeps the password through a wrong code', async () => {
    let attempts = 0;
    const api = mockApi({
      ...sessionRoutes(regularUser),
      'GET /me': fail(401, 'AUTHENTICATION_FAILED'),
      'POST /auth/login': () => {
        attempts += 1;
        if (attempts === 1) return fail(403, 'TOTP_REQUIRED');
        return attempts === 2 ? fail(403, 'TOTP_INVALID') : reply({ user: regularUser });
      },
    });
    const user = userEvent.setup();
    render(<App />);
    await user.type(await screen.findByLabelText('Email'), 'dana@example.test');
    const password = screen.getByLabelText('Password');
    await user.type(password, 'a-long-password');
    expect(screen.queryByLabelText('Two-factor code')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await user.type(await screen.findByLabelText('Two-factor code'), '000000');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(/wrong or already used/)).toBeInTheDocument();
    expect(password).toHaveValue('a-long-password');
    expect(screen.getByLabelText('Two-factor code')).toHaveValue('');

    await user.type(screen.getByLabelText('Two-factor code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(api.callsTo('POST', '/auth/login')).toHaveLength(3));
    expect(api.callsTo('POST', '/auth/login').map((call) => (call.body as { code?: string }).code))
      .toEqual([undefined, '000000', '123456']);
  }, 15_000);

  it('enrolls with a QR code, shows recovery codes once and turns off', async () => {
    let enabled = false;
    const api = mockApi({
      ...sessionRoutes(regularUser),
      'GET /me/totp': () => reply({ enabled, recoveryCodesLeft: enabled ? 2 : 0 }),
      'POST /me/totp/setup': reply({ secret: 'ABCDEFGHIJKLMNOP', otpauthUri: 'otpauth://totp/x?secret=ABCDEFGHIJKLMNOP' }),
      'POST /me/totp/enable': () => {
        enabled = true;
        return reply({ recoveryCodes: ['aaaa-bbbb-cccc-dddd', 'eeee-ffff-gggg-hhhh'] });
      },
      'POST /me/totp/disable': () => {
        enabled = false;
        return reply(undefined, 204);
      },
    });
    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => expect(window.location.pathname).not.toBe('/'));
    await user.click(await waitFor(() => navLink('Two-factor sign-in')));

    await user.type(await screen.findByLabelText('Current password'), 'a-long-password');
    await user.click(screen.getByRole('button', { name: 'Set up' }));
    expect(await screen.findByRole('img', { name: /QR code/ })).toBeInTheDocument();
    expect(screen.getByTestId('totp-secret')).toHaveTextContent('ABCD EFGH IJKL MNOP');

    await user.type(screen.getByLabelText('Code from the app'), '123456');
    await user.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(await screen.findByText('aaaa-bbbb-cccc-dddd')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'I have saved them' }));
    expect(await screen.findByText(/Recovery codes left: 2/)).toBeInTheDocument();
    expect(screen.queryByText('aaaa-bbbb-cccc-dddd')).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Current password'), 'a-long-password');
    await user.type(screen.getByLabelText('Two-factor code'), '654321');
    await user.click(screen.getByRole('button', { name: 'Turn off' }));
    expect(await screen.findByRole('button', { name: 'Set up' })).toBeInTheDocument();
    expect(api.callsTo('POST', '/me/totp/disable')[0]?.body).toEqual({ password: 'a-long-password', code: '654321' });
  }, 20_000);
});
