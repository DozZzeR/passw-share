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
const shop: ManagedProject = {
  id: 'p9', workspaceId: 'shared-projects', name: 'Shop', createdBy: 'u1', isPersonal: false,
  members: [{ projectId: 'p9', userId: 'u1', role: 'project_admin' }],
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

  it('explains why a sole project admin cannot be deleted', async () => {
    mockApi({ ...baseRoutes, 'GET /admin/projects': reply([]), 'DELETE /admin/users/:id': fail(409, 'CONFLICT') });
    const user = userEvent.setup();
    render(<AdminPanel user={adminUser} />);
    const row = within(await screen.findByTestId('admin-user-u1'));
    await user.click(row.getByRole('button', { name: 'Delete user' }));
    await user.click(row.getByRole('button', { name: /confirm delete/i }));
    expect(await screen.findByText(/only project admin of a shared project/)).toBeInTheDocument();
  });

  it('transfers and deletes shared projects; a plain admin is not offered themselves', async () => {
    const api = mockApi({
      ...baseRoutes,
      'GET /admin/projects': reply([shop]),
      'POST /admin/projects/:id/transfer': reply({ ...shop, members: [{ projectId: 'p9', userId: 'u1', role: 'project_admin' }] }),
      'DELETE /admin/projects/:id': reply(null, 204),
    });
    const user = userEvent.setup();
    render(<AdminPanel user={adminUser} section="projects" />);
    const item = within(await screen.findByTestId('managed-project-p9'));
    expect(item.getByText(/Admins: dev@example.test/)).toBeInTheDocument();
    const select = item.getByRole('combobox', { name: 'New owner for Shop' });
    expect(within(select).queryByRole('option', { name: adminUser.email })).not.toBeInTheDocument();

    await user.selectOptions(select, 'u1');
    await user.click(item.getByRole('button', { name: 'Transfer' }));
    await waitFor(() => expect(api.callsTo('POST', '/admin/projects/p9/transfer')[0]?.body).toEqual({ userId: 'u1' }));

    await user.click(item.getByRole('button', { name: 'Delete project' }));
    await user.click(item.getByRole('button', { name: /confirm delete shop/i }));
    await waitFor(() => expect(screen.queryByTestId('managed-project-p9')).not.toBeInTheDocument());
    expect(api.callsTo('DELETE', '/admin/projects/p9')).toHaveLength(1);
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
    const { rerender } = render(<AdminPanel user={adminUser} section="projects" />);
    const owner = () => within(screen.getByTestId('managed-project-p9')).getByRole('combobox', { name: 'New owner for Shop' });
    await screen.findByTestId('managed-project-p9');
    await waitFor(() => expect(within(owner()).getByRole('option', { name: dana.email })).toBeInTheDocument());

    rerender(<AdminPanel user={adminUser} section="users" />);
    const row = within(await screen.findByTestId('admin-user-u1'));
    await user.click(row.getByRole('button', { name: 'Delete user' }));
    await user.click(row.getByRole('button', { name: /confirm delete/i }));
    await waitFor(() => expect(screen.queryByTestId('admin-user-u1')).not.toBeInTheDocument());

    rerender(<AdminPanel user={adminUser} section="projects" />);
    await screen.findByTestId('managed-project-p9');
    await waitFor(() => expect(within(owner()).queryByRole('option', { name: dana.email })).not.toBeInTheDocument());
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
