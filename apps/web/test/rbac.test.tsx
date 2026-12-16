// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/app/App';
import { AdminPanel } from '../src/features/audit';
import type { PublicUser } from '../src/shared/model/types';
import { adminUser, auditEvents, mockApi, projects, regularUser, reply, sessionRoutes } from './mock-api';
import type { MockCall } from './mock-api';
import { navLink, openSecret, vaultTab } from './nav';

const adminPaths = ['/audit-logs', '/auth/invitations', '/admin/'];
const isAdminCall = (call: MockCall) => adminPaths.some((path) => call.path.startsWith(path));

const invitedUser: PublicUser = {
  id: 'u3', email: 'inv@example.test', name: 'Ivy Invited', systemRole: 'user', status: 'invited',
};
const otherAdmin: PublicUser = {
  id: 'a2', email: 'boss@example.test', name: 'Bob Super', systemRole: 'super_admin', status: 'active',
};

describe('RBAC / admin isolation', () => {
  it('hides server administration from a regular user and sends no admin requests', async () => {
    const api = mockApi(sessionRoutes(regularUser));
    const user = userEvent.setup();
    render(<App />);
    await screen.findByTestId('secret-s1');

    const nav = within(screen.getByRole('navigation', { name: 'Main' }));
    expect(nav.queryByText('Server administration')).not.toBeInTheDocument();
    expect(nav.queryByRole('link', { name: 'Audit log' })).not.toBeInTheDocument();
    await user.click(await waitFor(() => navLink('Team Apollo')));
    await user.click(await waitFor(() => vaultTab('Access')));
    await screen.findByRole('form', { name: 'Grant access' });
    await user.click(vaultTab('Secrets'));
    await screen.findByTestId('secret-s9');

    // A typed admin URL does not open the admin pages either.
    window.history.pushState(null, '', '/admin/audit');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await waitFor(() => expect(window.location.pathname).not.toBe('/admin/audit'));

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

  it('lets an admin read/filter the audit log and issue a one-time invitation', async () => {
    const api = mockApi({
      ...sessionRoutes(adminUser),
      'GET /admin/users': reply([adminUser, regularUser]),
      'GET /audit-logs': reply([
        ...auditEvents,
        {
          id: 'e2', occurredAt: '2026-11-22T09:05:00.000Z', actorId: 'a1', action: 'group.created',
          targetType: 'group', targetId: 'grp1', meta: {},
        },
        {
          id: 'e3', occurredAt: '2026-11-22T09:10:00.000Z', actorId: 'a1', action: 'project.member_added',
          targetType: 'project', targetId: 'p2', meta: { userId: 'u1', role: 'dev' },
        },
      ]),
      'GET /admin/projects': reply([{ ...projects[1], members: [] }]),
      'POST /auth/invitations': reply({ inviteToken: 'inv_once_abcdef0123456789', expiresAt: '2026-11-25T00:00:00.000Z' }, 201),
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await waitFor(() => navLink('Audit log')));

    const log = await screen.findByRole('region', { name: 'Audit log' });
    expect(await within(log).findByText('secret.revealed')).toBeInTheDocument();
    expect(within(log).getByText(/Filtering latest 200 loaded events/i)).toBeInTheDocument();
    expect(api.callsTo('GET', '/audit-logs')[0]?.search).toBe('?limit=200');

    // People and projects read by name, not by ID.
    const added = within(log).getByText('project.member_added').closest('tr') as HTMLElement;
    await waitFor(() => expect(added).toHaveTextContent('Ada Admin (admin@example.test)'));
    expect(added).toHaveTextContent('project: Team Apollo');
    expect(added).toHaveTextContent(`userId=${regularUser.name} (${regularUser.email})`);

    await user.type(within(log).getByLabelText('Filter by action'), 'group');
    expect(within(log).queryByText('secret.revealed')).not.toBeInTheDocument();
    expect(within(log).getByText('group.created')).toBeInTheDocument();

    await user.click(navLink('Users'));
    await user.type(await screen.findByLabelText('Invitee email'), 'new@example.test');
    await user.click(screen.getByRole('button', { name: 'Create invitation' }));
    expect(await screen.findByTestId('invite-token')).toHaveTextContent('inv_once_abcdef0123456789');
    expect(api.callsTo('POST', '/auth/invitations')[0]?.body).toEqual({ email: 'new@example.test' });

    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText('inv_once_abcdef0123456789')).not.toBeInTheDocument();
  });

  it('lists directory users with role/self guards, explicit invited actions, and lets admin manage workspaces & groups', async () => {
    const api = mockApi({
      ...sessionRoutes(adminUser),
      'GET /admin/users': reply([adminUser, otherAdmin, regularUser, invitedUser]),
      'GET /admin/projects': reply([]),
      'GET /audit-logs': reply([]),
      'PATCH /admin/users/:id/status': (call) => {
        const targetId = call.path.split('/')[3] ?? '';
        const base = targetId === 'u3' ? invitedUser : regularUser;
        return reply({ ...base, status: (call.body as { status: PublicUser['status'] }).status });
      },
      'POST /workspaces': reply({ id: 'w9', kind: 'client', name: 'Globex' }, 201),
      'POST /groups': reply({ id: 'grp2', name: 'Security', memberUserIds: [] }, 201),
      'POST /groups/:id/members': reply({ id: 'grp1', name: 'DevOps', memberUserIds: ['u1', 'u2'] }),
      'DELETE /groups/:id/members/:userId': reply({ id: 'grp1', name: 'DevOps', memberUserIds: ['u2'] }),
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await waitFor(() => navLink('Users')));

    // Self (a1) and higher/peer admin (a2) buttons are disabled for regular admin,
    // and manual User ID submission is blocked by the same guard without calling PATCH.
    expect(within(await screen.findByTestId('admin-user-a1')).getByRole('button', { name: 'Disable' })).toBeDisabled();
    expect(within(screen.getByTestId('admin-user-a2')).getByRole('button', { name: 'Disable' })).toBeDisabled();
    await user.type(screen.getByLabelText('User ID'), 'a2');
    await user.click(screen.getByRole('button', { name: 'Update status' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/cannot change/i);
    expect(api.callsTo('PATCH', '/admin/users')).toHaveLength(0);

    // Invited user u3 has explicit Activate and Disable buttons.
    const invitedRow = screen.getByTestId('admin-user-u3');
    expect(within(invitedRow).getByRole('button', { name: 'Activate' })).toBeEnabled();
    expect(within(invitedRow).getByRole('button', { name: 'Disable' })).toBeEnabled();

    await user.click(within(screen.getByTestId('admin-user-u1')).getByRole('button', { name: 'Disable' }));
    expect(await screen.findByText('dev@example.test is now disabled.')).toBeInTheDocument();
    await waitFor(() => expect(api.callsTo('PATCH', '/admin/users/u1/status')[0]?.body).toEqual({ status: 'disabled' }));

    // Create workspace
    await user.click(navLink('Projects'));
    await user.type(await screen.findByLabelText('Workspace name'), 'Globex');
    await user.selectOptions(screen.getByLabelText('Workspace kind'), 'client');
    await user.click(screen.getByRole('button', { name: 'Create workspace' }));
    expect(await screen.findByTestId('workspace-w9')).toHaveTextContent('Globex');
    expect(api.callsTo('POST', '/workspaces')[0]?.body).toEqual({ name: 'Globex', kind: 'client' });

    // Create group & add/remove member (DELETE returns updated Group)
    await user.click(navLink('Groups'));
    await user.type(await screen.findByLabelText('Group name'), 'Security');
    await user.click(screen.getByRole('button', { name: 'Create group' }));
    expect(await screen.findByTestId('group-grp2')).toHaveTextContent('Security');

    const devops = screen.getByTestId('group-grp1');
    await user.type(within(devops).getByLabelText('Add user ID to DevOps'), 'u2');
    await user.click(within(devops).getByRole('button', { name: 'Add to group' }));
    expect(await within(devops).findByText('u2')).toBeInTheDocument();

    await user.click(within(devops).getAllByRole('button', { name: 'Remove' })[0]!);
    await waitFor(() => expect(within(devops).queryByText('u1')).not.toBeInTheDocument());
    expect(api.callsTo('DELETE', '/groups/grp1/members/u1')).toHaveLength(1);
  });

  it('lets super_admin promote and demote user roles via PATCH /admin/users/:id/role', async () => {
    const api = mockApi({
      ...sessionRoutes(otherAdmin),
      'GET /admin/users': reply([otherAdmin, regularUser]),
      'GET /admin/projects': reply([]),
      'GET /audit-logs': reply([]),
      'PATCH /admin/users/:id/role': (call) => reply({
        ...regularUser,
        systemRole: (call.body as { systemRole: 'admin' | 'user' }).systemRole,
      }),
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await waitFor(() => navLink('Users')));

    const row = await screen.findByTestId('admin-user-u1');
    await user.click(within(row).getByRole('button', { name: 'Make admin' }));
    await waitFor(() => expect(within(screen.getByTestId('admin-user-u1')).getByRole('button', { name: 'Demote to user' })).toBeInTheDocument());
    expect(within(screen.getByTestId('admin-user-u1')).getByText('admin')).toBeInTheDocument();
    expect(api.callsTo('PATCH', '/admin/users/u1/role')[0]?.body).toEqual({ systemRole: 'admin' });

    await user.click(within(screen.getByTestId('admin-user-u1')).getByRole('button', { name: 'Demote to user' }));
    await waitFor(() => expect(within(screen.getByTestId('admin-user-u1')).getByRole('button', { name: 'Make admin' })).toBeInTheDocument());
    expect(api.callsTo('PATCH', '/admin/users/u1/role')[1]?.body).toEqual({ systemRole: 'user' });
  });

  it('hides secret actions and New secret button according to server-computed capabilities', async () => {
    mockApi({
      ...sessionRoutes(regularUser),
      'GET /projects': reply([
        {
          id: 'p2', workspaceId: 'w2', name: 'Team Apollo', createdBy: 'a1', isPersonal: false,
          capabilities: {
            view: true, settingsEdit: false, delete: false, membersRead: false, membersManage: false,
            accessManage: false, categoriesManage: false, secretsBrowse: true, secretsCreate: false,
          },
        },
      ]),
      'GET /secrets': reply([
        {
          id: 's-see', projectId: 'p2', title: 'Prod Cert', domain: 'prod.internal', username: 'ops', version: 1,
          effectiveAccess: 'see',
          capabilities: { see: true, reveal: false, update: false, delete: false, move: false, copy: false, manageAccess: false },
        },
        {
          id: 's-read', projectId: 'p2', title: 'Staging API', domain: 'stg.internal', username: 'app', version: 2,
          effectiveAccess: 'read',
          capabilities: { see: true, reveal: true, update: false, delete: false, move: false, copy: true, manageAccess: false },
        },
      ]),
    });
    const user = userEvent.setup();
    render(<App />);

    expect(within(await screen.findByTestId('secret-s-see')).getByText('See only')).toBeInTheDocument();
    const seeCard = within(await openSecret('s-see'));
    expect(seeCard.queryByRole('button', { name: 'Reveal' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New secret' })).not.toBeInTheDocument();

    const readCard = within(await openSecret('s-read'));
    await user.click(readCard.getByRole('button', { name: 'Reveal' }));
    await user.click(await readCard.findByRole('button', { name: 'Details' }));
    expect(readCard.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(readCard.queryByRole('button', { name: 'Move' })).not.toBeInTheDocument();
    expect(readCard.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(readCard.getByRole('button', { name: 'Copy to…' })).toBeInTheDocument();
  });
});
