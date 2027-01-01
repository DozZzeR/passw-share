// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/app/App';
import { deferred, fail, mockApi, projects, regularUser, reply, sampleGrant, secretsByProject, sessionRoutes } from './mock-api';
import type { MockReply, Route } from './mock-api';
import { navLink, openSecret, vaultTab } from './nav';

const teamGrant = { ...sampleGrant, targetId: 'p2' };

type Tab = 'Members' | 'Access' | 'Settings';

/** Opens a shared vault from the sidebar and one of its administration tabs. */
async function openVaultTab(user: ReturnType<typeof userEvent.setup>, vault: string, tab: Tab) {
  await user.click(await waitFor(() => navLink(vault)));
  await user.click(await waitFor(() => vaultTab(tab)));
}

async function openSharing(overrides: Record<string, Route> = {}, tab: Tab = 'Access') {
  const api = mockApi({ ...sessionRoutes(regularUser), ...overrides });
  const user = userEvent.setup();
  render(<App />);
  await screen.findByTestId('secret-s1');
  await openVaultTab(user, 'Team Apollo', tab);
  return { api, user };
}

/** My Vault is private: it offers no Members / Access / Settings tabs. */
async function expectPersonalVaultHasNoSharing(user: ReturnType<typeof userEvent.setup>) {
  await user.click(navLink('My Vault'));
  await screen.findByRole('heading', { name: 'My Vault' });
  expect(screen.queryByRole('navigation', { name: 'Project sections' })).not.toBeInTheDocument();
  expect(screen.queryByRole('form', { name: 'Grant access' })).not.toBeInTheDocument();
}

describe('Sharing & moves', () => {
  it('grants and revokes access on a shared project and blocks sharing on personal vaults', async () => {
    const { api, user } = await openSharing({
      'POST /grants': reply(teamGrant, 201),
      'DELETE /grants/:id': reply({ revoked: true }),
      'GET /projects/:id/access': reply({
        projectId: 'p2',
        members: [{
          userId: 'u2', name: 'Bob Dev', email: 'bob@example.test', role: 'dev',
          effectiveLevel: 'read',
          sources: [{ kind: 'direct', scope: 'project', targetId: 'p2', level: 'read', grantId: 'g1', label: 'Direct user grant' }],
        }],
      }),
    });
    await user.type(screen.getByLabelText('User ID'), 'u2');
    await user.click(screen.getByRole('button', { name: 'Grant' }));

    const item = await screen.findByTestId('grant-g1');
    expect(api.callsTo('POST', '/grants')[0]?.body).toEqual({
      targetType: 'project', targetId: 'p2', principalType: 'user', principalId: 'u2', level: 'read',
    });
    expect(await screen.findByTestId('effective-u2')).toHaveTextContent('effective: read');
    expect(screen.getByTestId('effective-u2')).toHaveTextContent('Direct user grant');

    await user.click(within(item).getByRole('button', { name: 'Revoke' }));
    expect(await within(item).findByText('revoked')).toBeInTheDocument();
    const [revoke] = api.callsTo('DELETE', '/grants/g1');
    expect(revoke?.init.body).toBeUndefined();
    expect(revoke?.headers['Content-Type']).toBeUndefined();

    await expectPersonalVaultHasNoSharing(user);
  });

  it('loads persisted categories, members, and grants on project switch and handles partial 403', async () => {
    const slowP2Cats = deferred<MockReply>();
    const p3 = { id: 'p3', workspaceId: 'w2', name: 'Team Helios', createdBy: 'u1', isPersonal: false };
    const { api, user } = await openSharing({
      'GET /projects': reply([...projects, p3]),
      'GET /projects/:id/categories': (call) => call.path.includes('/p2/')
        ? slowP2Cats.promise
        : reply([{ id: 'c3', projectId: 'p3', name: 'Infra', slug: 'infra' }]),
      'GET /projects/:id/members': (call) => call.path.includes('/p3/')
        ? fail(403, 'FORBIDDEN')
        : reply([]),
      'GET /grants': (call) => new URLSearchParams(call.search).get('projectId') === 'p3'
        ? reply([{ ...sampleGrant, id: 'g9', targetId: 'p3' }])
        : reply([]),
    });

    // Switch to p3 while p2 categories are still in flight.
    await openVaultTab(user, 'Team Helios', 'Access');
    expect(await screen.findByTestId('grant-g9')).toBeInTheDocument();
    await user.click(vaultTab('Settings'));
    expect(await screen.findByRole('list', { name: 'Created categories' })).toHaveTextContent('Infra');
    await user.click(vaultTab('Members'));
    expect(await screen.findByText(/do not have permission to view project members/i)).toBeInTheDocument();
    await user.click(vaultTab('Settings'));
    await screen.findByRole('list', { name: 'Created categories' });

    // Resolving the stale p2 response must not overwrite p3's categories.
    slowP2Cats.resolve(reply([{ id: 'c-stale', projectId: 'p2', name: 'Stale', slug: 'stale' }]));
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(screen.getByRole('list', { name: 'Created categories' })).not.toHaveTextContent('c-stale');
    expect(api.callsTo('GET', '/grants').some((c) => c.search === '?projectId=p3')).toBe(true);
  });

  it('grants on a category created in this project, asserting its project', async () => {
    const created: unknown[] = [];
    const category = { id: 'c1', projectId: 'p2', name: 'DB', slug: 'db' };
    const { api, user } = await openSharing({
      'GET /projects/:id/categories': () => reply(created),
      'POST /projects/:id/categories': () => { created.push(category); return reply(category, 201); },
      'POST /grants': (call) => reply({ ...teamGrant, id: 'g2', ...(call.body as object) }, 201),
    }, 'Settings');
    await user.type(screen.getByLabelText('Category name'), 'DB');
    await user.click(screen.getByRole('button', { name: 'Create category' }));
    expect(await screen.findByRole('list', { name: 'Created categories' })).toHaveTextContent('db');
    expect(api.callsTo('POST', '/projects/p2/categories')[0]?.body).toEqual({ name: 'DB' });

    await user.click(vaultTab('Access'));
    await screen.findByRole('form', { name: 'Grant access' });

    await user.selectOptions(screen.getByLabelText('Target type'), 'category');
    await user.selectOptions(await screen.findByLabelText('Category'), 'c1');
    await user.selectOptions(screen.getByLabelText('Principal type'), 'project_role');
    await user.type(screen.getByLabelText(/Project role \(/), 'p2:dev');
    await user.selectOptions(screen.getByLabelText('Level'), 'write');
    await user.click(screen.getByRole('button', { name: 'Grant' }));

    await screen.findByTestId('grant-g2');
    expect(api.callsTo('POST', '/grants')[0]?.body).toEqual({
      targetType: 'category', targetId: 'c1', projectId: 'p2', principalType: 'project_role', principalId: 'p2:dev', level: 'write',
    });
  });

  it('adds and removes team project members (by email or user ID) and offers no removal of the project admin', async () => {
    const { api, user } = await openSharing({
      'GET /projects/:id/members': (call) => call.path.includes('/p2/')
        ? reply([{ projectId: 'p2', userId: 'u1', name: 'Dana Dev', email: 'dev@example.test', role: 'project_admin' }])
        : reply([]),
      'POST /projects/:id/members/check': reply({ userId: 'u5', name: 'Quinn QA', email: 'qa@example.test', invitedByName: 'Sam Super', invitedAt: '2026-12-01T10:00:00.000Z' }),
      'POST /projects/:id/members': reply({ projectId: 'p2', userId: 'u5', name: 'Quinn QA', email: 'qa@example.test', role: 'qa' }, 201),
      'DELETE /projects/:id/members/:userId': { status: 204 },
    }, 'Members');

    await screen.findByTestId('member-u1');

    await user.type(screen.getByLabelText('Member email or user ID'), 'qa@example.test');
    await user.selectOptions(screen.getByLabelText('Project role'), 'qa');
    await user.click(screen.getByRole('button', { name: 'Add member' }));
    const confirm = within(await screen.findByRole('group', { name: 'Confirm new member' }));
    expect(confirm.getByText(/Invited to this server by Sam Super/)).toBeInTheDocument();
    expect(api.callsTo('POST', '/projects/p2/members').map((call) => call.path)).toEqual(['/projects/p2/members/check']);
    await user.click(confirm.getByRole('button', { name: /^Add as/ }));
    const added = await screen.findByTestId('member-u5');
    expect(added).toHaveTextContent('Quinn QA');
    expect(added).toHaveTextContent('qa@example.test');
    expect(added).toHaveTextContent('qa');
    expect(api.callsTo('POST', '/projects/p2/members').map((call) => call.body)).toEqual([{ email: 'qa@example.test' }, { userId: 'u5', role: 'qa' }]);

    // Remove u5 -> 204 removes from list
    await user.click(within(screen.getByTestId('member-u5')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByTestId('member-u5')).not.toBeInTheDocument());
    expect(api.callsTo('DELETE', '/projects/p2/members/u5')).toHaveLength(1);

    expect(within(screen.getByTestId('member-u1')).queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(screen.getByText(/you are the only member/i)).toBeInTheDocument();

    await expectPersonalVaultHasNoSharing(user);
  });

  it('reloads the project with the new rights after handing it over', async () => {
    const { api, user } = await openSharing({
      'GET /projects/:id/members': reply([
        { projectId: 'p2', userId: 'u1', name: 'Dana Dev', email: 'dev@example.test', role: 'project_admin' },
        { projectId: 'p2', userId: 'u2', name: 'Bob Dev', email: 'bob@example.test', role: 'dev' },
      ]),
      'POST /projects/:id/transfer': { status: 204 },
    }, 'Members');
    const bob = within(await screen.findByTestId('member-u2'));
    const loads = () => api.callsTo('GET', '/projects').filter((call) => call.path === '/projects').length;
    const before = loads();
    await user.click(bob.getByRole('button', { name: 'Make project admin' }));
    await user.click(bob.getByRole('button', { name: 'Confirm transfer' }));
    await waitFor(() => expect(loads()).toBeGreaterThan(before));
    expect(api.callsTo('POST', '/projects/p2/transfer')[0]?.body).toEqual({ userId: 'u2' });
    // The page is rebuilt, so no half-finished confirmation is left behind.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Confirm transfer' })).not.toBeInTheDocument());
  });

  it('picks grant principals and secrets by name, and opens a secret preselected from its card', async () => {
    const shareable = {
      ...secretsByProject.p2![0]!,
      capabilities: { see: true, reveal: true, update: true, delete: true, move: true, copy: true, manageAccess: true },
    };
    const { api, user } = await openSharing({
      'GET /secrets': (call) => reply(new URLSearchParams(call.search).get('projectId') === 'p2'
        ? [shareable]
        : Object.values(secretsByProject).flat()),
      'GET /projects/:id/eligible-principals': reply({
        members: [{ id: 'u2', name: 'Bob Dev', email: 'bob@example.test', role: 'dev' }],
        roles: [{ id: 'p2:dev', role: 'dev', label: 'dev' }], agents: [],
      }),
      'POST /grants': (call) => reply({ ...teamGrant, id: 'g3', ...(call.body as object) }, 201),
    });
    const form = within(await screen.findByRole('form', { name: 'Grant access' }));
    await user.selectOptions(form.getByLabelText('Target type'), 'secret');
    await user.selectOptions(await form.findByLabelText('Secret'), 's9');
    expect(form.getByRole('option', { name: 'Staging DB (db.internal)' })).toBeInTheDocument();
    await user.selectOptions(form.getByLabelText('User'), 'u2');
    expect(form.getByRole('option', { name: 'Bob Dev (bob@example.test) — dev' })).toBeInTheDocument();
    await user.click(form.getByRole('button', { name: 'Grant' }));
    await screen.findByTestId('grant-g3');
    expect(api.callsTo('POST', '/grants')[0]?.body).toEqual({
      targetType: 'secret', targetId: 's9', projectId: 'p2', principalType: 'user', principalId: 'u2', level: 'read',
    });

    // The secret card's Share… link lands on the Access tab with that secret chosen.
    await user.click(vaultTab('Secrets'));
    const card = within(await openSecret('s9'));
    await user.click(card.getByRole('link', { name: 'Share…' }));
    expect(window.location.pathname).toBe('/projects/p2/access');
    expect(window.location.search).toBe('?secret=s9');
    const preset = within(await screen.findByRole('form', { name: 'Grant access' }));
    expect(preset.getByLabelText('Target type')).toHaveValue('secret');
    await waitFor(() => expect(preset.getByLabelText('Secret')).toHaveValue('s9'));
  });

  it('shows a new member by name even when the add response carries only the ID', async () => {
    let listed = [{ projectId: 'p2', userId: 'u1', name: 'Dana Dev', email: 'dev@example.test', role: 'project_admin' }];
    const { user } = await openSharing({
      'GET /projects/:id/members': () => reply(listed),
      'POST /projects/:id/members/check': reply({ userId: 'u5', name: 'Quinn QA', email: 'qa@example.test' }),
      'POST /projects/:id/members': () => {
        listed = [...listed, { projectId: 'p2', userId: 'u5', name: 'Quinn QA', email: 'qa@example.test', role: 'qa' }];
        return reply({ projectId: 'p2', userId: 'u5', role: 'qa' }, 201);
      },
    }, 'Members');
    await screen.findByTestId('member-u1');
    await user.type(screen.getByLabelText('Member email or user ID'), 'qa@example.test');
    await user.selectOptions(screen.getByLabelText('Project role'), 'qa');
    await user.click(screen.getByRole('button', { name: 'Add member' }));
    await user.click(await screen.findByRole('button', { name: /^Add as/ }));
    await waitFor(() => expect(screen.getByTestId('member-u5')).toHaveTextContent('Quinn QA'));
    expect(screen.getByTestId('member-u5')).toHaveTextContent('qa@example.test');
  });

  it('shows a forbidden error when the server refuses a grant', async () => {
    const { user } = await openSharing({ 'POST /grants': fail(403, 'FORBIDDEN') });
    await user.type(screen.getByLabelText('User ID'), 'u2');
    await user.click(screen.getByRole('button', { name: 'Grant' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You do not have permission to do this.');
  });

  it('moves a secret to another project with preserveSecretGrants', async () => {
    const api = mockApi({
      ...sessionRoutes(regularUser),
      'POST /secrets/:id/move': reply({ id: 's1', projectId: 'p2', title: 'GitHub', version: 4 }),
    });
    const user = userEvent.setup();
    render(<App />);
    // Move sits in the card's details, behind an explicit reveal.
    await screen.findByTestId('secret-s1');
    const card = within(await openSecret('s1'));
    await user.click(card.getByRole('button', { name: 'Reveal' }));
    await user.click(await card.findByRole('button', { name: 'Details' }));
    await user.click(card.getByRole('button', { name: 'Move' }));
    await user.selectOptions(screen.getByLabelText('Target project'), 'p2');
    await user.click(screen.getByLabelText(/Keep personal secret grants/));
    await user.click(within(screen.getByRole('form', { name: 'Move secret' })).getByRole('button', { name: 'Move' }));

    await waitFor(() => expect(screen.queryByTestId('secret-s1')).not.toBeInTheDocument());
    expect(api.callsTo('POST', '/secrets/s1/move')[0]?.body).toEqual({
      expectedVersion: 3, targetProjectId: 'p2', preserveSecretGrants: true,
    });
  });

  it('shows a conflict banner when a move hits 409', async () => {
    const api = mockApi({ ...sessionRoutes(regularUser), 'POST /secrets/:id/move': fail(409, 'VERSION_CONFLICT') });
    const user = userEvent.setup();
    render(<App />);
    // Move sits in the card's details, behind an explicit reveal.
    await screen.findByTestId('secret-s1');
    const card = within(await openSecret('s1'));
    await user.click(card.getByRole('button', { name: 'Reveal' }));
    await user.click(await card.findByRole('button', { name: 'Details' }));
    await user.click(card.getByRole('button', { name: 'Move' }));
    await user.selectOptions(screen.getByLabelText('Target project'), 'p2');
    await user.click(within(screen.getByRole('form', { name: 'Move secret' })).getByRole('button', { name: 'Move' }));

    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent('changed by someone else');
    expect(within(banner).getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(api.callsTo('POST', '/secrets/s1/move')).toHaveLength(1);
    expect(screen.getByTestId('secret-s1')).toBeInTheDocument();
  });
});
