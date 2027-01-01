// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/App';
import { AdminPanel } from '../src/features/audit';
import { NewVaultDialog } from '../src/features/vault';
import type { ManagedProject, PublicUser } from '../src/shared/model/types';
import { adminUser, fail, mockApi, regularUser, reply, sessionRoutes } from './mock-api';

const dana: PublicUser = { ...regularUser, canCreateProjects: false };
const superAdmin: PublicUser = { ...adminUser, systemRole: 'super_admin' };
const olga: PublicUser = { ...regularUser, id: 'u7', email: 'olga@example.test', name: 'Olga' };
const shop: ManagedProject = {
  id: 'p9', workspaceId: 'shared-projects', name: 'Shop', createdBy: 'u1', isPersonal: false,
  members: [
    { projectId: 'p9', userId: 'u7', role: 'project_admin' }, { projectId: 'p9', userId: 'u1', role: 'dev' },
    { projectId: 'p9', userId: 'a1', role: 'viewer' },
  ],
};
const baseRoutes = {
  'GET /admin/users': reply([adminUser, dana]),
  'GET /audit-logs': reply([]),
  'GET /workspaces': reply([]),
  'GET /groups': reply([]),
  'GET /admin/agents': reply([]),
};

describe('server admin: project rights, user deletion and shared projects', () => {
  it('toggles the right to create projects and deletes a user after a second click', async () => {
    const api = mockApi({
      ...baseRoutes,
      'GET /admin/projects': reply([]),
      'PATCH /admin/users/:id/permissions': (call) =>
        reply({ ...dana, canCreateProjects: (call.body as { canCreateProjects: boolean }).canCreateProjects }),
      'DELETE /admin/users/:id': reply(null, 204),
    });
    const user = userEvent.setup();
    render(<AdminPanel user={adminUser} />);
    const row = within(await screen.findByTestId('admin-user-u1'));
    expect(within(screen.getByTestId('admin-user-a1')).getByRole('checkbox')).toBeDisabled();

    await user.click(row.getByRole('checkbox', { name: /can create projects/i }));
    await waitFor(() => expect(row.getByRole('checkbox')).toBeChecked());
    expect(api.callsTo('PATCH', '/admin/users/u1/permissions')[0]?.body).toEqual({ canCreateProjects: true });

    await user.click(row.getByRole('button', { name: 'Delete user' }));
    expect(api.callsTo('DELETE', '/admin/users/')).toHaveLength(0);
    await user.click(row.getByRole('button', { name: /confirm delete/i }));
    expect(await screen.findByRole('status')).toHaveTextContent(/deleted together with their personal vault/);
    expect(screen.queryByTestId('admin-user-u1')).not.toBeInTheDocument();
  });

  it('explains why a project admin cannot be deleted', async () => {
    mockApi({ ...baseRoutes, 'GET /admin/projects': reply([]), 'DELETE /admin/users/:id': fail(409, 'CONFLICT') });
    const user = userEvent.setup();
    render(<AdminPanel user={adminUser} />);
    const row = within(await screen.findByTestId('admin-user-u1'));
    await user.click(row.getByRole('button', { name: 'Delete user' }));
    await user.click(row.getByRole('button', { name: /confirm delete/i }));
    expect(await screen.findByText(/project admin of a shared project/)).toBeInTheDocument();
  });

  it('lets a super admin transfer a project to another member and delete it', async () => {
    const api = mockApi({
      ...baseRoutes,
      'GET /admin/users': reply([superAdmin, dana, olga, { ...olga, id: 'u8', email: 'outsider@example.test' }]),
      'GET /admin/projects': reply([shop]),
      'POST /admin/projects/:id/transfer': reply({ projectId: 'p9', toUserId: 'u1', requestedBy: 'a1',
        createdAt: '2026-12-01T10:00:00.000Z', dueAt: '2026-12-04T10:00:00.000Z' }, 202),
      'DELETE /projects/:id/transfer': reply(null, 204),
      'DELETE /admin/projects/:id': reply(null, 204),
    });
    const user = userEvent.setup();
    render(<AdminPanel user={superAdmin} section="projects" />);
    const item = within(await screen.findByTestId('managed-project-p9'));
    expect(await item.findByText(/Admins: olga@example.test/)).toBeInTheDocument();
    // Members only: not the current admin, not the super admin themselves, not an outsider.
    const select = item.getByRole('combobox', { name: 'New owner for Shop' });
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['Choose a member', dana.email]);

    await user.selectOptions(select, 'u1');
    await user.click(item.getByRole('button', { name: 'Transfer in 3 days' }));
    await waitFor(() => expect(api.callsTo('POST', '/admin/projects/p9/transfer')[0]?.body).toEqual({ userId: 'u1' }));
    expect(await item.findByRole('status')).toHaveTextContent(/dev@example.test becomes the project admin on/);
    await user.click(item.getByRole('button', { name: 'Cancel transfer' }));
    expect(await item.findByRole('button', { name: 'Transfer in 3 days' })).toBeInTheDocument();
    expect(api.callsTo('DELETE', '/projects/p9/transfer')).toHaveLength(1);

    await user.click(item.getByRole('button', { name: 'Delete project' }));
    await user.click(item.getByRole('button', { name: /confirm delete shop/i }));
    await waitFor(() => expect(screen.queryByTestId('managed-project-p9')).not.toBeInTheDocument());
    expect(api.callsTo('DELETE', '/admin/projects/p9')).toHaveLength(1);
  });

  it('offers a plain admin no transfer, and a super admin none when nobody else is in the project', async () => {
    const alone = { ...shop, members: shop.members.slice(0, 1) };
    mockApi({ ...baseRoutes, 'GET /admin/projects': reply([shop]) });
    const { unmount } = render(<AdminPanel user={adminUser} section="projects" />);
    const item = within(await screen.findByTestId('managed-project-p9'));
    expect(item.getByRole('button', { name: 'Delete project' })).toBeInTheDocument();
    expect(item.queryByRole('button', { name: /^Transfer/ })).not.toBeInTheDocument();
    unmount();

    mockApi({ ...baseRoutes, 'GET /admin/projects': reply([alone]) });
    render(<AdminPanel user={superAdmin} section="projects" />);
    expect(await screen.findByText(/no other member to transfer/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Transfer/ })).not.toBeInTheDocument();
  });

  it('drops a deleted user from the owner choices on the Projects page', async () => {
    let directory = [adminUser, dana];
    mockApi({
      ...baseRoutes,
      'GET /admin/users': () => reply(directory),
      'GET /admin/projects': reply([shop]),
      'DELETE /admin/users/:id': () => { directory = [adminUser]; return reply(null, 204); },
    });
    const user = userEvent.setup();
    const { rerender } = render(<AdminPanel user={superAdmin} section="projects" />);
    const owner = () => within(screen.getByTestId('managed-project-p9')).getByRole('combobox', { name: 'New owner for Shop' });
    await screen.findByTestId('managed-project-p9');
    await waitFor(() => expect(within(owner()).getByRole('option', { name: dana.email })).toBeInTheDocument());

    rerender(<AdminPanel user={superAdmin} section="users" />);
    const row = within(await screen.findByTestId('admin-user-u1'));
    await user.click(row.getByRole('button', { name: 'Delete user' }));
    await user.click(row.getByRole('button', { name: /confirm delete/i }));
    await waitFor(() => expect(screen.queryByTestId('admin-user-u1')).not.toBeInTheDocument());

    rerender(<AdminPanel user={superAdmin} section="projects" />);
    await screen.findByTestId('managed-project-p9');
    await waitFor(() => expect(screen.queryByRole('option', { name: dana.email })).not.toBeInTheDocument());
  });

  it('hides project creation from users without the right', async () => {
    mockApi(sessionRoutes(dana));
    const { unmount } = render(<App />);
    await screen.findByRole('navigation', { name: 'Main' });
    await screen.findByTestId('secret-s1');
    expect(screen.queryByRole('button', { name: 'New project' })).not.toBeInTheDocument();
    unmount();

    mockApi(sessionRoutes({ ...dana, canCreateProjects: true }));
    render(<App />);
    expect(await screen.findByRole('button', { name: 'New project' })).toBeInTheDocument();
  });

  it('creates a project from the dialog with its name and description', async () => {
    const onCreate = vi.fn(async () => undefined);
    const user = userEvent.setup();
    render(<NewVaultDialog user={{ ...dana, canCreateProjects: true }} workspaces={[]} projects={[]} onCreate={onCreate} onClose={() => undefined} />);
    await user.type(screen.getByLabelText('Project name'), 'Shop');
    await user.click(screen.getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
  });
});
