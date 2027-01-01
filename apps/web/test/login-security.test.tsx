// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/app/App';
import { BackupForm } from '../../shared/BackupPanel.jsx';
import { ApiError } from '../src/shared/api/client';
import { describeError } from '../src/shared/model/errors';
import { adminUser, fail, mockApi, regularUser, reply, sessionRoutes } from './mock-api';
import { navLink } from './nav';

const lock = {
  userId: 'u9', name: 'Dan Dev', email: 'dan@example.test',
  lockedAt: '2026-11-22T10:00:00.000Z', lockedUntil: '2026-11-22T11:00:00.000Z',
};

describe('sign-in warnings', () => {
  it('names the account until dismissed', async () => {
    const api = mockApi({
      ...sessionRoutes(regularUser),
      'GET /me/login-locks': reply([lock, { ...lock, userId: regularUser.id, lockedAt: '2026-11-21T10:00:00.000Z' }]),
      'POST /me/login-locks/seen': { status: 204 },
    });
    const user = userEvent.setup();
    render(<App />);
    const notice = await screen.findByRole('status', { name: 'Sign-in warnings' });
    expect(notice).toHaveTextContent('Too many wrong passwords for Dan Dev (dan@example.test)');
    expect(notice).toHaveTextContent('Too many wrong passwords for your account');
    await user.click(within(notice).getByRole('button', { name: 'Got it' }));
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Sign-in warnings' })).not.toBeInTheDocument());
    expect(api.callsTo('POST', '/me/login-locks/seen')[0]?.body).toEqual({ lockedAt: lock.lockedAt });
  }, 20_000);

  it('says in hours how long sign-in stays closed', () => {
    expect(describeError(new ApiError(429, 'RATE_LIMITED', 86_400)).message).toBe('Too many requests. Retry in 24 h.');
    expect(describeError(new ApiError(429, 'RATE_LIMITED', 3_600)).message).toBe('Too many requests. Retry in 60 min.');
  });
});

describe('open invitations', () => {
  it('lists them with their author and revokes one', async () => {
    const api = mockApi({
      ...sessionRoutes(adminUser),
      'GET /admin/users': reply([adminUser]),
      'GET /auth/invitations': reply([{ id: 'i1', email: 'new@example.test', expiresAt: '2026-11-25T00:00:00.000Z', invitedByName: 'Sam Super' }]),
      'DELETE /auth/invitations/:id': { status: 204 },
    });
    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => expect(window.location.pathname).not.toBe('/'));
    await user.click(await waitFor(() => navLink('Users')));
    const list = await screen.findByRole('list', { name: 'Open invitations' });
    expect(list).toHaveTextContent('Invited by Sam Super');
    await user.click(within(list).getByRole('button', { name: 'Revoke invitation for new@example.test' }));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Open invitations' })).not.toBeInTheDocument());
    expect(api.callsTo('DELETE', '/auth/invitations/i1')).toHaveLength(1);
  }, 20_000);
});

describe('second factor outside sign-in', () => {
  it('the connect code asks for the password, then for a code', async () => {
    const api = mockApi({
      ...sessionRoutes(regularUser),
      'POST /auth/connect-codes': ({ body }) => {
        const { password, code } = body as { password: string; code?: string };
        if (password !== 'right') return fail(403, 'FORBIDDEN');
        if (code !== '123456') return fail(403, 'TOTP_REQUIRED');
        return reply({ code: 'connect-code-1234567890abcdef', expiresAt: new Date(Date.now() + 55_000).toISOString() }, 201);
      },
    });
    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => expect(window.location.pathname).not.toBe('/'));
    await user.click(await waitFor(() => navLink('Connected clients')));
    const submit = () => user.click(screen.getByRole('button', { name: 'Show QR code to connect (60 s)' }));
    await user.type(await screen.findByLabelText('Current password'), 'wrong');
    await submit();
    expect(await screen.findByText('Current password is incorrect.')).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Current password'));
    await user.type(screen.getByLabelText('Current password'), 'right');
    await submit();
    await user.type(await screen.findByLabelText('Two-factor code'), '123456');
    await submit();
    expect(await screen.findByRole('img', { name: 'QR code that signs the phone in' })).toBeInTheDocument();
    expect(screen.getByLabelText('Current password')).toHaveValue('');
    expect(api.callsTo('POST', '/auth/connect-codes')).toHaveLength(3);
  }, 20_000);

  it('a backup sends the code and explains a missing one', async () => {
    const sent: unknown[] = [];
    const run = async (_action: string, body: { code?: string }) => {
      sent.push(body);
      throw new ApiError(403, body.code ? 'TOTP_INVALID' : 'TOTP_REQUIRED');
    };
    const user = userEvent.setup();
    render(<BackupForm run={run} allowExport allowImport={false} onRestore={() => undefined} />);
    await user.type(screen.getByLabelText('Current account password'), 'account-password');
    await user.type(screen.getByLabelText('Backup passphrase'), 'a-long-passphrase');
    await user.click(screen.getByRole('button', { name: 'Download encrypted backup' }));
    expect(await screen.findByText('Two-factor sign-in is on: enter a code as well.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Two-factor code, if you use one'), '123456');
    await user.click(screen.getByRole('button', { name: 'Download encrypted backup' }));
    expect(await screen.findByText(/That code is wrong or already used/)).toBeInTheDocument();
    expect(sent).toEqual([{ password: 'account-password' }, { password: 'account-password', code: '123456' }]);
  }, 20_000);
});
