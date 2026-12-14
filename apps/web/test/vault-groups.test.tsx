// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/app/App';
import { mockApi, regularUser, reply, sessionRoutes } from './mock-api';
import type { MockCall } from './mock-api';

interface Layout { version: number; sort: string; folders: { id: string; name: string; entries: string[] }[] }

function renderWithLayout(initial: Layout) {
  let saved = initial;
  const api = mockApi({
    ...sessionRoutes(regularUser),
    'GET /me/personal-layout': () => reply(saved),
    'PUT /me/personal-layout': (call: MockCall) => {
      saved = { ...(call.body as Layout), version: saved.version + 1 };
      return reply(saved);
    },
  });
  render(<App />);
  return { api, user: userEvent.setup(), saved: () => saved };
}

describe('Personal groups in the web vault', () => {
  it('shows groups as a tree with Unfiled last and folds a group', async () => {
    const { user } = renderWithLayout({ version: 1, sort: 'title-asc', folders: [{ id: 'f1', name: 'Code', entries: ['s1'] }] });
    const code = await screen.findByRole('region', { name: 'Code' });
    expect(within(code).getByTestId('secret-s1')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Unfiled' })).getByTestId('secret-s2')).toBeInTheDocument();
    await user.click(within(code).getByRole('button', { name: /Code/, expanded: true }));
    expect(within(code).queryByTestId('secret-s1')).not.toBeInTheDocument();
  });

  it('renames, reorders by keyboard and moves entries in edit mode, saving with the version', async () => {
    const { api, user, saved } = renderWithLayout({ version: 4, sort: 'title-asc', folders: [
      { id: 'f1', name: 'Code', entries: [] }, { id: 'f2', name: 'Cloud', entries: [] },
    ] });
    await user.click(await screen.findByRole('button', { name: 'Edit groups' }));
    await user.selectOptions(await screen.findByLabelText('Group of GitHub'), 'f1');
    await waitFor(() => expect(saved().folders[0]?.entries).toEqual(['s1']));
    expect((api.callsTo('PUT', '/me/personal-layout')[0]?.body as Layout).version).toBe(4);

    // ↓ on the handle of the last entry of a group moves it to the next group.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Move GitHub' })).toBeEnabled());
    screen.getByRole('button', { name: 'Move GitHub' }).focus();
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(saved().folders[1]?.entries).toEqual(['s1']));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Move group Cloud' })).toBeEnabled());
    screen.getByRole('button', { name: 'Move group Cloud' }).focus();
    await user.keyboard('{ArrowUp}');
    await waitFor(() => expect(saved().folders.map((f) => f.name)).toEqual(['Cloud', 'Code']));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Group Code actions' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Group Code actions' }));
    await user.click(screen.getByRole('button', { name: 'Rename' }));
    const input = screen.getByLabelText('Group name');
    await user.clear(input);
    await user.type(input, 'Dev{Enter}');
    await waitFor(() => expect(saved().folders[1]?.name).toBe('Dev'));
    // Groups never touch the secrets themselves.
    expect(api.callsTo('PATCH', '/secrets')).toHaveLength(0);
  });

  it('opens the encrypted backup in a dialog', async () => {
    const api = mockApi({ ...sessionRoutes(regularUser), 'GET /projects/:id/backup': reply({ export: true, import: true }) });
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Backup' }));
    expect(screen.getByRole('tab', { name: 'Restore' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download encrypted backup' })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Restore' }));
    expect(screen.getByRole('button', { name: 'Restore missing entries' })).toBeInTheDocument();
    expect(api.callsTo('POST', '/projects')).toHaveLength(0);
  });
});
