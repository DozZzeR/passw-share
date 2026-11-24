// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/app/App';
import { AdminPanel } from '../src/features/audit';
import { adminUser, auditEvents, mockApi, regularUser, reply, sessionRoutes } from './mock-api';
import type { MockCall } from './mock-api';

const adminPaths = ['/audit-logs', '/auth/invitations', '/admin/'];
const isAdminCall = (call: MockCall) => adminPaths.some((path) => call.path.startsWith(path));

describe('RBAC / admin isolation', () => {
  it('hides the admin tab from a regular user and sends no admin requests', async () => {
    const api = mockApi(sessionRoutes(regularUser));
    const user = userEvent.setup();
    render(<App />);
    await screen.findByTestId('secret-s1');

    const tabs = within(screen.getByRole('tablist'));
    expect(tabs.queryByRole('tab', { name: 'Admin' })).not.toBeInTheDocument();
    await user.click(tabs.getByRole('tab', { name: 'Sharing' }));
    await screen.findByRole('form', { name: 'Grant access' });
    await user.click(tabs.getByRole('tab', { name: 'Vault' }));
    await screen.findByTestId('secret-s1');

    expect(screen.queryByRole('region', { name: 'Audit log' })).not.toBeInTheDocument();
    expect(api.calls.filter(isAdminCall)).toEqual([]);
  });

  it('renders nothing (and fetches nothing) if AdminPanel is mounted for a non-admin', async () => {
    const api = mockApi({});
    const { container } = render(<AdminPanel user={regularUser} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container).toBeEmptyDOMElement();
    expect(api.calls).toEqual([]);
  });

  it('lets an admin read the audit log and issue a one-time invitation', async () => {
    const api = mockApi({
      ...sessionRoutes(adminUser),
      'GET /audit-logs': reply(auditEvents),
      'POST /auth/invitations': reply({ inviteToken: 'inv_once_abcdef0123456789', expiresAt: '2026-11-25T00:00:00.000Z' }, 201),
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('tab', { name: 'Admin' }));

    const log = await screen.findByRole('region', { name: 'Audit log' });
    expect(await within(log).findByText('secret.revealed')).toBeInTheDocument();
    expect(api.callsTo('GET', '/audit-logs')[0]?.search).toBe('?limit=200');

    await user.type(screen.getByLabelText('Invitee email'), 'new@example.test');
    await user.click(screen.getByRole('button', { name: 'Create invitation' }));
    expect(await screen.findByTestId('invite-token')).toHaveTextContent('inv_once_abcdef0123456789');
    expect(api.callsTo('POST', '/auth/invitations')[0]?.body).toEqual({ email: 'new@example.test' });

    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText('inv_once_abcdef0123456789')).not.toBeInTheDocument();
  });

  it('lets an admin change a user status', async () => {
    const api = mockApi({
      ...sessionRoutes(adminUser),
      'GET /audit-logs': reply([]),
      'PATCH /admin/users/:id/status': reply({ ...regularUser, status: 'disabled' }),
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('tab', { name: 'Admin' }));
    await user.type(await screen.findByLabelText('User ID'), 'u1');
    await user.click(screen.getByRole('button', { name: 'Update status' }));

    expect(await screen.findByText('dev@example.test is now disabled.')).toBeInTheDocument();
    await waitFor(() => expect(api.callsTo('PATCH', '/admin/users/u1/status')[0]?.body).toEqual({ status: 'disabled' }));
  });
});
