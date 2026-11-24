// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/app/App';
import { fail, mockApi, regularUser, reply, sampleGrant, sessionRoutes } from './mock-api';
import type { Route } from './mock-api';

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

  it('grants on a category created in this session, asserting its project', async () => {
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

  it('adds a project member', async () => {
    const { api, user } = await openSharing({
      'POST /projects/:id/members': reply({ projectId: 'p1', userId: 'u5', role: 'qa' }, 201),
    });
    await user.type(screen.getByLabelText('Member user ID'), 'u5');
    await user.selectOptions(screen.getByLabelText('Project role'), 'qa');
    await user.click(screen.getByRole('button', { name: 'Add member' }));

    expect(await screen.findByRole('list', { name: 'Added members' })).toHaveTextContent('u5 — qa');
    expect(api.callsTo('POST', '/projects/p1/members')[0]?.body).toEqual({ userId: 'u5', role: 'qa' });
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
    await user.click(within(await screen.findByTestId('secret-s1')).getByRole('button', { name: 'Move' }));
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
    await user.click(within(await screen.findByTestId('secret-s1')).getByRole('button', { name: 'Move' }));
    await user.selectOptions(screen.getByLabelText('Target project'), 'p2');
    await user.click(within(screen.getByRole('form', { name: 'Move secret' })).getByRole('button', { name: 'Move' }));

    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent('changed by someone else');
    expect(within(banner).getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(api.callsTo('POST', '/secrets/s1/move')).toHaveLength(1);
    expect(screen.getByTestId('secret-s1')).toBeInTheDocument();
  });
});
