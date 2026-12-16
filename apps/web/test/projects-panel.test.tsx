// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/app/App';
import { mockApi, projects, regularUser, reply, sessionRoutes } from './mock-api';
import type { MockCall } from './mock-api';
import { navLink } from './nav';

describe('Sidebar projects and project header', () => {
  it('names the personal vault "My Vault" and edits its description', async () => {
    const api = mockApi({
      ...sessionRoutes(regularUser),
      'PATCH /projects/:id': (call: MockCall) => reply({
        id: 'p1', workspaceId: 'w1', name: 'Personal', createdBy: 'u1', isPersonal: true, ...(call.body as object),
      }),
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('navigation', { name: 'Main' });
    await waitFor(() => expect(navLink('My Vault')).toHaveAttribute('aria-current', 'page'));
    expect(await screen.findByRole('heading', { name: 'My Vault' })).toBeInTheDocument();
    expect(screen.getByText(/Only you can see them/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Edit project' }));
    const form = screen.getByRole('form', { name: 'Edit project' });
    // A personal vault keeps its name; only the description is editable.
    expect(within(form).queryByLabelText('Project name')).not.toBeInTheDocument();
    await user.type(within(form).getByLabelText('Description'), 'Home and family');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Home and family')).toBeInTheDocument();
    expect(api.callsTo('PATCH', '/projects/p1')[0]?.body).toEqual({ description: 'Home and family' });
  });

  it('creates a project with a description from the New project dialog', async () => {
    const created: object[] = [];
    const api = mockApi({
      ...sessionRoutes({ ...regularUser, canCreateProjects: true }),
      'GET /projects': () => reply([...projects, ...created]),
      'POST /projects': (call: MockCall) => {
        const project = { id: 'p9', workspaceId: 'w2', createdBy: 'u1', isPersonal: false, ...(call.body as object) };
        created.push(project);
        return reply(project, 201);
      },
      'GET /projects/:id/members': reply([{ projectId: 'p9', userId: 'u1', role: 'project_admin' }]),
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'New project' }));
    await user.type(screen.getByLabelText('Project name'), 'Shop');
    await user.type(screen.getByLabelText('Description (optional)'), 'Store logins');
    await user.click(screen.getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(api.callsTo('POST', '/projects')[0]?.body).toEqual({ name: 'Shop', description: 'Store logins' }));
    expect(await screen.findByRole('heading', { name: 'Shop' })).toBeInTheDocument();
    expect(screen.getByText('Store logins')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Edit project' })).toBeInTheDocument();
    expect(navLink('Shop')).toHaveAttribute('aria-current', 'page');
  });
});
