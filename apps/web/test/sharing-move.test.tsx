// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/app/App';
import { deferred, fail, mockApi, regularUser, reply, sampleGrant, sessionRoutes } from './mock-api';
import type { MockReply, Route } from './mock-api';

async function openSharing(overrides: Record<string, Route> = {}) {
  const api = mockApi({ ...sessionRoutes(regularUser), ...overrides });
  const user = userEvent.setup();
  render(<App />);
  await screen.findByTestId('secret-s1');
  await user.click(screen.getByRole('tab', { name: 'Sharing' }));
  await screen.findByRole('form', { name: 'Grant access' });
  await waitFor(() => expect(screen.getByLabelText('Project')).toHaveValue('p1'));
  return { api, user };
}

describe('Sharing & moves', () => {
  it('grants and revokes access', async () => {
    const { api, user } = await openSharing({
      'POST /grants': reply(sampleGrant, 201),
      'DELETE /grants/:id': reply({ revoked: true }),
    });
    await user.type(screen.getByLabelText('User ID'), 'u2');
    await user.click(screen.getByRole('button', { name: 'Grant' }));

    const item = await screen.findByTestId('grant-g1');
    expect(api.callsTo('POST', '/grants')[0]?.body).toEqual({
      targetType: 'project', targetId: 'p1', principalType: 'user', principalId: 'u2', level: 'read',
    });

    await user.click(within(item).getByRole('button', { name: 'Revoke' }));
    expect(await within(item).findByText('revoked')).toBeInTheDocument();
    const [revoke] = api.callsTo('DELETE', '/grants/g1');
    expect(revoke?.init.body).toBeUndefined();
    expect(revoke?.headers['Content-Type']).toBeUndefined();
  });

  it('loads persisted categories, members, and grants on project switch and handles partial 403', async () => {
    const slowP1Cats = deferred<MockReply>();
    const { api, user } = await openSharing({
      'GET /projects/:id/categories': (call) => call.path.includes('/p1/')
        ? slowP1Cats.promise
        : reply([{ id: 'c2', projectId: 'p2', name: 'Infra', slug: 'infra' }]),
      'GET /projects/:id/members': (call) => call.path.includes('/p2/')
        ? fail(403, 'FORBIDDEN')
        : reply([]),
      'GET /grants': (call) => new URLSearchParams(call.search).get('projectId') === 'p2'
        ? reply([{ ...sampleGrant, id: 'g9', targetId: 'p2' }])
        : reply([]),
    });

    // Switch to p2 while p1 categories are still in flight.
    await user.selectOptions(screen.getByLabelText('Project'), 'p2');
    expect(await screen.findByRole('list', { name: 'Created categories' })).toHaveTextContent('c2');
    expect(await screen.findByTestId('grant-g9')).toBeInTheDocument();
    expect(screen.getByText(/do not have permission to view project members/i)).toBeInTheDocument();

    // Resolving the stale p1 response must not overwrite p2's categories.
    slowP1Cats.resolve(reply([{ id: 'c-stale', projectId: 'p1', name: 'Stale', slug: 'stale' }]));
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(screen.getByRole('list', { name: 'Created categories' })).not.toHaveTextContent('c-stale');
    expect(api.callsTo('GET', '/grants').some((c) => c.search === '?projectId=p2')).toBe(true);
  });

  it('grants on a category created in this project, asserting its project', async () => {
    const { api, user } = await openSharing({
      'POST /projects/:id/categories': reply({ id: 'c1', projectId: 'p1', name: 'DB', slug: 'db' }, 201),
      'POST /grants': (call) => reply({ ...sampleGrant, id: 'g2', ...(call.body as object) }, 201),
    });
    await user.type(screen.getByLabelText('Category name'), 'DB');
    await user.click(screen.getByRole('button', { name: 'Create category' }));
    expect(await screen.findByRole('list', { name: 'Created categories' })).toHaveTextContent('c1');
    expect(api.callsTo('POST', '/projects/p1/categories')[0]?.body).toEqual({ name: 'DB' });

    await user.selectOptions(screen.getByLabelText('Target type'), 'category');
    await user.type(screen.getByLabelText('Target category ID'), 'c1');
    await user.selectOptions(screen.getByLabelText('Principal type'), 'project_role');
    await user.type(screen.getByLabelText(/Project role \(/), 'p1:dev');
    await user.selectOptions(screen.getByLabelText('Level'), 'write');
    await user.click(screen.getByRole('button', { name: 'Grant' }));

    await screen.findByTestId('grant-g2');
    expect(api.callsTo('POST', '/grants')[0]?.body).toEqual({
      targetType: 'category', targetId: 'c1', projectId: 'p1', principalType: 'project_role', principalId: 'p1:dev', level: 'write',
    });
  });

  it('adds and removes team project members and surfaces 409 for the last project_admin', async () => {
    const { api, user } = await openSharing({
      'GET /projects/:id/members': (call) => call.path.includes('/p2/')
        ? reply([{ projectId: 'p2', userId: 'u1', role: 'project_admin' }])
        : reply([]),
      'POST /projects/:id/members': reply({ projectId: 'p2', userId: 'u5', role: 'qa' }, 201),
      'DELETE /projects/:id/members/:userId': (call) => call.path.endsWith('/u1')
        ? fail(409, 'CONFLICT')
        : { status: 204 },
    });

    // Personal vault p1 hides team member controls; switch to team project p2.
    expect(screen.getByText(/Personal vault projects do not have team members/i)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Project'), 'p2');
    await screen.findByTestId('member-u1');

    await user.type(screen.getByLabelText('Member user ID'), 'u5');
    await user.selectOptions(screen.getByLabelText('Project role'), 'qa');
    await user.click(screen.getByRole('button', { name: 'Add member' }));
    expect(await screen.findByTestId('member-u5')).toHaveTextContent('u5 — qa');
    expect(api.callsTo('POST', '/projects/p2/members')[0]?.body).toEqual({ userId: 'u5', role: 'qa' });

    // Remove u5 -> 204 removes from list
    await user.click(within(screen.getByTestId('member-u5')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByTestId('member-u5')).not.toBeInTheDocument());
    expect(api.callsTo('DELETE', '/projects/p2/members/u5')).toHaveLength(1);

    // Removing sole project_admin u1 -> 409 error banner, member stays
    await user.click(within(screen.getByTestId('member-u1')).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByTestId('member-u1')).toBeInTheDocument();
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
    const card = within(await screen.findByTestId('secret-s1'));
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
    const card = within(await screen.findByTestId('secret-s1'));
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
