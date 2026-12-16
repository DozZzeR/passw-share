// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/App';
import { AUTO_HIDE_MS, CLIPBOARD_CLEAR_MS } from '../src/features/vault';
import type { SecretPayload } from '../src/shared/model/types';
import { deferred, fail, mockApi, regularUser, reply, secretsByProject, sessionRoutes } from './mock-api';
import type { MockReply, Route } from './mock-api';
import { navLink, openSecret } from './nav';

const row = openSecret;
const projectButton = navLink;

/** Reveal, then the card's (i): every filled field, with Edit, Move, Copy to… and Delete. */
async function openDetails(user: ReturnType<typeof userEvent.setup>, id: string) {
  const card = within(await row(id));
  await user.click(card.getByRole('button', { name: 'Reveal' }));
  await user.click(await card.findByRole('button', { name: 'Details' }));
  return card;
}

async function openEditor(user: ReturnType<typeof userEvent.setup>, id: string) {
  const card = await openDetails(user, id);
  await user.click(card.getByRole('button', { name: 'Edit' }));
  return screen.getByRole('form', { name: 'Edit secret' });
}

async function renderVault(overrides: Record<string, Route> = {}) {
  const api = mockApi({ ...sessionRoutes(regularUser), ...overrides });
  const user = userEvent.setup();
  render(<App />);
  await screen.findByTestId('secret-s1');
  return { api, user };
}

describe('Vault & explicit reveal', () => {
  it('lists metadata only and never calls /reveal on its own', async () => {
    const { api } = await renderVault();
    const github = await row('s1');
    expect(github).toHaveTextContent('GitHub');
    expect(github).toHaveTextContent('github.com');
    // The username stays hidden until the entry is revealed, like the password.
    expect(github).not.toHaveTextContent('dana');
    // A closed card has only the eye: details, edit and the rest need a reveal first.
    expect(within(github).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Back to list', 'Reveal']);
    expect(screen.queryByTestId('revealed-password')).not.toBeInTheDocument();
    expect(api.callsTo('POST', '/secrets')).toHaveLength(0);
    // Strict list schema: only non-empty params are sent.
    expect(api.callsTo('GET', '/secrets')[0]?.search).toBe('?projectId=p1');
  });

  it('reveals on click with a bodiless POST, then Hide wipes it from the DOM', async () => {
    const { api, user } = await renderVault();
    await user.click(within(await row('s1')).getByRole('button', { name: 'Reveal' }));

    expect(await screen.findByTestId('revealed-password')).toHaveTextContent('pw-for-s1');
    const reveals = api.callsTo('POST', '/secrets/');
    expect(reveals.map((call) => call.path)).toEqual(['/secrets/s1/reveal']);
    expect(reveals[0]?.init.body).toBeUndefined();
    expect(reveals[0]?.headers['Content-Type']).toBeUndefined();

    await user.click(screen.getByRole('button', { name: 'Hide' }));
    expect(screen.queryByTestId('revealed-password')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('pw-for-s1');
  });

  it('auto-hides after the timeout', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { user } = await renderVault();
    await user.click(within(await row('s1')).getByRole('button', { name: 'Reveal' }));
    await screen.findByTestId('revealed-password');

    act(() => {
      vi.advanceTimersByTime(AUTO_HIDE_MS - 1_000);
    });
    expect(screen.getByTestId('revealed-password')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.queryByTestId('revealed-password')).not.toBeInTheDocument();
  });

  it('wipes the password when switching project or revealing another secret', async () => {
    const { user } = await renderVault();
    await user.click(within(await row('s1')).getByRole('button', { name: 'Reveal' }));
    await screen.findByText('pw-for-s1');

    await user.click(within(await row('s2')).getByRole('button', { name: 'Reveal' }));
    expect(await screen.findByText('pw-for-s2')).toBeInTheDocument();
    expect(screen.queryByText('pw-for-s1')).not.toBeInTheDocument();

    await user.click(projectButton('Team Apollo'));
    await row('s9');
    expect(screen.queryByTestId('revealed-password')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('pw-for-s2');
  });

  it('drops a reveal response that arrives after a project switch', async () => {
    const pending = deferred<MockReply>();
    const { user } = await renderVault({ 'POST /secrets/:id/reveal': () => pending.promise });
    await user.click(within(await row('s1')).getByRole('button', { name: 'Reveal' }));
    await user.click(projectButton('Team Apollo'));
    await row('s9');

    await act(async () => {
      pending.resolve(reply({ password: 'late-plaintext' } satisfies SecretPayload));
      await pending.promise;
    });
    expect(screen.queryByText('late-plaintext')).not.toBeInTheDocument();
  });

  it('never lets a late reveal response override a newer one', async () => {
    const slow = deferred<MockReply>();
    const { user } = await renderVault({
      'POST /secrets/:id/reveal': (call) =>
        call.path === '/secrets/s1/reveal' ? slow.promise : reply({ password: 'pw-for-s2' }),
    });
    await user.click(within(await row('s1')).getByRole('button', { name: 'Reveal' }));
    await user.click(within(await row('s2')).getByRole('button', { name: 'Reveal' }));
    expect(await screen.findByText('pw-for-s2')).toBeInTheDocument();

    await act(async () => {
      slow.resolve(reply({ password: 'late-plaintext' }));
      await slow.promise;
    });
    expect(screen.queryByText('late-plaintext')).not.toBeInTheDocument();
    expect(screen.getByText('pw-for-s2')).toBeInTheDocument();
  });

  it('drops a stale secret list that arrives after a project switch', async () => {
    const slow = deferred<MockReply>();
    const { api, user } = await renderVault();
    api.set('GET /secrets', (call) =>
      call.search.includes('p2') ? reply(secretsByProject.p2) : slow.promise);
    await user.click(projectButton('Team Apollo'));
    await row('s9');
    await user.click(projectButton('My Vault'));
    await user.click(projectButton('Team Apollo'));
    await act(async () => {
      slow.resolve(reply([{ id: 'stale', projectId: 'p1', title: 'Stale', version: 1 }]));
      await slow.promise;
    });
    await row('s9');
    expect(screen.queryByText('Stale')).not.toBeInTheDocument();
  });

  it.each([
    ['default', false, false, false],
    ['enabled', true, false, false],
    ['replaced', true, true, false],
    ['disabled after copying', true, false, true],
  ] as const)('respects clipboard preferences: %s', async (_, enable, replace, disable) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    document.cookie = 'pws_clipboard_autoclear=; Path=/; Max-Age=0';
    const { user } = await renderVault();
    const setting = screen.getByRole('checkbox', { name: /Clear copied passwords/ });
    expect(setting).not.toBeChecked();
    if (enable) await user.click(setting);
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: {
      query: async () => ({ state: 'granted' }),
    } });
    let clipboardText = '';
    const writeText = vi.fn(async (text: string) => {
      clipboardText = text;
    });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText, readText: vi.fn(async () => clipboardText) },
    });
    await user.click(within(await row('s1')).getByRole('button', { name: 'Reveal' }));
    await user.click(await screen.findByRole('button', { name: 'Copy password' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('pw-for-s1'));
    if (disable) await user.click(setting);
    if (replace) clipboardText = 'Something copied later';

    await act(async () => {
      vi.advanceTimersByTime(CLIPBOARD_CLEAR_MS);
    });
    expect(clipboardText).toBe(replace ? 'Something copied later' : enable && !disable ? '' : 'pw-for-s1');
    document.cookie = 'pws_clipboard_autoclear=; Path=/; Max-Age=0';
  });

  it('shows a conflict banner on 409 and reloads instead of retrying', async () => {
    const { api, user } = await renderVault({ 'PATCH /secrets/:id': fail(409, 'VERSION_CONFLICT') });
    await openEditor(user, 's1');
    const password = screen.getByLabelText('Password');
    await waitFor(() => expect(password).toHaveValue('pw-for-s1'));
    await user.clear(password);
    await user.type(password, 'n3w-pass');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent('changed by someone else');
    const [patch] = api.callsTo('PATCH', '/secrets/s1');
    expect(patch?.body).toEqual({
      title: 'GitHub', url: 'https://github.com', domain: 'github.com', username: 'dana', expectedVersion: 3, sharesSeen: [],
      payload: { password: 'n3w-pass', notes: 'n' },
    });

    const listCalls = api.callsTo('GET', '/secrets').length;
    await user.click(within(banner).getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(api.callsTo('GET', '/secrets').length).toBe(listCalls + 1));
    expect(api.callsTo('PATCH', '/secrets')).toHaveLength(1);
    expect(screen.queryByRole('form', { name: 'Edit secret' })).not.toBeInTheDocument();
  });

  it('edits inside the card with the revealed values, keeps custom fields, and returns to the details', async () => {
    const current: SecretPayload = { password: 'old-pass', notes: 'recovery codes', fields: { pin: '1234' } };
    const { api, user } = await renderVault({
      'POST /secrets/:id/reveal': reply(current),
      'PATCH /secrets/:id': reply({ id: 's1', projectId: 'p1', title: 'GitHub 2', domain: 'github.com', username: 'dana', version: 4 }),
    });
    const form = within(await openEditor(user, 's1'));
    // The reveal already holds the payload: no second reveal, no "Load current values" step.
    expect(form.queryByRole('button', { name: 'Load current values' })).not.toBeInTheDocument();
    expect(form.getByLabelText('Password')).toHaveValue('old-pass');
    expect(form.getByLabelText('Notes')).toHaveValue('recovery codes');
    expect(form.getByText('1 custom field(s) are kept unchanged.')).toBeInTheDocument();

    const title = form.getByLabelText('Title');
    await user.clear(title);
    await user.type(title, 'GitHub 2');
    await user.click(form.getByRole('button', { name: 'Save changes' }));

    const card = within(await row('s1'));
    await waitFor(() => expect(card.getByLabelText('Details')).toBeInTheDocument());
    expect(await row('s1')).toHaveTextContent('GitHub 2');
    const [patch] = api.callsTo('PATCH', '/secrets/s1');
    expect(patch?.body).toEqual({
      // An older entry with a domain and no URL gets it as its login page, so the domain is kept.
      title: 'GitHub 2', url: 'https://github.com', domain: 'github.com', username: 'dana', expectedVersion: 3, sharesSeen: [], payload: current,
    });
    // Saving goes back to the details of what was saved, not to the closed card.
    expect(screen.queryByRole('form', { name: 'Edit secret' })).not.toBeInTheDocument();
    const details = within(card.getByLabelText('Details'));
    expect(details.getByTestId('revealed-password')).toHaveTextContent('old-pass');
    expect(details.getByText('1234')).toBeInTheDocument();
    expect(details.getByRole('button', { name: 'Copy login page' })).toHaveTextContent('https://github.com');
    expect(card.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(api.callsTo('POST', '/secrets/s1/reveal')).toHaveLength(1);
  });

  it('typing in the editor restarts the auto-hide, an idle editor is still wiped', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { user } = await renderVault();
    const form = within(await openEditor(user, 's1'));
    act(() => { vi.advanceTimersByTime(AUTO_HIDE_MS - 1_000); });
    await user.type(form.getByLabelText('Title'), '!');
    act(() => { vi.advanceTimersByTime(2_000); });
    expect(screen.getByRole('form', { name: 'Edit secret' })).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(AUTO_HIDE_MS); });
    expect(screen.queryByRole('form', { name: 'Edit secret' })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('pw-for-s1');
  });

  it('cancel in the editor goes back to the details', async () => {
    const { api, user } = await renderVault();
    const form = within(await openEditor(user, 's1'));
    await user.click(form.getByRole('button', { name: 'Cancel' }));
    const card = within(await row('s1'));
    expect(card.getByLabelText('Details')).toBeInTheDocument();
    expect(api.callsTo('PATCH', '/secrets')).toHaveLength(0);
  });

  it('shows Retry-After on 429 from reveal', async () => {
    const { user } = await renderVault({
      'POST /secrets/:id/reveal': fail(429, 'RATE_LIMITED', { 'Retry-After': '17' }),
    });
    await user.click(within(await row('s1')).getByRole('button', { name: 'Reveal' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests. Retry in 17 s.');
    expect(screen.queryByTestId('revealed-password')).not.toBeInTheDocument();
  });

  it('edits the login page, takes the domain from it, and clears both with an empty URL', async () => {
    const { api, user } = await renderVault({
      'POST /secrets/:id/reveal': reply({ password: 'pw-for-s1', notes: 'n', url: 'https://github.com/session' }),
      'PATCH /secrets/:id': (call) => reply({
        id: 's1', projectId: 'p1', title: 'GitHub', domain: 'github.com', username: 'dana',
        version: ((call.body as { expectedVersion: number }).expectedVersion ?? 3) + 1,
      }),
    });

    // 1. The current URL comes with the reveal; a new one replaces it and sets the domain.
    const replaceForm = await openEditor(user, 's1');
    expect(within(replaceForm).queryByLabelText('Domain')).not.toBeInTheDocument();
    const loginPage = within(replaceForm).getByLabelText('Login page');
    await waitFor(() => expect(loginPage).toHaveValue('https://github.com/session'));
    await user.clear(loginPage);
    await user.type(loginPage, 'https://Login.GitHub.com/');
    expect(replaceForm).toHaveTextContent('Autofill on login.github.com');
    await user.click(within(replaceForm).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.callsTo('PATCH', '/secrets/s1')).toHaveLength(1));
    expect(api.callsTo('PATCH', '/secrets/s1')[0]?.body).toEqual({
      title: 'GitHub', url: 'https://Login.GitHub.com/', domain: 'login.github.com', username: 'dana',
      expectedVersion: 3, sharesSeen: [], payload: { password: 'pw-for-s1', notes: 'n' },
    });

    // 2. Back in the details with the new login page; an empty one clears the URL and the domain.
    const card = within(await row('s1'));
    expect(await card.findByRole('link', { name: 'Open login page' })).toHaveAttribute('href', 'https://login.github.com/');
    await user.click(card.getByRole('button', { name: 'Edit' }));
    const clearForm = screen.getByRole('form', { name: 'Edit secret' });
    expect(within(clearForm).getByLabelText('Login page')).toHaveValue('https://Login.GitHub.com/');
    await user.clear(within(clearForm).getByLabelText('Login page'));
    await user.click(within(clearForm).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.callsTo('PATCH', '/secrets/s1')).toHaveLength(2));
    expect(api.callsTo('PATCH', '/secrets/s1')[1]?.body).toEqual({
      title: 'GitHub', username: 'dana',
      expectedVersion: 4, sharesSeen: [], payload: { password: 'pw-for-s1', notes: 'n' },
    });
  });

  it('shows the username and a link to the login page only after a reveal', async () => {
    const { user } = await renderVault({
      'POST /secrets/:id/reveal': reply({ password: 'pw-for-s1', url: 'https://github.com/login' }),
    });
    const github = await row('s1');
    expect(within(github).queryByRole('link', { name: 'Open login page' })).not.toBeInTheDocument();
    await user.click(within(github).getByRole('button', { name: 'Reveal' }));
    expect(await within(github).findByRole('link', { name: 'Open login page' })).toHaveAttribute('href', 'https://github.com/login');
    expect(github).toHaveTextContent('dana');
  });

  it('keeps the chosen project when a create request from the previous project completes', async () => {
    const pending = deferred<MockReply>();
    const { user } = await renderVault({ 'POST /secrets': () => pending.promise });
    await user.click(screen.getByRole('button', { name: 'New secret' }));
    await user.type(screen.getByLabelText('Title'), 'Late result');
    await user.type(screen.getByLabelText('Password'), 'test');
    await user.click(screen.getByRole('button', { name: 'Create secret' }));
    await user.click(projectButton('Team Apollo'));
    await row('s9');
    await act(async () => {
      pending.resolve(reply({ id: 'late', projectId: 'p1', title: 'Late result', version: 1 }, 201));
      await pending.promise;
    });
    expect(screen.queryByTestId('secret-late')).not.toBeInTheDocument();
    expect(await row('s9')).toBeInTheDocument();
  });

  it('creates a secret without empty optional fields and maps 400 issues to fields', async () => {
    const { api, user } = await renderVault({
      'POST /secrets': (call) => (call.body as { title?: string }).title === 'bad'
        ? { status: 400, body: { error: 'INVALID_INPUT', issues: [{ path: 'domain', code: 'too_big' }] } }
        : reply({ id: 's3', projectId: 'p1', title: 'Jira', version: 1 }, 201),
    });
    await user.click(screen.getByRole('button', { name: 'New secret' }));
    await user.type(screen.getByLabelText('Title'), 'Jira');
    await user.type(screen.getByLabelText('Password'), 'pw');
    await user.click(screen.getByRole('button', { name: 'Create secret' }));

    expect(await row('s3')).toHaveTextContent('Jira');
    expect(api.callsTo('POST', '/secrets')[0]?.body).toEqual({ title: 'Jira', projectId: 'p1', payload: { password: 'pw' } });

    await user.click(screen.getByRole('button', { name: 'New secret' }));
    await user.type(screen.getByLabelText('Title'), 'bad');
    await user.type(screen.getByLabelText('Password'), 'pw');
    await user.click(screen.getByRole('button', { name: 'Create secret' }));
    expect(await screen.findByText('Value is too long.')).toBeInTheDocument();
  });

  it('deletes with expectedVersion in the query, no request body, and wipes revealed secret', async () => {
    const { api, user } = await renderVault({ 'DELETE /secrets/:id': { status: 204 } });
    await openDetails(user, 's2');
    expect(await screen.findByTestId('revealed-password')).toHaveTextContent('pw-for-s2');

    await user.click(within(await row('s2')).getByRole('button', { name: 'Delete' }));
    await user.click(within(await row('s2')).getByRole('button', { name: 'Confirm delete' }));

    await waitFor(() => expect(screen.queryByTestId('secret-s2')).not.toBeInTheDocument());
    expect(screen.queryByTestId('revealed-password')).not.toBeInTheDocument();
    const [call] = api.callsTo('DELETE', '/secrets/s2');
    expect(call?.search).toBe('?expectedVersion=1');
    expect(call?.headers['Content-Type']).toBeUndefined();
  });

  it('excludes personal and non-owned team workspaces from the vault workspace picker', async () => {
    const { api, user } = await renderVault({
      'GET /workspaces': reply([
        { id: 'w1', kind: 'personal', name: 'Personal', ownerUserId: 'u1' },
        { id: 'w2', kind: 'company', name: 'Acme' },
        { id: 'w3', kind: 'client', name: 'ReadOnlyClient' },
      ]),
      'POST /projects': reply({ id: 'p3', workspaceId: 'w2', name: 'Billing', createdBy: 'u1', isPersonal: false }, 201),
    });
    await user.click(await screen.findByRole('button', { name: 'New project' }));
    const wsSelect = await screen.findByLabelText('Workspace');
    expect(within(wsSelect).queryByText(/personal/i)).not.toBeInTheDocument();
    expect(within(wsSelect).queryByText(/ReadOnlyClient/)).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Project name'), 'Billing');
    await user.selectOptions(wsSelect, 'w2');
    await user.click(screen.getByRole('button', { name: 'Create project' }));

    await waitFor(() => expect(api.callsTo('POST', '/projects')[0]?.body).toEqual({ name: 'Billing', workspaceId: 'w2' }));
  });

  it('wipes the revealed secret when a same-project move completes', async () => {
    const { user } = await renderVault({
      'POST /secrets/:id/move': reply({ id: 's1', projectId: 'p1', categoryId: 'c1', title: 'GitHub', version: 4 }),
    });
    await openDetails(user, 's1');
    expect(screen.getByTestId('revealed-password')).toHaveTextContent('pw-for-s1');
    await user.click(within(await row('s1')).getByRole('button', { name: 'Move' }));
    await user.click(within(screen.getByRole('form', { name: 'Move secret' })).getByRole('button', { name: 'Move' }));
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Move secret' })).not.toBeInTheDocument());
    expect(screen.queryByTestId('revealed-password')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('pw-for-s1');
  });

  it('lists every visible secret, direct grants included, under All secrets', async () => {
    const sharedSecret = {
      id: 's-shared', projectId: 'p-unlisted', title: 'Partner API', domain: 'partner.test', username: 'guest', version: 1,
    };
    const { api, user } = await renderVault({
      'GET /secrets': (call) => {
        if (call.search.includes('projectId=p1')) return reply(secretsByProject.p1 ?? []);
        if (call.search.includes('projectId=p2')) return reply(secretsByProject.p2 ?? []);
        return reply([...(secretsByProject.p1 ?? []), ...(secretsByProject.p2 ?? []), sharedSecret]);
      },
      'POST /secrets/:id/reveal': (call) =>
        call.path === '/secrets/s-shared/reveal' ? reply({ password: 'direct-shared-pw' }) : reply({ password: 'other' }),
    });

    await row('s1');
    await user.click(projectButton('All secrets'));

    expect(await row('s-shared')).toHaveTextContent('Partner API');
    // All secrets lists the user's own vaults too, and creates nothing: a new secret needs a vault.
    expect(screen.getByTestId('secret-s1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New secret' })).not.toBeInTheDocument();
    expect(api.callsTo('GET', '/secrets').some((c) => !c.search.includes('projectId='))).toBe(true);

    await user.click(within(await row('s-shared')).getByRole('button', { name: 'Reveal' }));
    expect(await screen.findByTestId('revealed-password')).toHaveTextContent('direct-shared-pw');
  });
});
